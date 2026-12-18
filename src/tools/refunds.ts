import type { AuthInfo, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { AppActorApiClient } from '../appactor-api'
import { ManageRefundSaverRequestSchema } from '../contracts/write'
import {
	type ManageRefundSaverResponse,
	ManageRefundSaverResponseSchema,
	type RefundSaverResponse,
	RefundSaverResponseSchema,
} from '../contracts/write-responses'
import {
	READ_TOOL_ANNOTATIONS_OPEN_WORLD,
	errorResult,
	requirePrincipal,
	successResult,
	writeToolAnnotations,
} from '../tool-runtime'

const REFUND_ENABLE_RULES =
	'Enabling Refund Saver on iOS requires a verified App Store Server Notifications webhook. On Android, Google Play reviews run only when globalReviewEnabled is true.'

const GET_REFUND_SAVER_DESCRIPTION = `Read Refund Saver for one iOS or Android app. Report active and effect alongside the stored mode and enabled flag. iOS includes consentPolicy and advances Apple webhook verification. Android includes merchantFactHoldbackMinutes, includeUsageEvents and globalReviewEnabled. ${REFUND_ENABLE_RULES}`

const MANAGE_REFUND_SAVER_DESCRIPTION = `Set how an iOS or Android app responds to refund requests. The mode determines enabled. Omit optional settings to keep their values. Use consentPolicy (opt_in or opt_out) only on iOS and merchantFactHoldbackMinutes or includeUsageEvents only on Android. ${REFUND_ENABLE_RULES} For prefer_grant_full, ask the user to confirm in a message of their own before passing confirmAppName. A granted refund cannot be reversed.`

function platformSettings(view: RefundSaverResponse) {
	if ('globalReviewEnabled' in view) {
		return `Merchant fact holdback: ${view.merchantFactHoldbackMinutes} minutes. Usage events: ${view.includeUsageEvents ? 'included' : 'excluded'}.`
	}
	const gate = view.canEnable
		? ''
		: ` It cannot be turned on yet: the Apple webhook is ${view.appleWebhook?.state ?? 'unknown'}.`
	return `Consent policy: ${view.consentPolicy}.${gate}`
}

function stateSentence(view: RefundSaverResponse) {
	return `${view.app.name}: Refund Saver is ${view.active ? `ACTIVE in ${view.mode} mode` : 'OFF'}. ${view.effect} ${platformSettings(view)}`
}

// A settings-only update can change behavior while keeping the same mode.
function changeSummary(result: ManageRefundSaverResponse) {
	const view = result.result
	const replayed = result.replayed ? ' (replayed)' : ''
	if (view.changed.length === 0) {
		return `${stateSentence(view)} (Already set that way${replayed}; nothing changed.)`
	}
	const mode = view.changed.includes('mode')
		? `changed from ${view.previousMode} to ${view.mode}`
		: `stays in ${view.mode} mode (changed: ${view.changed.join(', ')})`
	return `${view.app.name}: Refund Saver ${mode}${replayed}. ${view.effect} ${platformSettings(view)}`
}

export function registerRefundTools(
	server: McpServer,
	api: AppActorApiClient,
	authInfo?: AuthInfo,
) {
	server.registerTool(
		'get_refund_saver',
		{
			title: 'Get Refund Saver Settings',
			description: GET_REFUND_SAVER_DESCRIPTION,
			inputSchema: z.strictObject({
				organizationId: z.uuid(),
				appId: z.uuid(),
			}),
			outputSchema: RefundSaverResponseSchema,
			annotations: READ_TOOL_ANNOTATIONS_OPEN_WORLD,
		},
		async ({ organizationId, appId }) => {
			try {
				const principal = requirePrincipal(authInfo, 'refunds:read')
				const view = await api.getRefundSaver(
					{ ...principal, tool: 'get_refund_saver' },
					organizationId,
					appId,
				)
				return successResult(view, stateSentence(view))
			} catch (error) {
				return errorResult(error)
			}
		},
	)

	server.registerTool(
		'manage_refund_saver',
		{
			title: 'Set Refund Saver Mode',
			description: MANAGE_REFUND_SAVER_DESCRIPTION,
			inputSchema: ManageRefundSaverRequestSchema,
			outputSchema: ManageRefundSaverResponseSchema,
			// The store receives a response only when a refund request arrives.
			annotations: writeToolAnnotations(true, false),
		},
		async (request) => {
			try {
				const principal = requirePrincipal(authInfo, 'refunds:write')
				const result = await api.manageRefundSaver(
					{ ...principal, tool: 'manage_refund_saver' },
					request,
				)
				return successResult(result, changeSummary(result))
			} catch (error) {
				return errorResult(error, true)
			}
		},
	)
}
