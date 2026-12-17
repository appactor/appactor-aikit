---
name: react-native
description: Integrate the AppActor React Native SDK (appactor-react-native) — configure, identify users, fetch offerings, purchase packages, check entitlements, subscribe to customer info events, read remote config and experiment assignments, and handle AppActorError. Use when working on in-app purchases or subscriptions in a React Native app that uses AppActor, or when the user mentions AppActor with React Native.
---

# AppActor — React Native

`appactor-react-native` bridges the native iOS and Android AppActor SDKs. The
entry point is a guarded singleton: `AppActor.instance`. Constructing
`new AppActor()` throws.

```ts
import { AppActor, AppActorPackageType, AppActorError } from 'appactor-react-native';
```

## The one rule

**AppActor's server decides what a customer owns.** Never gate a feature on a
purchase result or a receipt you inspected yourself. Gate on entitlements:

```ts
const info = await AppActor.instance.getCustomerInfo();
if (info.hasActiveEntitlement('premium')) {
  // unlock
}
```

`info.activeEntitlementKeys` is a `Set<string>`; `info.entitlements` holds the
detail (`willRenew`, `expirationDate`, `periodType`, `store`,
`billingIssueDetectedAt`).

## Configure

```ts
await AppActor.instance.configure('pk_...', {
  appUserId: yourUserId,                       // omit to start anonymous
  options: new AppActorOptions(AppActorLogLevel.Warn),
});
```

The first argument is a `string` key or an `AppActorPlatformKeys` instance when
iOS and Android use different public keys. `configure` resolves once native
startup has completed — `await` it before any other call.

Ordering rule:

- `AppActor.instance.enableSearchAdsTracking(options?)` must be called **before**
  `configure`. It stages options that are applied natively after configure.

Several methods are iOS-only and throw `UnsupportedError` on Android:
`presentOfferCodeRedeemSheet`, `getAsaDiagnostics`,
`getPendingAsaPurchaseEventCount`, `getAsaFirstInstallOnDevice`,
`getAsaFirstInstallOnAccount`, `purchaseFromIntent`. Guard with `Platform.OS`.

## Identity

```ts
await AppActor.instance.logIn('user-123');   // AppActorCustomerInfo
await AppActor.instance.logOut();            // boolean
await AppActor.instance.reset();
```

## Offerings and paywalls

```ts
const offerings = await AppActor.instance.getOfferings();
const offering = offerings.current;
const annual = offering?.annual;                      // or .monthly, .weekly, .lifetime
const custom = offering?.packageFor(AppActorPackageType.ThreeMonth);
const onboarding = offerings.getOffering('onboarding'); // by offeringKey (the dashboard lookup key)
```

`AppActorOfferings` also has `allOfferings` (current first), `getOffering(offeringKey)`,
`all` (keyed by server id), `offering(id)`, `productEntitlements`, and
`verification`. Every `AppActorOffering` has `offeringKey`.
`AppActor.instance.getOffering('onboarding')` fetches and looks up in one call.
`AppActor.instance.getCachedOfferings()` returns the last synced snapshot, and
`setFallbackOfferings(...)` seeds a bundled catalog for a first launch with no
network.

Render prices from the package (`localizedPriceString`, `price`,
`currencyCode`), never hard-coded strings.

## Purchase

`offering?.annual` is `AppActorPackage | undefined` and `purchasePackage` takes a
defined package, so narrow it before you call.

```ts
if (!annual) return;   // nothing to sell on this paywall

const result = await AppActor.instance.purchasePackage(annual, {
  placement: 'onboarding_paywall',
});

if (result.status === AppActorPurchaseStatus.Purchased) {
  // result.customerInfo carries the fresh entitlement state
}
```

`PurchasePackageOptions`: `offeringId`, `quantity` (must be an integer >= 1 or
the call throws), `placement`, and, on Android, `oldPurchaseToken` +
`replacementMode` for plan changes.

```ts
await AppActor.instance.restorePurchases({ syncWithAppStore: true });
await AppActor.instance.syncPurchases();
```

Only `restorePurchases` belongs behind a user-facing "Restore" button.

## Events

Each stream is an `AppActorEventStream` exposing `addListener`, which returns a
subscription. A listener that belongs to a screen is removed on unmount:

```ts
useEffect(() => {
  const sub = AppActor.instance.onCustomerInfoUpdated.addListener(setCustomerInfo);
  return () => sub.remove();
}, []);
```

Available streams: `onCustomerInfoUpdated`, `onReceiptPipelineEvent`,
`onPurchaseIntent` (iOS 16.4+), `onDeferredPurchaseResolved`, `onSdkLog`.

**`onPurchaseIntent` is the exception: register it once, at app start, and
never remove it.** On iOS 16.4+ a purchase the user starts in the App Store (a
promoted in-app purchase, or a win-back offer) arrives here, and nothing is
bought until the app calls `purchaseFromIntent(intent)`. Put the listener in the
app's entry file at module scope, before or right after `configure()`, not in a
paywall component:

```ts
// index.js, module scope
AppActor.instance.onPurchaseIntent.addListener((intent) => {
  AppActor.instance
    .purchaseFromIntent(intent)
    .catch((error) => console.warn('purchaseFromIntent failed', error));
});
```

Since 0.2.1, an intent that arrives while no listener exists (a cold launch
from the App Store) is held and handed to the next listener, but only for five
minutes, and `reset()` drops it. A listener that lives on one screen still loses
the purchase when the user doesn't reach that screen in time. Android never
emits intents.

`addListener` throws an `AppActorError` if the native event emitter is not
linked — that means the native module was not installed correctly, not that
something went wrong at runtime.

## Remote config and experiments

```ts
const configs = await AppActor.instance.getRemoteConfigs();
const showTrial = await AppActor.instance.getRemoteConfigBool('show_trial');
const headline = await AppActor.instance.getRemoteConfigString('paywall_headline');

const paywall = await AppActor.instance.getExperiment('paywall_test');
if (paywall.isVariant('annual_first')) { /* … */ }
const showTrial = (await AppActor.instance.getExperiment('trial_test')).boolValue(false);
const title = (await AppActor.instance.getExperiment('copy_test')).get('title') ?? 'Welcome';
```

The remote-config typed getters return `null` when the key is missing or the
stored type does not match — always supply your own default.

`getExperiment` never returns `null`. When the customer is not in the experiment
`isEnrolled` is `false`, `variantKey` is `null`, and every typed getter
(`boolValue / stringValue / intValue / doubleValue(defaultValue)`, `get(key)`)
returns its default — render control, do not retry. `getExperimentAssignment`
is the raw nullable underneath (`.assignment`).

`await AppActor.instance.trackExposure('paywall_test')` reports a cached
explicit assignment without evaluating or enrolling the user. The `Promise<boolean>`
resolves to `true` only for a newly accepted exposure, once per enrollment.
A cache miss, holdout, non-explicit assignment, disabled reporting or a
reported, suppressed or in-flight exposure resolves to `false`.

On iOS and Android, `accepted: false` and network or HTTP failures resolve to
`false`. Both SDKs queue `accepted: false` and transient failures for offline
retry (7-day TTL, drained on startup and foreground). A signed 404 permanently
suppresses retries for that enrollment. A blank key or an unconfigured SDK
rejects the promise with `AppActorError`.

## Errors

`AppActorError extends Error` with `code`, `detail`, `requestId`, `scope`, and
`retryAfterSeconds`, plus static code constants:

| Code | Constant | Meaning |
|---|---|---|
| 2001 | `codeNotConfigured` | `configure` has not completed |
| 2003 | `codeValidation` | bad arguments |
| 2005 | `codeNetwork` | transport failure |
| 2007 | `codeServer` | AppActor API error |
| 2008 | `codeStoreProductsMissing` | catalog product missing in the store |
| 2010 | `codePurchaseFailed` | store rejected the purchase |
| 2012 | `codeReceiptQueuedForRetry` | receipt accepted locally, posting later |
| 2013 | `codePurchaseInProgress` | another purchase is already running |
| 2014 | `codeProductNotAvailable` | unavailable in this storefront |
| 2015 | `codeSignatureVerification` | response signature check failed |
| 2016 | `codeInvalidOffer` | promotional/intro offer is not valid |
| 2017 | `codePurchaseIneligible` | customer is not eligible for this offer |

```ts
catch (error) {
  if (error instanceof AppActorError && error.code === AppActorError.codeReceiptQueuedForRetry) {
    // NOT a lost purchase — show "processing", unlock from onCustomerInfoUpdated
  }
}
```

## Offline

```ts
const keys = await AppActor.instance.activeEntitlementKeysOffline();
const info = await AppActor.instance.getCachedCustomerInfo();
```

## Related

Catalog shape and paywall structure: `appactor:paywalls-and-offerings`.
Remote config and experiment modelling: `appactor:remote-config-and-experiments`.
Diagnosing a customer's live state: `appactor:troubleshooting`.
