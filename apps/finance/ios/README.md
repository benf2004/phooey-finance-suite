# phooey! finance for iPhone and iPad

Open `PhooeyFinance.xcodeproj` in Xcode. Choose the **PhooeyFinance** scheme and an iPhone simulator.

## See the designs with sample data

Open either Swift file below, then choose **Editor → Canvas**. Click **Resume** if Xcode pauses the preview. The two previews use fictional business records and open without signing in.

| Preview | File | What to try |
| --- | --- | --- |
| OverviewPreview | PhooeyFinance/FinanceViews.swift | Compare the income and expense lines, then select Figures to read each month. |
| InvoiceEditorPreview | PhooeyFinance/Invoices.swift | Change the rate on the $800 invoice and watch the balance due update. |

Run the scheme to use the actual app. The SwiftUI welcome screen offers Apple, Google, email, passkey and account creation. The system authorization sheet handles credentials and workspace approval. The native app does not accept a Budget credential or a standalone server key. Saving, issuing and exporting PDFs require a configured hosted workspace.

**Compatibility.** The Account gateway and Melody overlay in this branch use an optional method hint to focus the chosen provider. Until both ship, earlier hosts can show the standard sign-in chooser again. An existing browser session can go straight to workspace approval. Switch Account removes this device’s workspace cookie and starts the next sign-in in an ephemeral browser. Sign Out Everywhere remains a separate confirmed action.

Each accepted grant can carry an opaque view scope derived from the verified account and workspace. The app preserves an open draft across reauthentication only when the in-memory scope and origin match. A changed or missing scope resets workspace views. Older hosts omit the scope, and reopening an app with a restored cookie starts with no in-memory scope. Save work before reauthentication when possible.

## Screen design

**Overview.** The first screen answers how much the business retained in the selected period. Income uses a solid green line with circles. Expenses use a dashed rust line with diamonds. Each currency has its own totals and graph. The Figures control exposes exact amounts, and View transactions opens the register for the same period and currency. [Apple guidance on charting data](https://developer.apple.com/design/human-interface-guidelines/charting-data)

**Workspace.** Tap the profile icon on Overview for account actions and read-only SimpleFIN status. Pull to refresh Bank Sync. Connection setup and sync management stay in the web workspace.

**Transactions.** A searchable, paginated register opens each record’s account, posting date, category, currency and amount. The period filter shows posted activity. The Overview link preserves its period and currency. Native navigation keeps the register available when the owner returns from a detail screen.

**Invoices.** A draft is a native form in document order. Business and client details come before line items, notes and the balance. Save draft and Close stay in the navigation bar. Preview PDF uses the workspace renderer to preserve the business’s fonts, logo, tax and currency settings. PDFKit displays the result, and Save PDF opens the system file exporter. Issuing requires a separate confirmation. Conflicting updates offer a reload of the saved version. [Apple guidance on entering data](https://developer.apple.com/design/human-interface-guidelines/entering-data)

## Appearance and accessibility

The workbook uses system surfaces, SF Pro text styles, aligned financial numerals and a serif invoice title. The exclamation mark on the home screen and the sign-in wordmark use the existing Phooey artwork. System typography follows Dynamic Type. Chart legends, dash patterns and the figures view distinguish income from expenses independently of color. [Apple accessibility guidance](https://developer.apple.com/design/human-interface-guidelines/accessibility)

| Chart series | Light appearance on white | Dark appearance on #1C1C1E |
| --- | --- | --- |
| Income | #145C40 · 7.97:1 | #91D6B0 · 10.09:1 |
| Expenses | #9E4021 · 6.54:1 | #FFA87D · 9.03:1 |

The iOS deployment target is 17.0. The app uses SwiftUI, Swift Charts and PDFKit. System-browser authentication preserves the existing single-use mobile code and workspace session. The native register currently supports browsing and searching. Transaction creation and advanced invoice branding settings are available in the web workspace.

Machine-local signing may be set in Signing.local.xcconfig beside the project (ignored by Git); choose the correct Apple team and verify App Group/device provisioning in Xcode before a physical build.

## Email sign-in boundary

The native Email button opens Phooey Account in ASWebAuthenticationSession. The mobile start route selects email at `/cloud/start?next=/cloud/account&mobileMethod=email`. After sign-in, Account verifies Finance access and the assigned workspace before issuing the single-use mobile grant.

Budget’s native form selects password or registration before email verification. The Account proxy in `apps/account/src/signup.ts` accepts that `continue` step only for `/cloud/budget` with a live Budget start nonce. Even a valid Budget nonce cannot authorize this step for `/cloud/account`. A native equivalent requires a Finance-scoped start proof and a supported handoff from the completed native session to the workspace grant. Never reuse Budget cookies or infer Finance access from a Budget session.
