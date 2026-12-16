import type { AuthInfo, McpServer } from '@modelcontextprotocol/server'
import type { AppActorApiClient } from '../appactor-api'
import {
	AuditRequestSchema,
	AuditResponseSchema,
	ConfigRequestSchema,
	ConfigResponseSchema,
	type ConfigWriteResponse,
	ConfigWriteResponseSchema,
	ManageExperimentsRequestSchema,
	ManageRemoteConfigRequestSchema,
} from '../contracts/config'
import {
	READ_TOOL_ANNOTATIONS,
	errorResult,
	requirePrincipal,
	successResult,
	writeToolAnnotations,
} from '../tool-runtime'

function writeSummary(domain: string, result: ConfigWriteResponse) {
	return `${domain} ${result.action} succeeded${result.replayed ? ' (replayed)' : ''}.`
}

// Batch creation on a nonempty variant list fails before the plan lock check.
const EXPERIMENT_PLAN_LOCK_RULE = [
	'The analysis plan locks when the experiment starts (leaves draft), even if paused with zero assignments. The API refuses to_draft once the experiment has started or assigned anyone.',
	'Variants, weights, goals and the whale cap are frozen, as is traffic allocation on bucketingVersion 1. You can still rename a variant.',
	'Changing a locked field returns 409 EXPERIMENT_ANALYSIS_PLAN_LOCKED. details.fields lists the refused changes. Resending the stored value is accepted. Check lifecycle.analysisPlanLocked in get_config.',
].join(' ')

const EXPERIMENT_ROLLOUT_RULE = [
	'To give one variant to everyone, use rollout_variant, never new weights. Only a started experiment can roll out. It stops the experiment and serves the variant to everyone matching its targeting plus every user it already assigned, whatever the traffic allocation or newUsersOnly. Apps pick it up within about five minutes.',
	'The verdict freezes on the rollout day, so rolling out before there is one means the experiment never gets one.',
	'For a confirmed winner, pass requireWinner: true so the server verifies the winner, SRM and guardrails. Check lifecycle.rollout in get_config across runs of the key.',
	'If this would replace a live rollout on the same run or another run of the same key, requireWinner: true returns 409 Conflict ("An existing rollout would be replaced"). To replace it, pass requireWinner: false only for an explicit manual override confirmed by the user. supersededExperimentId identifies the other run if replaced.',
	'clear_rollout stops serving the variant to that whole audience within about five minutes. The experiment stays stopped and its results stay frozen. Never clear a rollout to return the experiment to draft.',
].join(' ')

/** Every action that changes who is enrolled or what the audience is served. */
const EXPERIMENT_LIVE_CHANGE_RULE =
	'Starting, pausing, resuming or stopping an experiment, rolling a variant out and clearing a rollout all change what live customers see, so confirm with the user first.'

/** How to read an experiment result; shared by the tool that reads results and the one that acts on them. */
const EXPERIMENT_RESULTS_RULE = [
	'Read results.decision in get_config. Every resultMode shares the same verdict and changes only the descriptive totals.',
	'Check status (winner or control_wins), isReady and guardrailStatus together. contradictory_evidence blocks winner publication. A guardrail_regression means the primary winner performed worse on a guardrail.',
	"guardrailStatus: 'maturing' means at least one guardrail remains untested. Do not treat the winner as confirmed even if isReady is true. no_regression means no guardrail regression has been detected yet. It does not prove non-inferiority.",
	'While collecting, decision.earliestVerdictAt gives the earliest possible verdict, roughly day 14 after the first assignment for userToTrialConversionRate or newTrials and roughly day 37 for other primary goals.',
	'Sample thresholds depend on the goal. userToTrialConversionRate, newTrials, trialsCancellationRate and trialToPaidConversionRate count trial starters per arm. subscriptionsCancellationRate counts subscribers per arm. Paying-user and revenue goals count paying users per arm. A winner also needs a significant difference.',
	'An SRM mismatch (srm.status mismatch, decision status locked, reason srm_mismatch) means users did not split as the weights say, so the results cannot be trusted.',
].join(' ')

const GET_CONFIG_DESCRIPTION = [
	'Read remote config values with their targeting rules, and experiments with their variants, lifecycle and result summaries.',
	EXPERIMENT_RESULTS_RULE,
	'Read before writing to get the current updatedAt and variant weights for concurrency checks. This tool is read-only.',
].join(' ')

const MANAGE_EXPERIMENTS_DESCRIPTION = [
	'Create or update experiments and their variants; start, pause, resume, stop, or return an experiment to draft; roll one variant out to everyone, or stop serving a rollout.',
	'For create, provide exactly one of projectId or appId.',
	'Variant weights are basis points and must sum to 10000. update, update_variant and replace_variant_weights work only on a draft or paused experiment, and create_variants only while it has no variants.',
	EXPERIMENT_PLAN_LOCK_RULE,
	EXPERIMENT_ROLLOUT_RULE,
	EXPERIMENT_LIVE_CHANGE_RULE,
	EXPERIMENT_RESULTS_RULE,
	'Deleting an experiment or a variant is not available.',
].join(' ')

function experimentWriteSummary(result: ConfigWriteResponse) {
	// Only rollout_variant returns it. Printed because a text-only client would
	// otherwise never learn that another run of the key stopped serving.
	const superseded = result.result.supersededExperimentId
	const replaced =
		typeof superseded === 'string'
			? ` It replaced the rollout of experiment ${superseded}, another run of the same key, which no longer serves a variant.`
			: ''
	return `${writeSummary('Experiment', result)}${replaced}`
}

export function registerConfigTools(
	server: McpServer,
	api: AppActorApiClient,
	authInfo?: AuthInfo,
) {
	server.registerTool(
		'get_config',
		{
			title: 'Read AppActor Remote Config and Experiments',
			description: GET_CONFIG_DESCRIPTION,
			inputSchema: ConfigRequestSchema,
			outputSchema: ConfigResponseSchema,
			annotations: READ_TOOL_ANNOTATIONS,
		},
		async (request) => {
			try {
				const principal = requirePrincipal(authInfo, 'config:read')
				const result = await api.getConfig(
					{ ...principal, tool: 'get_config' },
					request,
				)
				return successResult(
					result,
					`${request.view} result for the requested scope.`,
				)
			} catch (error) {
				return errorResult(error)
			}
		},
	)

	server.registerTool(
		'get_audit_log',
		{
			title: 'Read AppActor Change History',
			description:
				'Read the record of changes made to this AppActor organization: actor, client, tool, action, outcome, and the resources touched. source "mcp" (the default) is what AI clients changed; source "dashboard" is what people changed through the AppActor dashboard or admin API. Defaults to the caller own operations; the organization scope needs the AppActor team.manage permission.',
			inputSchema: AuditRequestSchema,
			outputSchema: AuditResponseSchema,
			annotations: READ_TOOL_ANNOTATIONS,
		},
		async (request) => {
			try {
				const principal = requirePrincipal(authInfo, 'audit:read')
				const result = await api.getAuditLog(
					{ ...principal, tool: 'get_audit_log' },
					request,
				)
				const items = Array.isArray(result.data.items)
					? result.data.items.length
					: 0
				return successResult(
					result,
					`${items} MCP write operation(s) in the ${result.scope} scope.`,
				)
			} catch (error) {
				return errorResult(error)
			}
		},
	)

	server.registerTool(
		'manage_remote_config',
		{
			title: 'Manage AppActor Remote Config',
			description:
				'Create or update remote config values, platform overrides, and targeting rules. Updates require the expectedUpdatedAt read from get_config, and replace_rules replaces every rule on the config. Remote config deletion is not available.',
			inputSchema: ManageRemoteConfigRequestSchema,
			outputSchema: ConfigWriteResponseSchema,
			annotations: writeToolAnnotations(true, false),
		},
		async (request) => {
			try {
				const principal = requirePrincipal(authInfo, 'config:write')
				const result = await api.manageRemoteConfig(
					{ ...principal, tool: 'manage_remote_config' },
					request,
				)
				return successResult(result, writeSummary('Remote config', result))
			} catch (error) {
				return errorResult(error, true)
			}
		},
	)

	server.registerTool(
		'manage_experiments',
		{
			title: 'Manage AppActor Experiments',
			description: MANAGE_EXPERIMENTS_DESCRIPTION,
			inputSchema: ManageExperimentsRequestSchema,
			outputSchema: ConfigWriteResponseSchema,
			annotations: writeToolAnnotations(true, false),
		},
		async (request) => {
			try {
				const principal = requirePrincipal(authInfo, 'config:write')
				const result = await api.manageExperiments(
					{ ...principal, tool: 'manage_experiments' },
					request,
				)
				return successResult(result, experimentWriteSummary(result))
			} catch (error) {
				return errorResult(error, true)
			}
		},
	)
}
