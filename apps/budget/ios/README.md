# phooey! budget for iPhone and iPad

Open [PhooeyBudget.xcodeproj](PhooeyBudget.xcodeproj) and select the **PhooeyBudget** scheme. The app targets iOS and iPadOS 18 and connects to [hosted Budget](https://budget.phooey.foo) or a self-hosted Budget server over HTTPS. It has its own bundle identifier, session and storage.

## Run the app

Use Xcode 16 or later with an installed iOS simulator and Node.js 24.11 or later. From the repository root, install the locked dependencies once.

```sh
npm ci
npm --prefix apps/budget ci
open apps/budget/ios/PhooeyBudget.xcodeproj
```

Pick an iPhone or iPad simulator and press Command-R. For a physical device, choose a development team in Signing & Capabilities.

The Xcode build generates category icons from [Budget's web symbols and colors](../src/categorySymbols.ts) and the [shared catalog](../../../packages/shared/icons/catalog.ts). Make changes there to update both pickers. [The generator](Engine/category-icons.ts) uses the installed Node dependencies to render Lucide templates and packages the shared Fluent font alongside them. Keep the generated resources out of Git.

Use Apple, Google or email to sign up or return to an existing account. New accounts get 30 days of Budget, Finance and Invoicer free. If someone invited you, open the invitation in a web browser and join the household there. Then sign in to Budget on iOS with the same account. For a private installation, choose **Connect to your server**.

| Destination | What to try |
| --- | --- |
| Home | Check spending and balances, inspect recent activity and customize sections and your watchlist. |
| Wallet | Open the full register, check accounts, connect banks, review transfers and duplicates, organize categories and import statements. |
| Plan | Open Budget to set several limits at once, inspect purchases, move available amounts, fund envelopes, schedule bills and review projects. |
| Insights | Compare limits, choose accounts, tap spending slices, export results and manage assets, prices, rates and debt. |

Open **Home → Latest transactions** for the selected budget period or **Wallet → See all transactions** for the full register. The filter sheet previews matches. Reset takes effect when you tap **Show transactions**. Search and sort stay independent. Use **Budget Period** when the selected plan has different dates from This Month or Last Month. Custom supports open-ended dates.

Open **Insights** and choose a report. Spending, Cash flow and Net worth share the date range and account filters. Tap the spending heading on Home for a separate report covering its selected period. In Insights, choose an account or a currency group under **Accounts**. Tap a spending slice or row for its transactions. Use **Insights → Pivot** for a spending table or open **Advanced Reports on the Web** for compound filters.

Use **+ → Enter manually** or Command-N for quick entry. The same menu lets editors schedule a payment or create an account. Choose **Expense**, **Income** or **Transfer**. Refunds are under Income. Enter a note, add tags and set the time directly in the form. Open **More Details** for templates and scheduling. **From receipt** uses on-device text recognition to suggest a payee and amount. Review the values before saving. Budget does not attach or upload the image. Open **New Limit** or press Command-L in Budget to set a limit. In Budget, tap a date to choose a period or use the arrows to step through periods. In Insights, tap the date range to choose **This Month**, **Last Month**, **This Quarter**, **This Year**, or **Custom**. Clearing filters keeps the dates you chose. Use **Insights → Cash flow** to compare income and expenses across periods. Tap your initials for **Account**, where you can open the sync queue, switch households and change preferences. On iPad, expand the sidebar or hide it for more room. Wide windows show limits alongside purchases, accounts alongside recent activity and the spending chart beside its breakdown.

In **Wallet → Transactions**, use Filters to choose dates, amount bounds, transaction types, accounts, categories, tags, payees and groups. The bookmark menu remembers a filter for the current household until you switch households, sign out or quit the app.

The cloud button on Home opens **Bank sync** when online with hosted Budget. Owners can refresh SimpleFIN and inspect synced and missing accounts after a full refresh. General provider warnings and older jobs without account details leave the rows marked Linked. Queued offline entries remain available in **Account → Sync Queue**.

## App Lock

In **Account → Security → Privacy**, turn on **Require Face ID** and confirm your identity. Depending on the device, the switch may say **Require Touch ID** or **Require Device Passcode**. App Lock is off by default and applies to all households on this device. Budget asks you to unlock when you open it or return from the background. If you cancel, tap **Unlock Budget** to try again. You can also use the device passcode. Turning the lock off requires confirmation.

App Lock covers open forms and keeps their drafts in place while the app is running. Widget amounts and notification previews are controlled separately in **Account → Widgets** and iOS notification settings.

## Home and Organize

Tap the date above **Balance trend** to open **Period**. Choose a quick range or use **Custom period** for one day, before, after or between dates. The chart, spending and latest transactions follow the selection. Budget limits and upcoming payments keep their own schedules. Use the sliders at the top of Home to reorder, remove or add widgets. Tap a widget’s gear to change its display. **Edit dashboard → Add widget** previews Spending pace, Tag analysis, Cash flow, Top payees, Savings rate, Net worth and Assets & liabilities with household data. These are in-app cards. Home Screen widgets have separate privacy controls. If your household has always used calendar months, choose a month from the grid or tap **This Month**. If you use or have used a custom schedule, pick any date in the period or tap **Today**. The arrows step through years while the month grid is open and through budget periods otherwise.

Tap the line chart to inspect a day’s closing cash balance and the change since the opening balance. Tap **Latest transactions** to open the register. In **Spending by category** or **Insights → Spending**, tap a colored segment or its row to open the matching transactions.

**Balances** uses the chart’s closing date, either today or the end of the selected period. Home shows an estimate when Budget reconstructs balances from posted transactions or when some accounts have no history yet. It lists accounts left out of the estimate. If there’s no history at all or an asset needs a price, Home explains why it can’t show a total. In **Insights → Net worth**, tap the chart to inspect the value on a date. The chart uses the report’s account, currency and date range. It requires all included balances and asset prices.

In **Accounts → Organize → Rules**, choose **Add Rule**, enter part of a payee name and pick a category. **More Conditions** and **More Actions** reveal the other options. To apply a saved rule to older transactions, choose **Preview Matches** from the rule’s menu.

**Transaction Templates** are reusable transaction details. In **More Details**, enter a name in **Save as template** when saving a transaction. **Use Template** opens a new transaction dated today for you to review and save. Templates don’t post automatically.

## Reminders and email

Choose **Notifications** in Account for current items and recent activity. Open **Account → Notification settings** to choose in-app topics. Choose **Email** there to manage email topics and **Weekly Digest**. To show them on Home, turn on **Reminders** in **Customize Home**. In-app visibility is independent of email and push notifications.

For hosted accounts, open **Account → Notification settings → Push Notifications**. Select topics, optionally set Quiet Hours, and tap **Save**. Budget asks for iOS permission the first time you save a selection. If permission was denied, use **Open Settings** to allow notifications, then return to Budget and save. The switches apply to this device and household. An older sign-in may require signing in again.

**New Transactions** covers new entries from other devices, bank syncs, statement imports and scheduled postings. **Budget Changes** covers spending limits, changes to the budget period and plan adjustments. A direct change on this device does not trigger a matching transaction or budget push here. New spending alone does not count as a change to your limits. The other five topics follow the regular reminder checks. Quiet Hours use the device time zone reported when registering. A held alert can arrive on the next hourly check.

Previews omit amounts, names and merchants. The badge indicates new activity and clears when you open Budget. Tapping an alert opens the relevant list or budget in an accessible household. To stop pushes, tap **Turn Off All Push Notifications** in that household. See [APNs setup and testing](../../../docs/budget-apns.md) for deployment prerequisites.

In **Accounts → Organize → Tags**, open a tag such as *Reimbursements* and set **Remind Household** to the date you want to review it. The reminder appears once for the tag, regardless of the number of transactions using it. To clear or reschedule it for everyone, an Owner or Editor can open **Manage Tag Reminders** and change the date or turn off the switch. Scheduled items have their own **Remind Household** switch and lead time.

If hosted email is available, choose which reminder topics to receive by email. Messages include reminder names and dates without amounts. **Weekly Digest** is a separate opt-in for this household. It includes amounts and category names for the previous Monday through Sunday and arrives around 8 AM Monday in the household’s time zone. Your email preferences apply across devices.

## Limits and transfers

In **Budget → New Limit**, open **More Options** for rollover, rules and account adjustments. Choose categories together, enter an amount for each and check the preview before saving. A subcategory can have a smaller limit inside its parent. If Housing has $80 left, Repairs can use at most $80 even if its own remaining allowance is higher. Rollover follows each limit and counts once in the household total. Open a parent to inspect the purchases included in each limit, or use **Insights → Spending → Compare Limits** for an unfiltered period.

Open **Pending & Duplicates** in Accounts or Transaction Tools. Swipe left on a pending transaction to mark it as posted. Under Duplicates, compare dates and sources, then choose **Keep Both** or **Review** before merging.

In **Accounts → Transfer Matches**, switch between suggestions, automatic matches and manual transfers. A posted payment and deposit in different accounts match automatically when the currency and amount agree, their dates are within three days and each has exactly one possible partner. Categorized and reviewed entries qualify. Budget preserves account balances and excludes both sides from income and spending. Payments with several candidates stay separate for review. **Link Transactions** also finds older entries and transfers between currencies.

In **Add Transaction → Transfer**, choose a destination to record both sides, or tap **Link the other side** to use a deposit that already exists. If the amount is blank, choosing a deposit in the same currency fills it in. Saving adds only the withdrawal.

Open a saved transaction to link two existing entries. You can link equal and opposite amounts in the same account, such as a dividend and its reinvestment. Search by payee, category, account, date or amount. Use **Change** to replace the match in one save. All three records stay in their accounts. Linking requires an online editor and a server with support for manual transfer matches.

Use **Split & Link** on a posted transaction or during entry to match portions of up to 30 payments in the same currency. Choose deposits for an expense or withdrawals for a deposit. You can also select the payments together in Transactions and choose **Selection Actions → Split & Link**. Adjust each amount and confirm any remainder before tapping **Link**. For example, linking two $30 reimbursements to a $90 dinner leaves $30 as spending. Open any member of the group and choose **Unlink All** to restore the original entries.

**Unlink** restores the original entries. Unlinking or dismissing a pair prevents it from being automatically matched again. For a directly entered transfer, both entries remain transfers after unlinking. Budget hides Change and Unlink when the pair can’t be restored safely. Pending entries, linked refunds, split payments and asset activity stay out of automatic matching. Standalone positive expenses and scheduled postings require confirmation.

## Simulator previews

See sign-in on [iPhone SE](Previews/iPhoneSE-Welcome.png) and [iPhone in Dark Mode](Previews/iPhone-WelcomeDark.png).

| iPhone | iPad |
| --- | --- |
| [Sign in](Previews/iPhone-Welcome.png) | [Sign in](Previews/iPad-Welcome.png) |
| [Home](Previews/iPhone-Home.png) | [Home](Previews/iPad-Home.png) |
| [Spending by category](Previews/iPhone-Spending.png) | [Spending by category in Dark Mode](Previews/iPad-Spending.png) |
| [Transactions](Previews/iPhone-Register.png) | [Transactions](Previews/iPad-Register.png) |
| [Edit transaction](Previews/iPhone-Edit.png) | [Edit transaction](Previews/iPad-Edit.png) |
| [Budget](Previews/iPhone-Budget.png) | [Budget and purchases](Previews/iPad-Budget.png) |
| [New Limit](Previews/iPhone-Limits.png) | [New Limit](Previews/iPad-Limits.png) |
| [Transfer Matches](Previews/iPhone-Transfers.png) | [Transfer Matches](Previews/iPad-Transfers.png) |
| [New transfer](Previews/iPhone-TransferEditor.png) | [New transfer](Previews/iPad-TransferEditor.png) |
| [Link the other side](Previews/iPhone-TransferPicker.png) | [Link the other side](Previews/iPad-TransferPicker.png) |
| [Linked transaction](Previews/iPhone-Counterpart.png) | [Linked transaction](Previews/iPad-Counterpart.png) |
| [Insights](Previews/iPhone-Insights.png) | [Insights and breakdown](Previews/iPad-Insights.png) |
| [Accounts](Previews/iPhone-Accounts.png) | [Accounts and recent activity](Previews/iPad-Accounts.png) |
| [Quick entry](Previews/iPhone-Entry.png) | [Quick entry](Previews/iPad-Entry.png) |

## Hosted sign-in

One welcome screen handles signup and sign-in. Choose **Continue with Apple**, **Continue with Google**, **Continue with Email** or use an existing passkey. Apple and passkeys use AuthenticationServices directly. [Google Sign-In for iOS](https://developers.google.com/identity/sign-in/ios/sign-in) can display Google's system account or consent sheet.

Apple and Google recognize returning users by their linked provider identity. For a new account, Budget uses the name supplied by the provider or asks for a display name. If a different method already uses your email, sign in as usual and connect the provider in **Account → Security → Login methods**.

Choose **Continue with Email**, enter your address and tap **Continue**. If you already have a password, enter it on the next screen. New users verify a code before choosing a name and password. Two-factor authentication still applies after sign-in. Account verification and restoration only offer existing methods.

Release the account gateway first, then the Melody identity service, then the updated app. The native email flow uses the `continue` action with a live Budget nonce and login challenge. It reveals whether the address has a password before inbox verification, so both outcomes count against the same address and IP limits. Web and older clients still use `send`.

After a successful new signup, Budget checks eligibility and creates the household automatically. The 30-day bundle trial starts with household creation and ends on the same date for all three apps. No payment method is required and the trial ends without a charge. Returning users, including those without a household, keep their current access. Household owners can still send and revoke invitations from Settings. Recipients complete signup and accept invitations on the web. Signing in to that account on iOS opens the shared household without starting a personal trial.

To subscribe during a trial, choose **Account → Plan & billing**. In the last three days, household owners who can subscribe also see a link on Home. During sandbox testing, only designated accounts can complete a purchase or restore. Use **Restore Purchases** with the original Phooey account. Eligible signed-in accounts without a household can also start a trial on the plans screen. The account icon at the upper left opens **Profile and Security**. **Account → Plan & billing** shows access, the annual Budget plan and purchase restoration. Apple subscribers can manage their subscription in the system sheet. Stripe subscribers can open **Manage plan on Stripe** to manage their existing subscription. A separate Budget sign-in manages only its own identity. See the [App Store configuration and review checklist](../../../docs/budget-storekit.md).

On the US App Store, **Subscribe on the web** appears below the Apple offer when the same annual Budget plan costs less through Stripe. Sign in with the same Phooey account in your browser and check the plan and price before paying. Return to Budget to refresh access. The link stays hidden for sandbox accounts and while a purchase is pending.

When the hosted welcome screen opens, Budget prepares an anonymous Google sign-in challenge with Phooey Account. The app keeps it in memory for one use within two minutes and contacts Google only after a tap. Apple and Google send the Budget PKCE challenge and state with the provider options request. Email and passkey sign-in start at `/auth/mobile/start`. Budget validates the callback destination and state, then exchanges a short-lived code with its original verifier at `/auth/mobile/exchange`. Budget registers a new device key during that exchange. The app stores the private key and the Budget session in this device’s Keychain. It discards the portal cookies and provider credentials.

Hosted Budget stays signed in across launches. The app signs a single-use challenge to renew its 24-hour access cookie. **Sign Out** removes the local key and revokes the device when online. You can also revoke it from **Active sessions** in Phooey Account. Account security resets and suspension of a separate Budget sign-in still revoke access.

On registered iPhones and iPads using a shared Phooey account, **Account → Security** uses signed, single-use commands for login methods, two-factor authentication, profile and recovery, and active sessions. Only **Delete account** asks for a fresh Account sign-in. Password changes still require email verification. Linking a provider and registering a passkey still use the corresponding system prompts. Changes to sign-in methods or two-factor authentication revoke previous sessions. The signing device gets a new Budget-only registration and proves possession again to renew it. Web settings still require a recent sign-in.

Release the Account gateway with support for `native/settings` and the device commands on `/cloud/native/login-methods` before distributing this client. The Budget service supplies per-account SimpleFIN results for new sync jobs. The native UI tests use simulated providers and bank responses.

### Configure a hosted release

For device renewal, apply control migration `0021_budget_mobile_access.sql`, release the Budget service, then the account gateway, then the app. An existing login has no device key. The next full sign-in registers one. Older clients keep their original expiry.

1. In Apple Developer, enable **Sign in with Apple** and **Associated Domains** for `foo.phooey.budget`. Use [the same primary App ID group](https://developer.apple.com/help/account/capabilities/group-apps-for-sign-in-with-apple/) as Melody’s web Services ID so existing Apple subjects match. Refresh provisioning profiles. The signed application identifier must match `BCU8ZR2922.foo.phooey.budget` in the gateway’s association file.
2. [GoogleSignIn.xcconfig](GoogleSignIn.xcconfig) already contains the public iOS client prefix for Budget. Verify that the corresponding [iOS client](https://console.cloud.google.com/auth/clients?project=504523836478) uses bundle ID `foo.phooey.budget` and team ID `BCU8ZR2922`. If replacing the client, follow [Google’s iOS setup](https://developers.google.com/identity/sign-in/ios/start-integrating) in the same project as Melody’s web client. Enter only the part before `.apps.googleusercontent.com`. Xcode generates the full client ID and reversed callback scheme. Keep all secrets out of the app.
3. Release the updated Melody overlay and account gateway before distributing the app. The launch script sets `budgetGoogleServerClient` to Melody’s existing web client ID. When generating configs directly, set this field in the private resource manifest. The gateway needs both IDs for [Google token verification](https://developers.google.com/identity/sign-in/ios/backend-auth). It verifies provider tokens and one-time nonces. Returning users sign in by provider subject. For a new user, a five-minute, single-use challenge binds the verified email and provider subject to the original Budget request until Budget submits the display name. The same second-factor and household checks apply as for email sign-in.
4. Check that [the association file](https://account.phooey.foo/.well-known/apple-app-site-association) returns JSON without a redirect. The [passkey domain](https://developer.apple.com/documentation/authenticationservices/supporting-passkeys) is `account.phooey.foo`. On a signed device, test first-time signup and returning sign-in with both providers, an existing passkey, prompt cancellation, second-factor verification and logout.

## Self-hosted sign-in

1. Choose **Connect to your server**. Enter the HTTPS address of the standalone installation (for example, `https://house.example.test`) or the suite's Budget address (`https://house.example.test/budget`).
2. Tap **Check Server**. The app checks the installation's `/api/bootstrap` response without credentials. Verify the displayed address before continuing. If it is wrong, tap **Change Server**.
3. Enter your installation’s owner key (`ADMIN_KEY`) or a member access key and tap **Sign In**. A new member opens the private, single-use invitation link on that server first and saves the issued key.

The installation must have a trusted HTTPS certificate and accept requests directly at the entered address. The app rejects HTTP, arbitrary paths, embedded credentials, query strings, fragments and redirects. The Budget API uses a key for owner and member access on both standalone and suite installations. The app keeps the returned Budget session in Keychain and discards the key.

To switch accounts or servers, resolve pending entries and choose **Household → Sign Out** before signing in again. A server address, including its port and optional `/budget` mount, identifies a separate installation. Its session, preferences and saved ledgers are isolated from other installations.

## Shared services

The household service checks the revision and both entries before saving a transfer match. After queued entries are resolved, an Owner or Editor opening a household can automatically match its earlier transactions. Viewers never trigger a write. A running import or sync defers this check.

In **Accounts → Bank Connections**, check the last sync and retry interrupted imports. Owners can select once or twice daily. Use the web links for detailed history and larger account mappings. In **Accounts → Import & Export**, choose a recognized single-sheet statement and preview balance changes. For custom columns, date formats, multiple worksheets or bulk duplicate decisions, select the file again on the web. In **Transactions → Transaction Tools → Export Transactions**, export all or matching rows.

In **Account**, open the household name for details and **Connected Assistants**. Review permissions and revoke access here. Setup and activity history open on the web. Owners can export, reset or delete a household using the web link once pending entries have synced. Servers that do not yet advertise household links retain native reset and deletion controls. Personal deletion starts separately in **Account → My Account**.

Find **Budget settings** in Plan. Set funding accounts through **Savings & Envelopes**. In Accounts, **Show Archived** appears when accounts are archived. In Add Transaction, Budget remembers whether you opened **More Details** for this household.

## Home Screen widgets

In **Account → Widgets**, turn on **Show amounts in widgets** for the current household. The preview uses sample data and hides amounts while the switch is off. Touch and hold the Home Screen and choose **Edit → Add Widget**. Search for Budget. Each widget supports small, medium and large sizes on iPhone and iPad.

| Widget | Opens |
| --- | --- |
| Spending | Insights, filtered to the current calendar month through today. Refunds reduce spending. |
| Available budget | Budget for the current household period. The ring shows the share spent. |
| Cash balance | Accounts. The chart follows cash in the household currency. |

The widgets show confirmed totals. Open Budget to sync. Offline and queued entries have status labels. A snapshot expires at the earliest of the household’s next midnight, session expiry and 24 hours after the last sync. WidgetKit schedules the actual display refresh. Changing household or signing out clears the shared file and requests a timeline reload.

Register the `group.foo.phooey.budget` App Group for both `foo.phooey.budget` and `foo.phooey.budget.widgets` before device distribution. The widget extension uses Complete Data Protection. It reads one protected summary with integer amounts, aggregate chart points and freshness metadata. Only the app has the ledger, network client and session. The extension offers no Lock Screen families.

The simulator tests exercise snapshot validation, privacy, account changes, navigation and the three sizes. WidgetRenderTests attaches individual light and dark PNGs using native simulator windows with explicit widget margins. Verify the installed extension in the widget gallery and check locked-device behavior on a signed device before distribution.

## Local data and sync

- If a hosted access cookie expires offline, reconnect to renew it before viewing cached records. The app keeps the device key and queued entries through network outages. Self-hosted and older sessions require a new sign-in after expiry.
- A protected, atomic file per installation, user and household holds the latest confirmed ledger and pending entries. The app excludes this directory from device backups. Explicit sign-out removes the user’s cached ledgers and queued entries across households. When offline, sign-out clears local access but cannot revoke the session on the server.
- Owners and Editors can record new expenses and income offline. The queue shows pending entries separately from confirmed totals. Edits to existing records, transfers, shared settings and imports require a connection.
- The app refreshes on launch, in the foreground and when connectivity returns. It rechecks access and revision, preserves the exact transaction payload and request key for retries, and pauses conflicting entries for review. Compare possible duplicates before choosing **Use Existing Purchase** or **Keep Both**.
- Transaction and report exports, undo and Trash are available. Household backup and recovery remain outside this app.

## Implementation

SwiftUI renders the screens and Swift Charts renders the charts. The build phase in [Engine/build.sh](Engine/build.sh) bundles the shared household rules through [Engine/bridge.ts](Engine/bridge.ts) with the installed esbuild binary. JavaScriptCore runs the local bundle for calculations, previews and file conversions. Period, rollover, envelope and split allocation results stay available offline. Monetary amounts travel as integer minor units. The connected service remains authoritative for writes.

## Verify

Use Command-U with a simulator selected to run both test targets. The UI tests cover large text, canceling changes, saving multiple limits, rotating during entry, editing from search, splitting amounts, report controls and linking, changing and unlinking transfers. Unit tests exercise the bundled engine and a simulated household service using temporary storage and fictional records. UI tests launch a separate simulator app, `BudgetUITestHost`, with synthetic responses, temporary storage and an in-memory vault. The production target excludes the test host and its fixtures. The authentication tests exercise password verification, signup, recovery, sign-in state, server discovery, access keys, session changes and logout without contacting providers or production services. Live provider and passkey authorization need separate staging checks.

Run the companion service checks from the repository root.

```sh
npm test -- tests/budget.test.ts tests/bundle-access.test.ts
npm --prefix apps/budget test
npm run typecheck
npm --prefix apps/budget run typecheck
```

For a release check, use a disposable hosted household on two devices. Give Food $200 and Dining $50. Record $42.50 in Food offline and relaunch. Confirm the entry is queued and the confirmed Food balance stays at $200. Reconnect and verify one purchase, $157.50 remaining and the same result on the web. Move $25 from Dining to Food. Verify $182.50 remains and the account balance is unchanged.

Also check an invited Viewer, a removed member, a lost server response, an imported duplicate and a changed category. Try a narrow iPad window and rotate during entry. Review labels with VoiceOver, larger type, increased contrast, Reduce Motion and both appearances. Verify bank authorization and revocation with test provider accounts before distribution.

Machine-local signing may be set in Signing.local.xcconfig beside the project (ignored by Git); choose the correct Apple team and verify App Group/device provisioning in Xcode before a physical build.
