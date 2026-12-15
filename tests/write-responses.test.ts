import { describe, expect, test } from 'bun:test'
import {
	CreateAppResponseSchema,
	CreateProjectResponseSchema,
	DeleteAppResponseSchema,
	DeleteProjectResponseSchema,
	ManageEntitlementsResponseSchema,
	ManageOfferingsResponseSchema,
	ManagePackagesResponseSchema,
	ManageProductsResponseSchema,
} from '../src/contracts/write-responses'
import {
	app,
	deleteOutcome,
	deletePreview,
	entitlement,
	ids,
	offering,
	pkg,
	product,
	project,
	projectDeleteImpact,
	succeeded,
	timestamp,
} from './helpers/write-response-fixtures'

describe('MCP controlled write responses', () => {
	test('accepts every supported response action and replay family', () => {
		const responses = [
			[
				ManageProductsResponseSchema,
				{ status: 'discovered', platform: 'ios', products: [] },
			],
			[
				ManageProductsResponseSchema,
				succeeded('import', { imported: 1, total: 1, products: [product] }),
			],
			[ManageProductsResponseSchema, succeeded('classify', { product }, true)],
			[ManageEntitlementsResponseSchema, succeeded('create', { entitlement })],
			[
				ManageEntitlementsResponseSchema,
				succeeded('update', { entitlement }, true),
			],
			[
				ManageEntitlementsResponseSchema,
				succeeded('attach_product', {
					productId: ids.resource,
					attachedEntitlementIds: [ids.secondary],
				}),
			],
			[
				ManageOfferingsResponseSchema,
				{
					status: 'preview',
					previewToken: 'p'.repeat(64),
					expiresAt: timestamp,
					changes: {
						currentOfferingId: null,
						nextOfferingId: ids.resource,
						packageCount: 1,
						packageProductCount: 1,
					},
				},
			],
			[ManageOfferingsResponseSchema, succeeded('create', { offering })],
			[ManageOfferingsResponseSchema, succeeded('update', { offering })],
			[
				ManageOfferingsResponseSchema,
				succeeded(
					'apply_publish',
					{
						offering: { ...offering, isCurrent: true },
					},
					true,
				),
			],
			[ManagePackagesResponseSchema, succeeded('create', { package: pkg })],
			[
				ManagePackagesResponseSchema,
				succeeded('update', { package: pkg }, true),
			],
			[
				ManagePackagesResponseSchema,
				succeeded('attach_product', {
					packageProduct: {
						packageId: ids.resource,
						productId: ids.secondary,
						googleOfferId: null,
						position: 0,
						createdAt: timestamp,
					},
				}),
			],
			[CreateProjectResponseSchema, succeeded('create', { project })],
			[
				CreateAppResponseSchema,
				{
					status: 'action_required',
					code: 'google_credential_required',
					message: 'Connect Google credentials.',
					url: 'https://dashboard.example.com/settings?tab=credentials',
				},
			],
			[
				CreateAppResponseSchema,
				succeeded('create', { app, publicApiKey: 'pk_public' }, true),
			],
			[
				CreateAppResponseSchema,
				succeeded('create', {
					app,
					publicApiKey: 'pk_public',
					appleConnectionWarning:
						'No Apple credential is connected, so the app was created without one.',
				}),
			],
			[DeleteProjectResponseSchema, deletePreview('project', 'New Project')],
			[DeleteAppResponseSchema, deletePreview('app', 'Example App')],
			[DeleteProjectResponseSchema, deleteOutcome('project', 'New Project')],
			[
				DeleteAppResponseSchema,
				deleteOutcome('app', 'Example App', {
					alreadyAbsent: true,
					replayed: true,
				}),
			],
		] as const

		for (const [schema, response] of responses) {
			expect(schema.safeParse(response).success).toBe(true)
		}
	})

	test('takes a package response whose lookupKey is null or absent', () => {
		// The field is additive on the API side, so this schema has to accept three
		// shapes: a named package, one nobody has named (null), and an API that
		// predates the field. `.strict()` made the last two a 502
		// UPSTREAM_CONTRACT_INVALID -- reported to the caller as a failed write, for
		// a write the API had already committed. The named shape is the `pkg`
		// fixture, already parsed by the action test above; `create` and `update`
		// share one PackageSchema, so one action covers both.
		const { lookupKey: _named, ...unnamedPkg } = pkg
		for (const shape of [{ ...pkg, lookupKey: null }, unnamedPkg]) {
			expect(
				ManagePackagesResponseSchema.safeParse(
					succeeded('create', { package: shape }),
				).success,
			).toBe(true)
		}
	})

	test('fails closed on secret-bearing or unexpected upstream fields', () => {
		const unsafeResponses = [
			[
				// A delete response that claims the wrong target would let a project preview be
				// presented to the user as an app deletion.
				DeleteAppResponseSchema,
				deletePreview('project', 'New Project'),
			],
			[
				// Hand-written rather than built from deleteOutcome: the point is the extra field.
				DeleteProjectResponseSchema,
				{
					...deleteOutcome('project', 'New Project'),
					previewToken: 'must-not-leak',
				},
			],
			[
				// `deleted: false` has no meaning here: apply either deleted or found it already gone.
				DeleteProjectResponseSchema,
				(() => {
					const outcome = deleteOutcome('project', 'New Project')
					return { ...outcome, result: { ...outcome.result, deleted: false } }
				})(),
			],
			[
				CreateAppResponseSchema,
				succeeded('create', {
					app: { ...app, googleCredentialId: ids.secondary },
					publicApiKey: 'pk_public',
				}),
			],
			[
				CreateAppResponseSchema,
				succeeded('create', {
					app: { ...app, internalSigningSecret: 'must-not-leak' },
					publicApiKey: 'pk_public',
				}),
			],
			[
				CreateProjectResponseSchema,
				succeeded('create', {
					project,
					credentialJson: { private_key: 'must-not-leak' },
				}),
			],
			[
				ManageProductsResponseSchema,
				succeeded('classify', {
					product: { ...product, metadata: { privateKey: 'must-not-leak' } },
				}),
			],
		] as const

		for (const [schema, response] of unsafeResponses) {
			expect(() => schema.parse(response)).toThrow()
		}
	})
})
