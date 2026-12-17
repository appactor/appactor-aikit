---
name: android
description: Integrate the AppActor Android SDK (com.appactor:appactor-android) — configure, identify users, fetch offerings, purchase through Google Play Billing, check entitlements, read remote config and experiment assignments, handle AppActorError, and call it from Java. Use when working on in-app purchases or subscriptions in an Android/Kotlin app that uses AppActor, or when the user mentions AppActor with Android or Kotlin.
---

# AppActor — Android (Kotlin)

`com.appactor:appactor-android` wraps Google Play Billing. The library builds
with `compileSdk 36`, `minSdk 26` and Java/Kotlin JVM target 11. Add
`implementation("com.appactor:appactor-android:<version>")` to the app's
Gradle dependencies, replacing `<version>` with the SDK version you use.

`AppActor` is a Kotlin object. `AppActor.shared` returns the same object.
The Kotlin examples below share these imports and use top-level functions.
Call suspending functions from a coroutine.

```kotlin
import android.app.Activity
import android.content.Context
import com.appactor.android.api.AppActor
import com.appactor.android.models.*
```

## The one rule

**Gate access on active entitlements.** A Play purchase or a successful
checkout alone cannot tell you whether the customer has premium access.

```kotlin
fun hasPremium(): Boolean =
    AppActor.customerInfo.entitlements["premium"]?.isActive == true
```

`AppActor.customerInfo` is a snapshot. Collect `AppActor.customerInfoFlow`
(a `StateFlow<AppActorCustomerInfo>`) for updates, or register
`AppActor.onCustomerInfoChanged`.

## Configure

```kotlin
suspend fun startBilling(context: Context, apiKey: String, userId: String? = null) {
    AppActor.configure(
        context = context.applicationContext,
        apiKey = apiKey,
        appUserId = userId,
        options = AppActorOptions(logLevel = AppActorLogLevel.Warn),
    )
}
```

Call `configure` once from an application coroutine with the Android API key.
It is a `suspend` function returning `Unit`. It installs the runtime and starts
background work without waiting for startup sync to finish. Purchase sync,
customer refresh and offerings prefetch may still be running when it returns.
Await configuration before calling other operations. Observe `customerInfoFlow`
for changes or call `AppActor.getCustomerInfo()` to request customer info.

Configuration is a no-op when already configured or while reset is wiping
state. Omitting `appUserId` reuses the stored identity or creates an anonymous
one. `AppActorOptions` enables and requires response signatures internally.

## Identity

```kotlin
suspend fun signIn(userId: String): AppActorCustomerInfo = AppActor.logIn(userId)

suspend fun signOut() {
    if (!AppActor.isAnonymous) {
        AppActor.logOut() // Unit
    }
}
```

`AppActor.appUserId` is nullable. Logging out creates a new anonymous identity.
Calling `logOut()` for an anonymous user throws `AppActorError.InvalidConfiguration`.
Use the suspending `AppActor.reset()` to tear down the SDK before reconfiguration.

## Offerings and paywalls

```kotlin
suspend fun currentAnnual(): AppActorPackage? {
    val offerings = AppActor.offerings()
    return offerings.current?.packageFor(AppActorPackageType.Annual)
}

suspend fun onboardingOffering(): AppActorOffering? =
    AppActor.offering("onboarding")
```

On an existing `AppActorOfferings` snapshot, `offerings.offering("onboarding")`
and `offerings["onboarding"]` perform the same nullable lookup by `offeringKey`
or server ID. The offering's `offeringKey` is its `lookupKey` with `id` as the
fallback. `allOfferings` lists current offerings first, then sorts by key.
`AppActor.cachedOfferings` and `AppActor.cachedRemoteConfigs` are nullable,
non-suspending snapshot reads.

For first launch offline, bundle the offerings response or its `data` object
as `assets/offerings.json`. Register it before or after configuration. The SDK
uses it when both network and disk cache fail. The caller closes the stream.

```kotlin
fun registerFallback(context: Context) {
    context.assets.open("offerings.json").use { AppActor.setFallbackOfferings(it) }
}
```

## Purchase

Pass the foreground `Activity` and the package the customer selected.
`packageFor` returns null if that type is absent, so hide unavailable choices.
A blank `productId` throws `IllegalArgumentException`.

```kotlin
suspend fun buy(activity: Activity, selected: AppActorPackage): AppActorPurchaseResult =
    AppActor.purchase(
        activity = activity,
        appActorPackage = selected,
        placement = "onboarding_paywall",
    )
```

The optional arguments are `placement: String?`, `oldPurchaseToken: String?`
and `replacementMode: AppActorSubscriptionReplacementMode?`, all defaulting
to null. Handle all four `AppActorPurchaseResult` cases.

- `Success` carries customer info. Recheck entitlements.
- `Queued` means receipt processing is pending. Its customer info may be
  offline or absent. Show processing and observe entitlement updates.
- `Pending` means Play is awaiting completion, such as family approval.
- `Cancelled` ends checkout without a new grant.

Register callbacks for deferred purchases and receipt events.

```kotlin
fun observePurchases(
    resolved: (String, AppActorCustomerInfo) -> Unit,
    event: (AppActorReceiptPipelineEvent) -> Unit,
) {
    AppActor.onDeferredPurchaseResolved = resolved
    AppActor.onReceiptPipelineEvent = event
}
```

Use `AppActor.restorePurchases()` for a user-facing Restore button.
`AppActor.syncPurchases()` syncs current purchases and refreshes customer info.
`AppActor.drainReceiptQueueAndRefreshCustomer()` is a recovery hook for plugin
bridges. All three suspend and return `AppActorCustomerInfo`.

## Remote config and experiments

```kotlin
suspend fun showTrial(): Boolean {
    AppActor.getRemoteConfigs()
    return AppActor.getRemoteConfigBool("show_trial") ?: false
}

suspend fun annualFirst(): Boolean {
    val assignment = AppActor.getExperimentAssignment("paywall_test")
    return assignment?.variantKey == "annual_first"
}
```

`getRemoteConfigBool`, `getRemoteConfigString`, `getRemoteConfigNumber` and
`getRemoteConfigInt` read the cached snapshot synchronously. They return
`Boolean?`, `String?`, `Double?` and `Int?` respectively. Supply a default for
a missing key or a value the accessor cannot interpret.

Pass a nonblank experiment key. `getExperimentAssignment` returns null when
there is no assignment. Render control for a missing or unfamiliar variant.
Alternatively, `AppActor.experiment("paywall_test")` suspends and returns an
`AppActorExperiment` with `isEnrolled` and a nullable `variantKey`.

Both exposure calls suspend. `AppActor.trackExposure(experimentKey: String): Boolean`
uses the cached assignment. `AppActor.trackExposure(assignment: AppActorExperimentAssignment): Boolean`
reports the supplied assignment directly. Neither evaluates or enrolls the user.

Only a newly accepted exposure returns `true`, once per enrollment. A cache
miss, holdout, non-explicit assignment, `!shouldReportExposure`, or a reported,
suppressed or in-flight exposure returns `false`. Network and HTTP failures
also return `false`.

The SDK queues `accepted: false` (also returns `false`), network errors, 408,
429, 5xx and unsigned HTTP errors for offline retry. It drains the queue
(up to 50 per user, 7-day TTL) on startup and foreground. A signed 404
permanently suppresses retries for that enrollment. A blank key throws
`AppActorError.InvalidConfiguration`. Calling before configuration throws
`AppActorError.NotConfigured`.

## Errors

`AppActorError` is a sealed subclass of `IllegalStateException`. Handle
`ReceiptQueuedForRetry` as processing. For `Server`, inspect the nullable
`statusCode`, `scope` and `retryAfterSeconds` and respect any retry delay.
Hide unavailable products on `ProductNotAvailable` and ineligible offers on
`PurchaseIneligible`.

Never grant access based on a response that failed signature checks.
`isTransient` is true for `Network`, `ReceiptQueuedForRetry`,
`SignatureTimestampOutOfRange` and `Server` with status 429 or at least 500.
For example, this helper extracts a suggested delay for a transient server error.

```kotlin
fun retryDelaySeconds(error: AppActorError): Double? =
    if (error is AppActorError.Server && error.isTransient) error.retryAfterSeconds else null
```

## Offline and store information

`AppActor.activeEntitlementKeysOffline()` suspends and returns a `Set<String>`.
`AppActor.getStorefront()` suspends and returns a nullable `AppActorStorefront`.
`AppActor.canMakePurchases()` and `AppActor.getStoreCapabilities()` are
synchronous and return a `Boolean` and a `Set<AppActorStoreCapability>`.

## Attributes

Use the suspending `setAttribute(key, value)` with an `AppActorAttributeValue`,
`unsetAttribute(key)`, or `setAttributes` with a `Map<String, AppActorAttributeValue?>`
where null removes a value. `setEmail`, `setDisplayName` and `setPhoneNumber`
each accept a nullable string.

## Java callers

Use `AppActor.INSTANCE` for synchronous calls from Java. Kotlin properties
expose JVM accessors. This example reads the cache without fetching anything.

```java
import com.appactor.android.api.AppActor;
import com.appactor.android.models.AppActorOffering;
import com.appactor.android.models.AppActorOfferings;

final class PaywallCache {
    static AppActorOffering onboarding() {
        AppActorOfferings offerings = AppActor.INSTANCE.getCachedOfferings();
        return offerings == null ? null : offerings.offering("onboarding");
    }

    static boolean hasPremium() {
        return AppActor.INSTANCE.getCustomerInfo().hasActiveEntitlement("premium");
    }
}
```

The SDK provides no Java callback facade. Suspend functions such as `configure`,
`offerings` and `purchase` have a JVM `Continuation` parameter. Wrap them in
an app-owned Kotlin coroutine and expose callbacks to Java.

## Related

Catalog shape and paywall structure: `appactor:paywalls-and-offerings`.
Remote config and experiment modelling: `appactor:remote-config-and-experiments`.
Diagnosing a customer's live state: `appactor:troubleshooting`.
