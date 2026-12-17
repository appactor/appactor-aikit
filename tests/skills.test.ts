import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const repoRoot = join(import.meta.dir, '..')
const pluginRoot = join(repoRoot, 'plugins', 'appactor')
const skillsDir = join(pluginRoot, 'skills')

function parseFrontmatter(source: string) {
	const match = /^---\n([\s\S]*?)\n---\n/.exec(source)
	if (!match) return null
	const fields: Record<string, string> = {}
	for (const line of (match[1] as string).split('\n')) {
		const separator = line.indexOf(':')
		if (separator === -1) continue
		fields[line.slice(0, separator).trim()] = line.slice(separator + 1).trim()
	}
	return fields
}

const skillNames = readdirSync(skillsDir).filter((entry) =>
	statSync(join(skillsDir, entry)).isDirectory(),
)
const skillSources = new Map(
	skillNames.map((name) => [
		name,
		readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8'),
	]),
)

// Claude Code and Codex both load a plugin's skills as `<plugin>:<skill>`,
// so the namespace comes from the manifest and never from a directory name.
const namespace = (
	JSON.parse(
		readFileSync(join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8'),
	) as { name: string }
).name

// Backticked `appactor-…` strings that are package identifiers, not stale
// skill references from before 0.5.0. (`com.appactor:appactor-android` never
// matches: its backtick precedes the Gradle group id.)
const PACKAGE_NAMES = new Set(['appactor-react-native'])

describe('AppActor plugin', () => {
	test('is listed in the repository marketplace manifest', () => {
		const marketplace = JSON.parse(
			readFileSync(
				join(repoRoot, '.claude-plugin', 'marketplace.json'),
				'utf8',
			),
		) as { plugins?: Array<{ name?: string; source?: string }> }
		const entry = marketplace.plugins?.find(
			(plugin) => plugin.name === 'appactor',
		)
		expect(entry?.source).toBe('./plugins/appactor')
	})

	test('declares the remote MCP server under mcpServers', () => {
		const mcp = JSON.parse(
			readFileSync(join(pluginRoot, '.mcp.json'), 'utf8'),
		) as { mcpServers?: Record<string, { type: string; url: string }> }
		// The wrapped form is what the documented plugin format uses, and it is
		// also the only shape project-scoped .mcp.json loading accepts -- this
		// file sits at the root of a repo people develop in, so it has to work
		// in both roles.
		expect(mcp.mcpServers?.appactor).toEqual({
			type: 'http',
			url: 'https://mcp.appactor.com/mcp',
		})
	})

	test('has a plugin manifest with a name and description', () => {
		const manifest = JSON.parse(
			readFileSync(join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8'),
		) as {
			name?: string
			description?: string
			version?: string
			author?: { name?: string }
		}
		expect(manifest.name).toBe(namespace)
		expect(namespace).toBe('appactor')
		expect(manifest.description?.length).toBeGreaterThan(20)
		expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/)
		expect(manifest.author?.name).toBeTruthy()
	})

	test('ships every skill this plugin is meant to provide', () => {
		expect(skillNames.sort()).toEqual([
			'android',
			'asa',
			'flutter',
			'ios',
			'paywalls-and-offerings',
			'react-native',
			'refund-saver',
			'remote-config-and-experiments',
			'troubleshooting',
			'workspace',
		])
	})
})

describe('shipped experiment guidance', () => {
	test.each([
		['ios', 'try await AppActor.shared.trackExposure(experimentKey:'],
		['android', 'AppActor.trackExposure(experimentKey: String): Boolean'],
		['flutter', "await AppActor.instance.trackExposure('paywall_test')"],
		['react-native', "await AppActor.instance.trackExposure('paywall_test')"],
		['remote-config-and-experiments', 'AppActor.trackExposure("'],
	])('%s documents explicit exposure reporting', (name, call) => {
		const source = skillSources.get(name) as string
		expect(source).toContain(call)
		expect(source).toContain('once per enrollment')
	})

	test.each(['android', 'remote-config-and-experiments'])(
		'%s reads nullable Android assignments by key',
		(name) => {
			const source = skillSources.get(name) as string
			expect(source).toContain('AppActor.getExperimentAssignment("')
			expect(source).toContain('assignment?.variantKey')
			expect(source).not.toContain('AppActor.getExperiment(')
			expect(source).not.toContain('getExperimentAsync')
		},
	)

	const guidance = (skillSources.get('remote-config-and-experiments') as string)
		.replaceAll('`', '')
		.replace(/\s+/g, ' ')

	test('shows explicit exposure calls for all four SDKs', () => {
		expect(guidance).toContain('exposureMode: "explicit"')
		expect(guidance).toContain('AppActor.shared.trackExposure(experimentKey:')
		expect(guidance).toContain('await AppActor.instance.trackExposure(')
	})

	test('starting locks the plan even before any assignment', () => {
		expect(guidance).toContain('analysis plan locks when the experiment starts')
		expect(guidance).toContain(
			'paused with zero assignments, changing a locked field returns 409 EXPERIMENT_ANALYSIS_PLAN_LOCKED',
		)
		expect(guidance).toContain(
			'refuses to_draft once the experiment has started or assigned anyone',
		)
		expect(guidance).not.toContain('locks at the first assignment')
	})

	test('replacing a rollout requires a confirmed manual override', () => {
		expect(guidance).toContain(
			'same run or another run of the same key, requireWinner: true returns 409 Conflict (An existing rollout would be replaced)',
		)
		expect(guidance).toContain(
			'Replacement requires an explicit manual override',
		)
		expect(guidance).toContain(
			'confirm with the user before passing requireWinner: false',
		)
		expect(guidance).not.toContain('Omit requireWinner')
	})

	test('sample thresholds count the population for each goal', () => {
		expect(guidance).toContain(
			'userToTrialConversionRate, newTrials, trialsCancellationRate and trialToPaidConversionRate count trial starters per arm',
		)
		expect(guidance).toContain(
			'subscriptionsCancellationRate counts subscribers per arm',
		)
		expect(guidance).toContain(
			'Paying-user and revenue goals count paying users per arm',
		)
	})

	test('strong opposite evidence can reverse a live verdict', () => {
		expect(guidance).toContain('strong evidence in the opposite direction')
		expect(guidance).toContain(
			'live primary verdict of better or worse can change to inconclusive with reason contradictory_evidence. This blocks winner publication',
		)
		expect(guidance).not.toContain('verdict is sticky')
	})
})

describe('shipped iOS guidance', () => {
	const ios = skillSources.get('ios') as string

	test('configures asynchronously on supported platforms', () => {
		expect(ios).toContain('iOS 16+')
		expect(ios).toContain('macOS 13+')
		expect(ios).not.toContain('iOS 15+')
		expect(ios).toContain('try await AppActor.configure(')
		expect(ios).not.toMatch(/^\s*await AppActor\.configure\(/m)
		expect(ios.replace(/\s+/g, ' ')).toContain(
			'without blocking on the network',
		)
		expect(ios).toContain('await AppActor.shared.reset()')
	})

	test('checks identity before Void logout', () => {
		expect(ios).toContain('appUserId: String?')
		expect(ios).toContain('AppActor.shared.isAnonymous')
		expect(ios).toContain('try await AppActor.shared.logOut()')
		expect(ios).not.toContain('let didLogOut')
	})

	test('uses key-based offerings, cached values and both fallback APIs', () => {
		expect(ios).toContain('AppActor.shared.offerings()')
		expect(ios).toContain('AppActor.shared.offering("onboarding")')
		expect(ios).toContain('AppActor.shared.cachedOfferings')
		expect(ios).toContain('setFallbackOfferings(from:)')
		expect(ios).toContain('setFallbackOfferings(jsonData:)')
		expect(ios).toContain('`AppActorOfferings.all` is keyed by `offeringKey`')
		expect(ios).toContain('package(lookupKey:')
		expect(ios).not.toContain('offerings(fetchPolicy:')
		expect(ios).not.toMatch(
			/getOfferings|freshIfStale|returnCachedThenRefresh|cacheOnly/,
		)
	})

	test('handles all purchase outcomes with public Swift APIs', () => {
		for (const outcome of ['success', 'queued', 'cancelled', 'pending']) {
			expect(ios).toContain(`case .${outcome}`)
		}
		expect(ios).toContain('AppActor.shared.onReceiptPipelineEvent')
		expect(ios).not.toMatch(
			/UIKit bridge|AppActorBridge|setReceiptPipelineListener/,
		)
		expect(ios).not.toContain('drainReceiptQueueAndRefreshCustomer')
	})

	test('documents cached config and both exposure overloads', () => {
		expect(ios).toContain('cachedRemoteConfigs')
		for (const suffix of ['', 'Bool', 'String', 'Number', 'Int']) {
			expect(ios).toContain(`\`getRemoteConfig${suffix}\``)
		}
		expect(ios).toContain('trackExposure(experimentKey:)')
		expect(ios).toContain('trackExposure(assignment:)')
		expect(ios).toContain('async throws -> Bool')
	})
})

describe('shipped Android guidance', () => {
	const android = skillSources.get('android') as string

	test('configuration starts sync in the background on API 26 and up', () => {
		expect(android).toContain('compileSdk 36')
		expect(android).toContain('minSdk 26')
		expect(android).not.toContain('minSdk 24')
		expect(android).toContain('AppActor.configure(')
		expect(android.replace(/\s+/g, ' ')).toContain(
			'without waiting for startup sync to finish',
		)
		expect(android).not.toContain('returns after startup completes')
	})

	test('uses Unit logout and nullable offering lookups', () => {
		expect(android).toMatch(/^\s*AppActor\.logOut\(\)\s*\/\/ Unit$/m)
		expect(android).toContain('AppActor.offerings()')
		expect(android).toContain('AppActor.offering("onboarding")')
		expect(android).toContain('offerings.offering("onboarding")')
		expect(android).toContain('offerings["onboarding"]')
		expect(android).not.toContain('offerings(fetchPolicy)')
		expect(android).not.toContain('getOffering(')
	})

	test('uses real JVM accessors and the package purchase API', () => {
		expect(android).toContain('AppActor.INSTANCE.getCachedOfferings()')
		expect(android).toContain('Continuation')
		expect(android).toContain('appActorPackage = selected')
		expect(android).not.toMatch(/AppActorJava|AppActorBridge|\w+Async\b/)
		expect(android).not.toMatch(/AppActorPurchaseParams|NotImplementedYet/)
	})
})

describe.each(skillNames)('skill %s', (skillName) => {
	const source = skillSources.get(skillName) as string
	const frontmatter = parseFrontmatter(source)

	test('has frontmatter whose name matches its directory', () => {
		expect(frontmatter).not.toBeNull()
		expect(frontmatter?.name).toBe(skillName)
	})

	test('has a description long enough to route on', () => {
		// The description is the only thing the model sees when deciding whether
		// to load a skill, so a bare restatement of the name is not enough.
		expect((frontmatter?.description ?? '').length).toBeGreaterThan(80)
	})

	test('has body content after the frontmatter', () => {
		expect(
			source.split('---\n').slice(2).join('---\n').trim().length,
		).toBeGreaterThan(400)
	})

	test('is reachable from at least one other skill', () => {
		// A skill nothing points at is a skill that rarely loads. This caught
		// workspace, which carried the tool rules but was orphaned.
		const referencedElsewhere = skillNames
			.filter((other) => other !== skillName)
			.some((other) =>
				(skillSources.get(other) as string).includes(
					`\`${namespace}:${skillName}\``,
				),
			)
		expect(referencedElsewhere).toBe(true)
	})

	test('cross-references existing skills in the form the Skill tool takes', () => {
		// `appactor:troubleshooting` is what the model invokes, so that is the
		// form a skill writes. The pre-0.5.0 `appactor-troubleshooting` form
		// is a stale reference unless the string is a package name.
		const pattern = new RegExp(`\`${namespace}([:-])([a-z-]+)\``, 'g')
		for (const [, separator, name] of source.matchAll(pattern)) {
			if (separator === '-' && PACKAGE_NAMES.has(`${namespace}-${name}`)) {
				continue
			}
			expect(separator).toBe(':')
			expect(skillNames).toContain(name)
		}
	})

	test('does not recommend removed third-party integration or ad-id APIs', () => {
		const removedApis = [
			'setIntegrationIdentifier',
			'unsetIntegrationIdentifier',
			'setCustomIntegrationIdentifier',
			'updateAttribution',
			'setPushToken',
			'collectIabTcfConsent',
			'collectAttributionFromUrl',
			'collectDeviceIdentifiers',
			'setAdConsent',
			'enableInstallReferrer',
		]
		for (const api of removedApis) {
			expect(source).not.toContain(api)
		}
	})
})
