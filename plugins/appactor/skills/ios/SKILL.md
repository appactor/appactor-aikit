---
name: ios
description: Integrate the AppActor iOS/Swift SDK — configure, identify users, fetch offerings, purchase with StoreKit 2, check entitlements, read remote config and experiment assignments, track exposures, handle AppActorError, and use UIKit callbacks. Use when working on in-app purchases or subscriptions in a Swift/SwiftUI/UIKit app that uses AppActor, or when the user mentions AppActor with iOS or Swift.
---

# AppActor — iOS (Swift)

The `AppActor` Swift package wraps StoreKit 2 and the AppActor backend. The API
is a `@MainActor` singleton, `AppActor.shared`, with `async throws` methods.
`AppActor.shared` is `nonisolated static let`, so referencing it from any
isolation domain is fine — the methods are what hop to the main actor.

Platforms: iOS 16+, macOS 13+ (`Package.swift`). Products: `AppActor` for apps,
`AppActorPlugin` for cross-platform wrappers.

## The one rule

**AppActor's server decides what a customer owns.** Never gate a feature on a
`Transaction` you verified yourself or on a purchase return value alone. Gate on
entitlements:

```swift
if AppActor.shared.customerInfo.hasActiveEntitlement("premium") {
    // unlock
}
```

`AppActor.shared.customerInfo` is `@Published`, so SwiftUI views observing the
`ObservableObject` re-render when a renewal, restore, or background sync lands.
Also available: `activeEntitlements`, `activeEntitlementKeys`, and the full
`entitlements: [String: AppActorEntitlementInfo]` map.

## Configure

```swift
import AppActor

try await AppActor.configure(
    apiKey: "pk_ios_...",
    appUserId: yourUserId,                 // omit to start anonymous
    options: .init(logLevel: .warn)
)
```

The entry point is `public static func configure(apiKey:appUserId:options:) async throws`.
Invalid local configuration throws `AppActorError`. The SDK warms disk and
StoreKit caches synchronously, then starts background bootstrap without
blocking on the network. It ignores repeat calls while configured or resetting.
To reconfigure, call `await AppActor.shared.reset()` first.

Apple Search Ads attribution is opt-in and must be enabled **after** configure
has returned — calling it earlier throws `notConfigured`. (The Flutter wrapper
is the opposite: there you stage it before `configure`.)

```swift
try await AppActor.configure(apiKey: "pk_ios_...")
try AppActor.shared.enableAppleSearchAdsTracking()
```

## Identity

```swift
let info = try await AppActor.shared.logIn(newAppUserId: "user-123")
if !AppActor.shared.isAnonymous {
    try await AppActor.shared.logOut()
}
```

`appUserId: String?` and `isAnonymous: Bool` are synchronous `nonisolated`
properties on `AppActor.shared`. `logOut()` returns `Void` and throws
`AppActorError` with kind `.validation` if the user is already anonymous.

## Offerings and paywalls

```swift
let offerings = try await AppActor.shared.offerings()
let offering = offerings.current
let annual = offering?.annual                     // or .monthly, .weekly, .lifetime
let quarterly = offering?.package(for: .threeMonth)
let custom = offering?.package(lookupKey: "intro")
let onboarding = offerings["onboarding"]
```

`try await AppActor.shared.offering("onboarding")` fetches and looks up one
offering, returning `nil` if absent. `AppActor.shared.cachedOfferings` is a
synchronous `nonisolated` snapshot, or `nil` before the cache is populated.

`AppActorOfferings.all` is keyed by `offeringKey` (the lookup key, falling
back to the server `id`). `offering(_:)` and the subscript use that same key.
Use `offering(id:)` for a server id and `allOfferings` for a list (current
first). Select packages by type with `package(for:)` or by exact lookup key
with `package(lookupKey:)`.

For an offline first launch, call `setFallbackOfferings(from:)` with a bundled
file URL or `setFallbackOfferings(jsonData:)` with raw JSON before or after
`configure()`.

```swift
try await AppActor.shared.setFallbackOfferings(from: bundledJSONURL)
```

## Purchase

`offering?.annual` is optional and `purchase(package:)` takes a non-optional
package, so unwrap it before you buy.

```swift
guard let annualPackage = annual else { return }   // nothing to sell on this paywall

switch try await AppActor.shared.purchase(package: annualPackage) {
case .success(let customerInfo, _):
    unlock(if: customerInfo.hasActiveEntitlement("premium"))
case .queued(let customerInfo, _):
    let hasPremium = customerInfo?.hasActiveEntitlement("premium") == true
    unlock(if: hasPremium)
    if !hasPremium { showProcessing() }
case .cancelled:
    break                       // the user dismissed the sheet; not an error
case .pending:
    showPendingApproval()       // Ask to Buy / SCA; resolves via the callback below
}
```

An `AppActorPurchaseResult` of `.queued` means StoreKit completed the purchase
and the receipt is queued for automatic retry. The optional `customerInfo`
can contain offline entitlements. Watch `onCustomerInfoChanged` for updates.

Overloads take `quantity:`, `placement:` (an analytics label), a StoreKit
`Product` directly, or a `PurchaseIntent` from a promoted App Store purchase.

Restore and sync:

```swift
try await AppActor.shared.restorePurchases(syncWithAppStore: true)
try await AppActor.shared.syncPurchases()
```

Wire only `restorePurchases` to a user-facing "Restore Purchases" button. App
Review requires that button for any app selling non-consumables or subscriptions.

## Callbacks (UIKit)

SwiftUI can observe the `ObservableObject`. UIKit sets closures instead:

```swift
AppActor.shared.onCustomerInfoChanged = { info in ... }
AppActor.shared.onPurchaseIntent = { intent in ... }        // iOS 16.4+
AppActor.shared.onDeferredPurchaseResolved = { productId, info in ... }
AppActor.shared.onReceiptPipelineEvent = { detail in ... }
```

`onReceiptPipelineEvent` hands you an `AppActorReceiptPipelineEventDetail`.

`onDeferredPurchaseResolved` is how Ask-to-Buy approvals reach you; a purchase
that returns as pending finishes here.

## Remote config and experiments

```swift
let configs = try await AppActor.shared.getRemoteConfigs()
let paywall = try await AppActor.shared.experiment("paywall_test")
if paywall.isVariant("annual_first") { /* … */ }
let showTrial = try await AppActor.shared.experiment("trial_test").boolValue(default: false)
let title = try await AppActor.shared.experiment("copy_test")["title"]?.stringValue ?? "Welcome"
```

Load remote config explicitly with `getRemoteConfigs()`. The synchronous
`nonisolated` accessors `getRemoteConfig`, `getRemoteConfigBool`,
`getRemoteConfigString`, `getRemoteConfigNumber`, `getRemoteConfigInt` and
`cachedRemoteConfigs` read the cache and return `nil` before it loads.

`experiment(_:)` never returns `nil`. When the customer is not in the experiment
`isEnrolled` is `false`, `variantKey` is `nil`, and every typed getter
(`boolValue / stringValue / intValue / doubleValue(default:)`, `["key"]`) returns
its default — render control, do not retry. `getExperimentAssignment(experimentKey:)`
is the raw optional underneath; `experiment(_:).assignment` is the same object.

Assignment reads can already report exposure in the background. To report
without evaluating or enrolling the user, look up a cached assignment by key
or pass it directly. Both overloads are `@discardableResult` and
`async throws -> Bool`.

```swift
try await AppActor.shared.trackExposure(experimentKey: "paywall_test")
// Or pass an existing assignment
// try await AppActor.shared.trackExposure(assignment: assignment)
```

`trackExposure(experimentKey:)` and `trackExposure(assignment:)` return `true`
only when the server accepts a new exposure, once per enrollment. Both require
`exposureMode == "explicit"`, `shouldReportExposure == true` and no holdout.
They return `false` on a cache miss, an ineligible assignment or a network/HTTP
failure. Already reported, suppressed or in-flight exposures also return `false`.

`accepted == false` also returns `false` and queues an offline retry, as do
network errors (including `URLError`), 408, 429, 5xx and unsigned 4xx.
The SDK drains the queue (50 entries, 7-day TTL) on startup and foreground.
A signed 404 permanently suppresses retries for that enrollment. A blank key
throws `AppActorError` with kind `.validation`, and calling before configuration
throws `.notConfigured`.

## Errors

`AppActorError` is a struct with `kind`, `httpStatus`, `code`,
`message`, `details`, `requestId`, `scope`, `retryAfterSeconds`, and
`underlying`. Switch on `kind`:

```swift
do {
    _ = try await AppActor.shared.purchase(package: annualPackage)
} catch let error as AppActorError {
    switch error.kind {
    case .purchaseIneligible, .invalidOffer:
        hideOffer()
    case .productNotAvailableInStorefront:
        hidePackage()
    case .network:
        showRetry(after: error.retryAfterSeconds)
    default:
        showGenericFailure(requestId: error.requestId)
    }
}
```

A user dismissing the StoreKit sheet does **not** throw — both cancellation
paths return `.cancelled`. `purchaseFailed` means StoreKit itself rejected the
purchase.

The general `Kind` cases are `notConfigured`, `alreadyConfigured`, `validation`,
`notAvailable`, `network`, `decoding`, `server`, `storeKitProductsMissing`,
`customerNotFound`, `purchaseFailed`, `receiptPostFailed`,
`receiptQueuedForRetry`, `purchaseAlreadyInProgress`,
`productNotAvailableInStorefront`, `invalidOffer`, and `purchaseIneligible`.

The six signature-related kinds are `signatureVerificationFailed`,
`signatureTimestampOutOfRange`, `signatureMissing`, `nonceMismatch`,
`intermediateCertInvalid`, and `intermediateKeyExpired`. Never unlock from
a response that failed verification.

## Verification and offline

`customerInfo.verification` and `offerings.verification` carry an
`AppActorVerificationResult`. `verifiedOnDevice` means StoreKit 2 proved the
entitlement locally because the server was unreachable — still trustworthy.
`failed` is not.

`activeEntitlementKeysOffline()` returns what the SDK can prove without the
network, and `customerInfo.isComputedOffline` marks a locally derived snapshot.

## Offer codes and Apple Search Ads

```swift
try await AppActor.shared.presentOfferCodeRedeemSheet()
let diagnostics = await AppActor.shared.asaDiagnostics()
```

## Attributes

`setAttributes`, `setAttribute`, `unsetAttribute`, `setEmail`, `setDisplayName`,
and `setPhoneNumber`.

## Related

Catalog shape and paywall structure: `appactor:paywalls-and-offerings`.
Remote config and experiment modelling: `appactor:remote-config-and-experiments`.
Diagnosing a customer's live state: `appactor:troubleshooting`.
