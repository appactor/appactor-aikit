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

	test('Android uses Unit logout and parameterless offerings', () => {
		const android = skillSources.get('android') as string
		expect(android).toMatch(/^AppActor\.logOut\(\)\s*\/\/ Unit$/m)
		expect(android).toContain('AppActor.offerings()')
		expect(android).not.toContain('offerings(fetchPolicy)')
	})

	test('winner rollouts require verification unless explicitly overridden', () => {
		const source = skillSources.get('remote-config-and-experiments') as string
		expect(source).toContain('requireWinner: true')
		expect(source).toContain('manual override')
		expect(source).toContain('contradictory_evidence')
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
