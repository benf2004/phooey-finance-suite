# Budget subscriptions and App Review

Budget is the first iOS client. Phooey Account owns access for hosted Budget, Finance and Invoicer across devices. Self-hosted installs keep their existing access keys. No production resources are configured by this document.

## App Store Connect

Confirm the Paid Apps Agreement, banking and tax information. For bundle ID `foo.phooey.budget`, create one [auto-renewable subscription group](https://developer.apple.com/app-store/subscriptions/) with the following one-year products.

| Level | Product ID | US price | Access |
| --- | --- | ---: | --- |
| 1 | `foo.phooey.bundle.annual` | $21.99 | Budget, Finance and Invoicer |
| 2 | `foo.phooey.budget.annual` | $11.99 | Budget |

Set Bundle above Budget to support upgrades. Leave Apple introductory offers and Family Sharing off. Phooey invitations and trials operate independently. Check the localized name, description, total annual price, renewal text, store availability, review screenshot, [terms](https://legal.phooey.foo/terms/) and [privacy policy](https://legal.phooey.foo/privacy/) on iPhone and iPad. The app reads prices from StoreKit. Confirm that both links resolve and the terms cover subscriptions. Add the applicable EULA and privacy links to metadata. Review App Privacy answers against account, financial and purchase data. [Submit both first subscriptions with the app version](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-in-app-purchase/).

US proceeds before taxes and other costs are about $10.19 and $18.69 at a 15% commission, or $8.39 and $15.39 at 30%. Confirm the developer account's actual rate and [Small Business Program](https://developer.apple.com/app-store/small-business-program/) enrollment before relying on margin parity. Web prices remain $10 for Budget, $15 for Finance with Invoicer and $19 for Bundle.

## Hosted rollout

1. Test against isolated data first. Back up the Account control plane. Apply Account migration [0028_storekit.sql](../apps/account/hosted/migrations/0028_storekit.sql) after 0027 on CONTROL only. Keep existing Stripe webhooks running and measure outstanding checkouts. Preserve Stripe trials already in progress. Retire old checkout offers before launch.
2. Release the updated private Melody overlay and Account gateway together before distributing Budget. Keep the existing domains, service bindings and callback URLs. Follow the [hosted release guide](hosted-launch.md) under a separate release authorization.
3. Set gateway secrets `STOREKIT_ISSUER`, `STOREKIT_KEY_ID` and `STOREKIT_PRIVATE_KEY` using an In-App Purchase key from App Store Connect. The private key is PKCS#8 PEM and may use escaped newlines. Keep all keys out of Git and the app. Set `STOREKIT_ENVIRONMENT` to `Sandbox` only on an isolated test installation. Set it to `Production` on the live gateway. Missing configuration hides purchase offers. Outside the pilot, signed-in devices can read their own plan status. A fresh Phooey Account sign-in allows profile access and provider linking. StoreKit, native trials, Stripe cancellation in iOS, separate Budget sign-in management and native closure remain restricted to the pilot. Ordinary Stripe trials are unchanged. An isolated Sandbox installation enables the new flows. Only enable `STOREKIT_PUBLIC_SALES=true` with a separate public rollout decision.
4. For sandbox testing or App Review on the live gateway, set `STOREKIT_SANDBOX_CUSTOMERS` to comma-separated opaque customer IDs of dedicated, disposable reviewer accounts. Keep those accounts free of real data and production purchases. Use no email addresses. An allowlisted customer cannot start a real Stripe subscription during testing. The gateway selects the Apple endpoint from this configuration and the authenticated or stored owner. It never falls back from production to sandbox. Close test accounts or verify expiration before removing their IDs. Removing an ID alone does not revoke an existing grant.
5. Configure [App Store Server Notifications V2](https://developer.apple.com/documentation/appstoreservernotifications) for production and sandbox at `https://account.phooey.foo/cloud/storekit/notifications` on the live service. Use the corresponding isolated Account host for separate staging apps. Verify notification delivery and the Account scheduled handler. A test notification checks delivery only. Confirm entitlements with an actual sandbox transaction.
6. Monitor failed status lookups, checkout conflicts, the age of the oldest unchecked subscription and unprocessed closures. The scheduled job checks up to 12 stale terms per run. Confirm capacity for renewals and Bundle upgrades. In an incident, pause new sales in App Store Connect, keep reconciliation and existing product access running, and roll forward with a compatible gateway. Reverting to the pre-0028 gateway could allow duplicate checkout and lose trial management.

### Purchase and account integrity

Budget verifies StoreKit transactions on device. Only the original transaction ID goes to the sync endpoint. Notifications supply untrusted lookup hints. The gateway authenticates to Apple's [subscription status API](https://developer.apple.com/documentation/appstoreserverapi/get-all-subscription-statuses) over HTTPS, decodes the returned transaction and renewal records and checks the bundle, environment, product, ownership, dates and stable account token. It relies on that direct Apple response for authenticity without independently validating JWS certificate chains. Never use decoded notification claims to grant access. A failed check leaves the device transaction unfinished for retry.

A pending Apple purchase reserves checkout for 15 minutes. Test approval after that window and purchases renewed externally after a provider change. If Apple reports a charge while Stripe is still active, investigate both providers and arrange resolution before retrying. An entitlement check cannot reverse a provider charge. Never reassign another user's subscription.

## Verification before submission

- Create a hosted account. Signing in or joining an invitation alone should consume no trial. Create a household or Finance workspace. Verify 30 days without a card, no automatic charge and the same end date after adding the other product. Test full capacity and retries.
- Buy Budget partway through a Bundle trial. Check immediate annual billing and continuing Finance and Invoicer access through the original deadline. Repeat on web with paid Finance and temporary Budget. Check canceled, failed and pending purchases.
- Verify a sandbox purchase on a second device and after changing the account email. Restore under another account and confirm that it reveals no owner details and grants no access. Retry after signing in as the purchaser. Exercise renewals, grace period, retry, expiry, refunds, upgrade, downgrade and missed or repeated notifications.
- Check active Stripe customers, gifted access, existing trials, turning off renewal, the confirmed end date and blocked duplicate purchases. Upgrade paid Finance through its existing provider and verify Budget access. Check household invitations independently.
- Reauthenticate for account edits. Test verified email and password changes, backup contacts, Apple and Google linking, passkeys, authenticator setup, device revocation and [account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/). Confirm a separate Budget identity cannot change the sponsor's billing or delete the sponsor's data. Verify actual job completion and Apple cancellation warnings.
- Give App Review working disposable credentials in the private review fields, with a second account for deletion. Include the navigation steps below. Keep the backend available during review and verify the credentials again before submission.

### Suggested review notes

Sign in with the supplied Phooey account. Select **Create Household or View Plans** or open **Settings → Phooey Account**. **Create My Household** starts a 30-day Phooey trial without a payment method. It ends without charging. You can purchase immediately and the App Store will bill annually from the purchase date. Bundle includes hosted Budget, Finance and Invoicer. **Restore Purchases** requires the original Phooey account. **Manage Subscription** opens Apple's subscription sheet. Under **Profile and Security**, confirm your identity and open **Delete account** to request permanent deletion. Apple subscriptions continue until canceled separately.
