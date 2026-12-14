import { afterEach, expect, test } from 'bun:test'
import {
	type McpAppFixture,
	createMcpAppFixture,
	issueAccessToken,
	mcpRpc,
	modernMeta,
	stopTestServers,
} from './helpers/mcp-app-fixture'

afterEach(stopTestServers)

const params = { name: 'get_workspace', arguments: {}, _meta: modernMeta() }
async function call(fixture: McpAppFixture, token: string) {
	const response = await mcpRpc(
		fixture,
		token,
		'tools/call',
		params,
		'get_workspace',
	)
	return (await response.json()).result
}

test('rejects announced and streamed oversize bodies before authentication', async () => {
	const { app, config } = await createMcpAppFixture(undefined, {
		MCP_MAX_REQUEST_BODY_BYTES: 4,
	})
	for (const headers of [
		new Headers(),
		new Headers({ 'content-length': '3' }),
		new Headers({ 'content-length': '30' }),
	]) {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('éé'))
				controller.enqueue(new Uint8Array([1]))
				controller.close()
			},
		})
		const response = await app.request(config.MCP_RESOURCE_URL, {
			method: 'POST',
			headers,
			body,
		})
		expect(response.status).toBe(413)
		expect(await response.json()).toEqual({ error: 'Payload Too Large' })
	}
	expect(
		(await app.request(config.MCP_RESOURCE_URL, { method: 'POST', body: 'éé' }))
			.status,
	).toBe(401)
})

test('a configured body limit above 4 MiB also reaches the MCP transport', async () => {
	const fixture = await createMcpAppFixture(undefined, {
		MCP_MAX_REQUEST_BODY_BYTES: 5 * 1024 * 1024,
	})
	const token = await issueAccessToken(fixture, 'workspace:read')
	const response = await mcpRpc(fixture, token, 'tools/list', {
		_meta: { ...modernMeta(), padding: 'x'.repeat(4 * 1024 * 1024) },
	})
	expect(response.status).toBe(200)
	expect((await response.json()).result.tools.length).toBeGreaterThan(0)
})

test('tool deadline aborts the upstream request and returns a bounded MCP failure', async () => {
	let aborted = false
	const fixture = await createMcpAppFixture(
		(request) =>
			new Promise((_resolve, reject) => {
				request.signal.addEventListener('abort', () => {
					aborted = true
					reject(request.signal.reason)
				})
			}),
		{ MCP_TOOL_TIMEOUT_MS: 100 },
	)
	const result = await call(
		fixture,
		await issueAccessToken(fixture, 'workspace:read'),
	)
	expect(result.isError).toBe(true)
	expect(result.content[0].text).toContain('TOOL_TIMEOUT')
	expect(aborted).toBe(true)
})

test('saturation rejects across stateless sessions and releases capacity after failure', async () => {
	const entered = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	let attempts = 0
	const fixture = await createMcpAppFixture(
		async () => {
			attempts++
			entered.resolve()
			await release.promise
			return Response.json({ error: { code: 'TEST_FAILURE' } }, { status: 502 })
		},
		{ MCP_MAX_CONCURRENT_TOOL_CALLS: 1 },
	)
	const token = await issueAccessToken(fixture, 'workspace:read')
	const first = call(fixture, token)
	await entered.promise
	try {
		const busy = await call(fixture, token)
		expect(busy.isError).toBe(true)
		expect(busy.content[0].text).toContain('TOOL_BUSY')
		expect(busy.content[0].text).toContain('503')
		expect(attempts).toBe(1)
	} finally {
		release.resolve()
	}
	await first
	expect((await call(fixture, token)).content[0].text).toContain('TEST_FAILURE')
	expect(attempts).toBe(2)
})

test('a timed-out call cannot free capacity while the upstream ignores abort', async () => {
	const release = Promise.withResolvers<void>()
	const fixture = await createMcpAppFixture(
		async () => {
			await release.promise
			return Response.json({}, { status: 502 })
		},
		{ MCP_TOOL_TIMEOUT_MS: 100, MCP_MAX_CONCURRENT_TOOL_CALLS: 1 },
	)
	const token = await issueAccessToken(fixture, 'workspace:read')
	try {
		const timedOut = await call(fixture, token)
		expect(timedOut.content[0].text).toContain('TOOL_TIMEOUT')
		const busy = await call(fixture, token)
		expect(busy.content[0].text).toContain('TOOL_BUSY')
	} finally {
		release.resolve()
	}
})
