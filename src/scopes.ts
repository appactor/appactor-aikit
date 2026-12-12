export const MCP_SCOPES = [
	'workspace:read',
	'analytics:read',
	'catalog:read',
	'catalog:write',
	'workspace:write',
	'workspace:delete',
	'subscribers:read',
	'config:read',
	'config:write',
	'audit:read',
	// Split off workspace:write for the same reason workspace:delete was: prefer_grant_full hands
	// customer money back and a granted refund cannot be reversed, so folding it into a scope every
	// connection already holds would have handed that power to all of them on deploy day with no
	// re-consent. The in-tool confirmation is enforced by a model; requirePrincipal is not.
	'refunds:read',
	'refunds:write',
] as const

export type McpScope = (typeof MCP_SCOPES)[number]

/**
 * Advertised alongside the tool scopes but never required by a tool: a client
 * reads `scopes_supported` to decide what to ask for, and Better Auth mints a
 * refresh token only when `offline_access` is among the scopes it was asked
 * for. Leaving it out is why a connection stopped working an hour after it was
 * approved and had to be approved again in a browser.
 */
export const OAUTH_SCOPES_ADVERTISED = [
	...MCP_SCOPES,
	'offline_access',
] as const

export const TOOL_SCOPES: Record<string, McpScope> = {
	get_workspace: 'workspace:read',
	get_app_setup: 'workspace:read',
	query_analytics: 'analytics:read',
	get_catalog: 'catalog:read',
	get_subscriber: 'subscribers:read',
	get_config: 'config:read',
	get_audit_log: 'audit:read',
	manage_remote_config: 'config:write',
	manage_experiments: 'config:write',
	manage_products: 'catalog:write',
	manage_entitlements: 'catalog:write',
	manage_offerings: 'catalog:write',
	manage_packages: 'catalog:write',
	create_project: 'workspace:write',
	create_app: 'workspace:write',
	update_app: 'workspace:write',
	get_refund_saver: 'refunds:read',
	manage_refund_saver: 'refunds:write',
	delete_project: 'workspace:delete',
	delete_app: 'workspace:delete',
	get_apple_ads_accounts: 'workspace:read',
	get_apple_ads_apps: 'workspace:read',
	get_apple_ads_reports: 'analytics:read',
	get_apple_ads_campaigns: 'workspace:read',
	manage_apple_ads_campaigns: 'workspace:write',
	// Apple cascades a campaign delete and restores nothing, so it sits with delete_project behind the
	// scope a connection has to be granted on purpose, not with the writes every connection holds.
	delete_apple_ads_campaign: 'workspace:delete',
	get_apple_ads_adgroups: 'workspace:read',
	manage_apple_ads_adgroups: 'workspace:write',
	delete_apple_ads_adgroup: 'workspace:delete',
	get_apple_ads_keywords: 'workspace:read',
	manage_apple_ads_keywords: 'workspace:write',
	get_apple_ads_negative_keywords: 'workspace:read',
	manage_apple_ads_negative_keywords: 'workspace:write',
}

const TOOL_SCOPE_MAP = new Map<string, McpScope>(Object.entries(TOOL_SCOPES))

export function requiredScopeForRequest(request: Request): McpScope {
	const tool = request.headers.get('mcp-name')
	return (tool && TOOL_SCOPE_MAP.get(tool)) || 'workspace:read'
}
