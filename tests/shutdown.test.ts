import { afterEach, expect, test } from 'bun:test'
import {
	createMcpAppFixture,
	issueAccessToken,
	modernMeta,
	stopTestServers,
} from './helpers/mcp-app-fixture'

afterEach(stopTestServers)

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
	test(`${signal} removes readiness and drains an open tool response before exiting`, async () => {
		const fixture = await createMcpAppFixture()
		const entered = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		const upstream = Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			async fetch() {
				entered.resolve()
				await release.promise
				return Response.json({ error: { message: 'drained' } }, { status: 400 })
			},
		})
		const reservation = Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			fetch: () => new Response(),
		})
		const origin = reservation.url.origin
		fixture.config.MCP_RESOURCE_URL = `${origin}/mcp`
		const token = await issueAccessToken(fixture, 'workspace:read')
		const port = String(reservation.port)
		await reservation.stop(true)
		const child = Bun.spawn([process.execPath, 'src/index.ts'], {
			env: {
				...Object.fromEntries(
					Object.entries(fixture.config).map(([k, v]) => [k, String(v)]),
				),
				PORT: port,
				APPACTOR_API_URL: upstream.url.origin,
				SHUTDOWN_UNROUTE_DELAY_MS: '350',
				APPACTOR_API_TIMEOUT_MS: '5000',
			},
			stdout: 'pipe',
			stderr: 'inherit',
		})
		try {
			const reader = child.stdout.getReader()
			const ready = await reader.read()
			expect(new TextDecoder().decode(ready.value)).toContain('MCP listening')
			expect((await fetch(`${origin}/health`)).status).toBe(200)
			const pending = fetch(`${origin}/mcp`, {
				method: 'POST',
				headers: {
					authorization: `Bearer ${token}`,
					'content-type': 'application/json',
					'mcp-protocol-version': '2026-07-28',
					'mcp-method': 'tools/call',
					'mcp-name': 'get_workspace',
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'tools/call',
					params: { name: 'get_workspace', arguments: {}, _meta: modernMeta() },
				}),
			}).then((r) => r.text())
			await Promise.race([
				entered.promise,
				pending.then((body) => {
					throw new Error(body)
				}),
			])
			child.kill(signal)
			await reader.read()
			expect((await fetch(`${origin}/health`)).status).toBe(503)
			await Bun.sleep(450)
			expect(child.exitCode).toBeNull()
			release.resolve()
			expect(await pending).toContain('drained')
			expect(await child.exited).toBe(0)
		} finally {
			release.resolve()
			if (child.exitCode === null) child.kill('SIGKILL')
			await upstream.stop(true)
		}
	}, 10000)
}
