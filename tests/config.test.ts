import { describe, expect, test } from 'bun:test'
import { loadConfig } from '../src/config'

const valid = {
	MCP_RESOURCE_URL: 'https://mcp.example.com/mcp',
	MCP_AUTH_ISSUER: 'https://auth.example.com',
	MCP_AUTH_JWKS_URL: 'https://auth.example.com/api/auth/jwks',
	APPACTOR_API_URL: 'https://api.example.com',
	MCP_INTERNAL_JWT_PRIVATE_KEY: 'private-key',
}

describe('loadConfig', () => {
	test('applies bounded operational defaults', () => {
		const config = loadConfig(valid)
		expect(config.MCP_MAX_REQUEST_BODY_BYTES).toBe(1_048_576)
		expect(config.MCP_TOOL_TIMEOUT_MS).toBe(30_000)
		expect(config.MCP_MAX_CONCURRENT_TOOL_CALLS).toBe(64)
		for (const key of [
			'MCP_MAX_REQUEST_BODY_BYTES',
			'MCP_TOOL_TIMEOUT_MS',
			'MCP_MAX_CONCURRENT_TOOL_CALLS',
		]) {
			expect(() => loadConfig({ ...valid, [key]: '0' })).toThrow()
		}
		expect(config.PORT).toBe(3100)
		expect(config.MCP_INTERNAL_JWT_ISSUER).toBe('appactor-mcp')
		expect(config.APPACTOR_API_TIMEOUT_MS).toBe(35_000)
		expect(config.SHUTDOWN_UNROUTE_DELAY_MS).toBe(3_500)
		expect(
			loadConfig({ ...valid, APPACTOR_API_TIMEOUT_MS: '60000' })
				.APPACTOR_API_TIMEOUT_MS,
		).toBe(60_000)
		expect(() =>
			loadConfig({ ...valid, APPACTOR_API_TIMEOUT_MS: '60001' }),
		).toThrow()
	})

	test('rejects a non-URL MCP resource', () => {
		expect(() =>
			loadConfig({ ...valid, MCP_RESOURCE_URL: 'not-a-url' }),
		).toThrow()
	})

	test('requires protected metrics in production', () => {
		expect(() => loadConfig({ ...valid, NODE_ENV: 'production' })).toThrow(
			'MCP_METRICS_AUTH_TOKEN',
		)
		expect(
			loadConfig({
				...valid,
				NODE_ENV: 'production',
				MCP_METRICS_AUTH_TOKEN: 'm'.repeat(32),
			}).NODE_ENV,
		).toBe('production')
	})
})
