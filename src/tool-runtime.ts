import type { AuthInfo, McpServer } from '@modelcontextprotocol/server'
import { type AppActorApiClient, AppActorApiError } from './appactor-api'
import type { Config } from './config'

export const READ_TOOL_ANNOTATIONS = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
} as const

/**
 * A read whose answer the API has to go and find out.
 *
 * `readOnlyHint` gates auto-approval in most hosts, so it has to mean what it
 * says: this tool changes nothing. `get_refund_saver` no longer qualifies —
 * reading it advances the Apple webhook verification the answer is about, which
 * writes verification state and can ask Apple to deliver a test notification.
 * Nothing is destroyed, but a repeat call is not free and the domain is not
 * closed, which is the same reason every store-touching write here carries
 * `openWorldHint: true`.
 */
export const READ_TOOL_ANNOTATIONS_OPEN_WORLD = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: false,
	openWorldHint: true,
} as const

export function writeToolAnnotations(
	destructiveHint: boolean,
	openWorldHint: boolean,
	// True for every write the API runs through its idempotency ledger. A
	// host reads this hint to decide whether it may auto-retry, so a write
	// the API does not replay must say false.
	idempotentHint = true,
) {
	return {
		readOnlyHint: false,
		destructiveHint,
		idempotentHint,
		openWorldHint,
	} as const
}

function scopesFrom(authInfo: AuthInfo) {
	return [...new Set(authInfo.scopes)]
}

export function requirePrincipal(
	authInfo: AuthInfo | undefined,
	scope: string,
) {
	const userId = authInfo?.extra?.userId
	if (!authInfo || typeof userId !== 'string' || !userId)
		throw new Error('Authenticated user is missing.')
	if (!authInfo.scopes.includes(scope))
		throw new Error(`This tool requires the ${scope} scope.`)
	return { userId, clientId: authInfo.clientId, scopes: scopesFrom(authInfo) }
}

export function successResult<T extends Record<string, unknown>>(
	data: T,
	text: string,
) {
	return {
		content: [{ type: 'text' as const, text }],
		structuredContent: data,
	}
}

export function errorResult(error: unknown, idempotentWrite = false) {
	const message =
		error instanceof Error ? error.message : 'Unknown AppActor error.'
	const details =
		error instanceof AppActorApiError
			? {
					code: error.code,
					requestId: error.requestId,
					status: error.status,
					details: error.details,
				}
			: undefined
	// A 429 is the one failure the model can actually act on: it is not
	// uncertain, nothing was written, and there is a concrete wait attached.
	// Saying so stops an agent from hammering the limit it just hit.
	const rateLimited = error instanceof AppActorApiError && error.status === 429
	const waitHint = rateLimited
		? `\nRate limit reached. Wait ${error.retryAfterSeconds ?? 60} second(s) before calling any AppActor tool again, and slow down afterwards. Nothing was changed by this call.`
		: ''
	const retryHint =
		!rateLimited &&
		idempotentWrite &&
		error instanceof AppActorApiError &&
		(error.status === 408 || error.status >= 500)
			? '\nThe result may be uncertain. Retry the exact same arguments with the same idempotencyKey; do not generate a new key.'
			: ''
	return {
		isError: true,
		content: [
			{
				type: 'text' as const,
				text: details
					? `${message}\n${JSON.stringify(details)}${waitHint}${retryHint}`
					: `${message}${waitHint}`,
			},
		],
	}
}

// Installed on each stateless server, with one counter for the whole app.
// Dispatch by the decoded method so legacy requests and batch entries have
// the same budget even when the optional MCP headers are absent.
export function createToolBudget(
	config: Config,
	api: AppActorApiClient,
): Parameters<McpServer['server']['use']>[1] {
	let active = 0
	return async (request, ctx, next) => {
		if (active >= config.MCP_MAX_CONCURRENT_TOOL_CALLS) {
			return errorResult(
				new AppActorApiError(
					'Tool capacity reached. Retry after a short delay.',
					503,
					'TOOL_BUSY',
				),
			)
		}
		active++
		const deadline = new AbortController()
		const signal = AbortSignal.any([ctx.mcpReq.signal, deadline.signal])
		const timeout = new AppActorApiError(
			'Tool timed out. A write may have completed. Check its result before retrying and reuse the same idempotency key.',
			504,
			'TOOL_TIMEOUT',
		)
		let timer: ReturnType<typeof setTimeout>
		const expired = new Promise<ReturnType<typeof errorResult>>((resolve) => {
			timer = setTimeout(() => {
				resolve(errorResult(timeout))
				deadline.abort(timeout)
			}, config.MCP_TOOL_TIMEOUT_MS)
		})
		// Return promptly on timeout but retain the slot until the underlying
		// work actually settles, even if an upstream ignores cancellation.
		const work = api.toolSignal.run(signal, async () => {
			try {
				return await next(request, ctx)
			} finally {
				clearTimeout(timer)
				active--
			}
		})
		return Promise.race([work, expired])
	}
}
