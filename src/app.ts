import { timingSafeEqual } from 'node:crypto'
import { createMcpProtectedRequestHandler } from '@better-auth/mcp'
import { type AuthInfo, createMcpHandler } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import type { JWTPayload } from 'jose'
import { Counter, Registry } from 'prom-client'
import { AppActorApiClient } from './appactor-api'
import type { Config } from './config'
import { createAppActorMcpServer } from './mcp-server'
import {
	MCP_SCOPES,
	OAUTH_SCOPES_ADVERTISED,
	requiredScopeForRequest,
} from './scopes'
import { createToolBudget } from './tool-runtime'

function claimScopes(value: unknown): string[] {
	if (typeof value === 'string') return value.split(/\s+/).filter(Boolean)
	if (Array.isArray(value))
		return value.filter((scope): scope is string => typeof scope === 'string')
	return []
}

function bearerToken(request: Request) {
	const authorization = request.headers.get('authorization')
	return authorization?.startsWith('Bearer ') ? authorization.slice(7) : ''
}

/**
 * A token that is genuinely invalid and an authorization server that cannot be
 * reached look identical to a caller: `createMcpProtectedRequestHandler` turns
 * every verification failure into the same 401 challenge. They are not the same
 * thing. A 401 tells a client its token is no good, so it discards it and sends
 * the person back through a browser approval -- which would sign every
 * connected client out over a blip in the JWKS endpoint.
 *
 * So a 401 is checked against the authorization server before it is passed on.
 * The result is cached for a few seconds: the probe must not become a way to
 * make this service hammer the auth server by sending it bad tokens.
 */
const JWKS_PROBE_TTL_MS = 5_000
const JWKS_PROBE_TIMEOUT_MS = 2_000

function createJwksReachabilityProbe(jwksUrl: string) {
	let cached: { checkedAt: number; reachable: boolean } | null = null

	return async function reachable(): Promise<boolean> {
		const now = Date.now()
		if (cached && now - cached.checkedAt < JWKS_PROBE_TTL_MS)
			return cached.reachable
		let result: boolean
		try {
			const response = await fetch(jwksUrl, {
				signal: AbortSignal.timeout(JWKS_PROBE_TIMEOUT_MS),
			})
			// A 5xx from the authorization server is an outage too, not a verdict
			// on the token.
			result = response.status < 500
		} catch {
			result = false
		}
		cached = { checkedAt: now, reachable: result }
		return result
	}
}

function toAuthInfo(
	request: Request,
	claims: JWTPayload,
	resource: string,
): AuthInfo {
	if (!claims.sub) throw new Error('OAuth access token has no subject.')
	const clientId =
		typeof claims.client_id === 'string' ? claims.client_id : claims.azp
	if (typeof clientId !== 'string' || !clientId)
		throw new Error('OAuth access token has no client ID.')
	return {
		token: bearerToken(request),
		clientId,
		scopes: claimScopes(claims.scope),
		expiresAt: claims.exp,
		resource: new URL(resource),
		extra: { userId: claims.sub },
	}
}

const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
	['strict-transport-security', 'max-age=63072000; includeSubDomains'],
	['x-content-type-options', 'nosniff'],
	['x-frame-options', 'DENY'],
	['referrer-policy', 'no-referrer'],
]

function applySecurityHeaders(response: Response): Response {
	try {
		for (const [name, value] of SECURITY_HEADERS) {
			response.headers.set(name, value)
		}
		return response
	} catch {
		const headers = new Headers(response.headers)
		for (const [name, value] of SECURITY_HEADERS) {
			headers.set(name, value)
		}
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		})
	}
}

function isLoopbackHost(hostname: string): boolean {
	return (
		hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
	)
}

function requestOriginAllowed(request: Request, resource: URL) {
	const origin = request.headers.get('origin')
	if (!origin) return true
	if (origin === resource.origin) return true
	if (!isLoopbackHost(resource.hostname)) return false
	try {
		const parsed = new URL(origin)
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
			return false
		return isLoopbackHost(parsed.hostname)
	} catch {
		return false
	}
}

function validMetricsToken(request: Request, expected: string | undefined) {
	if (!expected) return true
	const actual =
		request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
	const actualBytes = Buffer.from(actual)
	const expectedBytes = Buffer.from(expected)
	return (
		actualBytes.length === expectedBytes.length &&
		timingSafeEqual(actualBytes, expectedBytes)
	)
}

// Verify bytes before handing the raw request to OAuth and the transport.
// Content-Length alone misses chunked uploads and can understate the body.
async function boundedRequest(
	request: Request,
	limit: number,
): Promise<Request | null> {
	if (Number(request.headers.get('content-length')) > limit) return null
	if (!request.body) return request
	const reader = request.body.getReader()
	// Coalesce tiny chunks instead of retaining a JS allocation per byte.
	const body = new Bun.ArrayBufferSink()
	body.start()
	let size = 0
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			size += value.byteLength
			if (size > limit) {
				void reader.cancel().catch(() => {})
				return null
			}
			body.write(value)
		}
	} finally {
		reader.releaseLock()
	}
	return new Request(request.url, {
		method: request.method,
		headers: request.headers,
		signal: request.signal,
		body: body.end(),
	})
}

let leavingRotation = false

export function leaveRotation(): void {
	leavingRotation = true
}

export function isLeavingRotation(): boolean {
	return leavingRotation
}

export function resetLeavingRotationForTests(): void {
	leavingRotation = false
}

export async function createApp(config: Config, fetcher: typeof fetch = fetch) {
	const app = new Hono()
	app.use('*', async (c, next) => {
		await next()
		c.res = applySecurityHeaders(c.res)
	})
	app.use('*', async (c, next) => {
		if (c.req.header('cookie'))
			return c.json(
				{ error: 'Browser cookies are not accepted by the MCP service.' },
				400,
			)
		await next()
	})
	const api = new AppActorApiClient(config, fetcher)
	await api.ready()
	const registry = new Registry()
	const requests = new Counter({
		name: 'appactor_mcp_http_requests_total',
		help: 'AppActor MCP HTTP requests.',
		labelNames: ['route', 'status'],
		registers: [registry],
	})
	const resource = new URL(config.MCP_RESOURCE_URL)
	// Default `legacy: 'stateless'` keeps 2025-era clients (current Claude and
	// Codex releases) working alongside the 2026-07-28 per-request protocol.
	const budget = createToolBudget(config, api)
	const mcpHandler = createMcpHandler(
		(context) => {
			const server = createAppActorMcpServer(api, context.authInfo)
			server.server.use('tools/call', budget)
			return server
		},
		{ maxRequestBodySize: config.MCP_MAX_REQUEST_BODY_BYTES },
	)
	const jwksReachable = createJwksReachabilityProbe(config.MCP_AUTH_JWKS_URL)
	const createProtectedHandler = (requiredScope: string) =>
		createMcpProtectedRequestHandler(
			{
				issuer: config.MCP_AUTH_ISSUER,
				audience: config.MCP_RESOURCE_URL,
				jwksUrl: config.MCP_AUTH_JWKS_URL,
				challengeScopes: [requiredScope],
				requiredScopes: [requiredScope],
			},
			(request, claims) =>
				mcpHandler.fetch(request, {
					authInfo: toAuthInfo(request, claims, config.MCP_RESOURCE_URL),
				}),
		)
	const protectedHandlers = new Map(
		MCP_SCOPES.map((scope) => [scope, createProtectedHandler(scope)]),
	)

	app.get('/health', (c) => {
		if (isLeavingRotation()) {
			return c.json(
				{ status: 'terminating', ok: false, leavingRotation: true },
				503,
			)
		}
		return c.json({ status: 'ok' })
	})
	const protectedResourceMetadata = {
		resource: config.MCP_RESOURCE_URL,
		authorization_servers: [config.MCP_AUTH_ISSUER],
		bearer_methods_supported: ['header'],
		scopes_supported: [...OAUTH_SCOPES_ADVERTISED],
	}
	for (const path of [
		'/.well-known/oauth-protected-resource',
		'/.well-known/oauth-protected-resource/mcp',
	]) {
		app.get(path, (c) => c.json(protectedResourceMetadata))
		app.on('HEAD', path, (c) =>
			c.body(null, 200, { 'content-type': 'application/json' }),
		)
	}
	app.get('/metrics', async (c) => {
		if (!validMetricsToken(c.req.raw, config.MCP_METRICS_AUTH_TOKEN))
			return c.json({ error: 'Unauthorized.' }, 401)
		return c.text(await registry.metrics(), 200, {
			'content-type': registry.contentType,
		})
	})
	app.post('/mcp', async (c) => {
		const requestHost = c.req.header('host') ?? new URL(c.req.url).host
		if (
			requestHost !== resource.host ||
			!requestOriginAllowed(c.req.raw, resource)
		) {
			requests.inc({ route: 'mcp', status: 'rejected' })
			return c.json({ error: 'Invalid host or origin.' }, 403)
		}
		const request = await boundedRequest(
			c.req.raw,
			config.MCP_MAX_REQUEST_BODY_BYTES,
		)
		if (!request) {
			requests.inc({ route: 'mcp', status: '413' })
			return c.json({ error: 'Payload Too Large' }, 413)
		}
		const scope = requiredScopeForRequest(request)
		const handler = protectedHandlers.get(scope)
		if (!handler) return c.json({ error: 'Unsupported MCP scope.' }, 500)
		let response: Response
		try {
			response = await handler(request)
		} catch (error) {
			// Token verification infrastructure failures (JWKS unreachable, upstream
			// 5xx) are not client errors; surface them as a retryable 503.
			console.error(
				JSON.stringify({
					level: 'error',
					message: 'MCP token verification unavailable',
					error: error instanceof Error ? error.message : String(error),
				}),
			)
			requests.inc({ route: 'mcp', status: '503' })
			return c.json(
				{ error: 'Authorization server is temporarily unavailable.' },
				503,
				{ 'retry-after': '5' },
			)
		}
		if (response.status === 401 && !(await jwksReachable())) {
			requests.inc({ route: 'mcp', status: '503' })
			return c.json(
				{ error: 'Authorization server is temporarily unavailable.' },
				503,
				{ 'retry-after': '5' },
			)
		}
		requests.inc({ route: 'mcp', status: String(response.status) })
		return response
	})
	app.get('/mcp', (c) => c.text('Method not allowed.', 405, { Allow: 'POST' }))
	app.delete('/mcp', (c) =>
		c.text('Method not allowed.', 405, { Allow: 'POST' }),
	)

	return app
}
