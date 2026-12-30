# phooey! finance for iPhone and iPad

Open `PhooeyFinance.xcodeproj` in Xcode. Choose the **PhooeyFinance** scheme and an iPhone simulator.

## See the designs with sample data

Open either Swift file below, then choose **Editor → Canvas**. Click **Resume** if Xcode pauses the preview. The two previews use fictional business records and open without signing in.

| Preview | File | What to try |
| --- | --- | --- |
| OverviewPreview | PhooeyFinance/FinanceViews.swift | Compare the income and expense lines, then select Figures to read each month. |
| InvoiceEditorPreview | PhooeyFinance/Invoices.swift | Change the rate on the $800 invoice and watch the balance due update. |

Run the scheme to use the actual app. Sign in with an existing Phooey Account, complete any required verification, then tap **Open Workspace**. Email, password recovery, verification codes and workspace approval use SwiftUI. Passkeys, security keys and Sign in with Apple use AuthenticationServices. Google uses its iOS SDK. **Create an Account** opens native signup. **Sign in with Browser** opens the system authorization sheet. Saving, issuing and exporting PDFs require a configured hosted workspace.

Switch Account removes this device’s workspace cookie and asks the browser to use an ephemeral session next time. Sign Out Everywhere remains a separate confirmed action.

Each accepted grant can carry an opaque view scope derived from the verified account and workspace. The app preserves an open draft across reauthentication only when the in-memory scope and origin match. A changed or missing scope resets workspace views. Older hosts omit the scope, and reopening an app with a restored cookie starts with no in-memory scope. Save work before reauthentication when possible.

## Screen design

**Overview.** The first screen answers how much the business retained in the selected period. Income uses a solid green line with circles. Expenses use a dashed rust line with diamonds. Each currency has its own totals and graph. The Figures control exposes exact amounts, and View transactions opens the register for the same period and currency. [Apple guidance on charting data](https://developer.apple.com/design/human-interface-guidelines/charting-data)

**Workspace.** Tap the profile icon on Overview for account actions and read-only SimpleFIN status. Pull to refresh Bank Sync. Connection setup and sync management stay in the web workspace.

**Transactions.** A searchable, paginated register opens each record’s account, posting date, category, currency and amount. The period filter shows posted activity. The Overview link preserves its period and currency. Native navigation keeps the register available when the owner returns from a detail screen.

**Invoices.** A draft is a native form in document order. Business and client details come before line items, notes and the balance. Save draft and Close stay in the navigation bar. Preview PDF uses the workspace renderer to preserve the business’s fonts, logo, tax and currency settings. PDFKit displays the result, and Save PDF opens the system file exporter. Issuing requires a separate confirmation. Finance saves the draft first, so a rejected issue request can leave a saved draft. If another editor changes the invoice during a retry, review your edits before reloading the saved version. Choose **Back to Invoice** to cancel sign-in without discarding your edits. [Apple guidance on entering data](https://developer.apple.com/design/human-interface-guidelines/entering-data)

## Appearance and accessibility

The workbook uses system surfaces, SF Pro text styles, aligned financial numerals and a serif invoice title. The exclamation mark on the home screen and the sign-in wordmark use the existing Phooey artwork. System typography follows Dynamic Type. Chart legends, dash patterns and the figures view distinguish income from expenses independently of color. [Apple accessibility guidance](https://developer.apple.com/design/human-interface-guidelines/accessibility)

| Chart series | Light appearance on white | Dark appearance on #1C1C1E |
| --- | --- | --- |
| Income | #145C40 · 7.97:1 | #91D6B0 · 10.09:1 |
| Expenses | #9E4021 · 6.54:1 | #FFA87D · 9.03:1 |

The iOS deployment target is 17.0. The app uses SwiftUI, Swift Charts and PDFKit. Both sign-in paths use the same single-use mobile code and workspace session. The native register currently supports browsing and searching. Transaction creation and advanced invoice branding settings are available in the web workspace.

Machine-local signing may be set in Signing.local.xcconfig beside the project (ignored by Git); choose the correct Apple team and verify App Group/device provisioning in Xcode before a physical build.

## Native account creation

Choose **Create an Account** to use Apple, Google, or email. For email, enter the six-digit code before choosing a password. The app offers a new code after 30 seconds. A verified address already in use returns to sign-in.

Review the verified address, your name and an optional business name before tapping **Create Account**. Native signup uses one login across the suite. The Account gateway starts the existing 30-day suite trial for eligible new owners. **Try Again** retries workspace setup without creating another account. **Open Workspace** still requires a live mobile request, the verified Account session and Finance access.

## Native sign-in setup

- Deploy the matching Account gateway separately before testing native providers. It serves the Finance and Budget passkey association on `account.phooey.foo` and lists the allowed second factors. Older gateways may require **Sign in with Browser**.
- For `foo.phooey.finance`, enable Sign in with Apple and Associated Domains on the signing team. Check that the application identifier matches the Account association and group Apple sign-in with the existing Phooey primary App ID so linked identities match. Verify on a signed device before release.
- [GoogleSignIn.xcconfig](GoogleSignIn.xcconfig) contains the public [Finance iOS client](https://console.cloud.google.com/auth/clients?project=phooey) for `foo.phooey.finance` and team `BCU8ZR2922`. Xcode generates the client ID and reversed callback scheme. Keep the iOS client distinct from Budget’s. Never put a client secret in the app.
- The Account gateway uses Melody’s web client as the Google token audience for both apps and verifies the requesting iOS client separately. The config generator uses `financeGoogleServerClient` when specified. Otherwise it reuses `budgetGoogleServerClient` from the same Google project. Regenerate the hosted configs and release Account before distributing the app. On a signed device, test cancellation, returning sign-in and new account confirmation through **Continue with Google**.
- To run the synthetic client checks on macOS, compile from the repository root with `xcrun swiftc apps/finance/ios/PhooeyFinance/FinanceSignIn.swift tests/FinanceSignInChecks.swift -o /tmp/finance-signin-checks`, then run `/tmp/finance-signin-checks`. The gateway fixtures run with `npm test -- tests/hosted-budget-native.test.ts tests/hosted-signup.test.ts tests/hosted-auth-regression.test.ts`.
- Run the invoice retry, conflict and sign-in cancellation checks with `xcrun swiftc apps/finance/ios/PhooeyFinance/{FinanceSignIn,InvoiceDraft}.swift tests/FinanceInvoiceChecks.swift -o /tmp/finance-invoice-checks && /tmp/finance-invoice-checks` from the repository root.

The app holds the Account session only in memory. It uses a Finance mobile start and a separate Account login challenge. After verification, the explicit approval posts to `/cloud/mobile/authorize`. The server checks Finance access and the assigned workspace. Only the workspace dashboard cookie persists. Budget sessions, Budget registration proofs and standalone server keys cannot open Finance. Link additional providers in Phooey Account. A matching email alone cannot link a provider.
