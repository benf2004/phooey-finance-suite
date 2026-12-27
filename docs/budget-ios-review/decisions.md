## 2026-12-26 · Budget is the native product under review
- Decided by: Project owner
- Why: The request names Phooey Budget, its screen flow and the reasons behind control placement.
- Rejected: Including Finance would mix two native apps with different workflows.
- Rests on: The product selection in this conversation and the [Budget native overview](../../apps/budget/ios/README.md).

## 2026-12-26 · Recommendations precede implementation
- Decided by: Codex (default)
- Why: The [context](context-phooey-budget.md) captures the inherited constraints, the [evaluation](evaluation-phooey-budget.md) sets fix order and the [guide](screen-guide.html) connects individual controls to user tasks with four interactive examples.
- Rejected: Changing production SwiftUI or trialing changes on a physical device would exceed this review.
- Rests on: The request for recommendations, the [project instructions](../../AGENTS.md), Intent 1.7.5 and Evaluate 1.7.5.

## 2026-12-26 · Quick entry gets priority on a small phone
- Decided by: Codex (default)
- Why: Typing a purchase under interruption benefits from preserving the amount, payee and account across choices.
- Rejected: Making every field visible would crowd the row that explains the money, while putting each input in a separate sheet would cover it.
- Rests on: [Entry](../../apps/budget/ios/Previews/iPhone-Entry.png), [Edit](../../apps/budget/ios/Previews/iPhone-Edit.png), [shared controls](../../apps/budget/ios/PhooeyBudget/LedgerControls.swift#L161) and [iOS navigation patterns](https://github.com/wshobson/agents/blob/main/plugins/ui-design/skills/mobile-ios-design/references/ios-navigation.md).

## 2026-12-26 · The interaction follows the scope of the action
- Decided by: Codex (default)
- Why: Field-level choices can update beside their result, searchable collections benefit from navigation, and data loss or access changes warrant a deliberate review.
- Rejected: Eliminating all popups would remove useful protections for irreversible changes, system authentication and document access.
- Rests on: [Mobile iOS Design](https://github.com/wshobson/agents/tree/main/plugins/ui-design/skills/mobile-ios-design), [transfer actions](../../apps/budget/ios/PhooeyBudget/Transfers.swift#L366) and [household data](../../apps/budget/ios/PhooeyBudget/Settings.swift#L632).

## 2026-12-26 · Spending, funding and calendar remain separate writes
- Decided by: Codex (default)
- Why: Each section builds a different command and calendar changes can require a separate conflict review.
- Rejected: Combining all edits under a single submit would require new cross-section validation and a clear atomicity guarantee.
- Rests on: [PlanConfiguration](../../apps/budget/ios/PhooeyBudget/LimitEditors.swift#L486).

## 2026-12-26 · Current behavior is grounded in the native source at de4d9c2
- Decided by: Codex (default)
- Why: Source and 30 checked-in [previews](../../apps/budget/ios/Previews/) support an inspection of reachable controls and saved layouts. The previews can predate recent changes. They do not establish task frequency, live assistive technology behavior or observed usability. The browser checks exercise the guide alone.
- Rejected: Mixing in the concurrent vendor-icon branch or treating saved images as current simulator captures would blur the baseline. No live native walkthrough, user study, private financial data or physical-device test was used.
- Rests on: [Native views](../../apps/budget/ios/PhooeyBudget/), [widgets](../../apps/budget/ios/WidgetShared/BudgetPanel.swift), [synthetic test paths](../../apps/budget/ios/PhooeyBudgetUITests/) and [the four-tab layout](../../apps/budget/ios/PhooeyBudget/App.swift#L182).

## 2026-12-26 · First implementation pass

The project owner requested implementation and simulator testing after the review. The [guide](screen-guide.html) and [evaluation](evaluation-phooey-budget.md) describe the original experience. The following decisions apply to the first implementation.

| User task | Decision and reason |
| --- | --- |
| Set household rules | [Period & Accounts](../../apps/budget/ios/PhooeyBudget/LimitEditors.swift) summarizes three independent edits. Each editor names the command it saves, so moving from Spending to Funding cannot silently drop a spending change. The funding estimate sits beside the protection interval because the interval changes what can be allocated. |
| Finish an interrupted entry | [Ledger forms](../../apps/budget/ios/PhooeyBudget/LedgerControls.swift) and [planning forms](../../apps/budget/ios/PhooeyBudget/PlanSupport.swift) block interactive dismissal of changed drafts. Cancel offers Keep Editing or Discard Changes. For an ordinary transaction, limit or period setting, Review Changes lets a user retain a draft only if the same household still has the same underlying records. Reopening remains necessary after conflicting changes. No automatic merge occurs. |
| Check a number from Home | [Recent Activity](../../apps/budget/ios/PhooeyBudget/Home.swift) opens the register with the last included day of the period. Removing that range leaves search intact. Spending opens an independent report with the displayed dates so the Insights tab retains its previous work. A watchlist with no matching selection can never silently show every limit. |
| Categorize a purchase | [Entry](../../apps/budget/ios/PhooeyBudget/TransactionEditor.swift) puts payee suggestions below the focused name, Split next to Category and Pending beside Date. Short lists expand inline. Longer searches use the editor’s stack so Back returns to the same draft. The outer sheet still separates a new record from browsing. |
| Narrow results | [Register filters](../../apps/budget/ios/PhooeyBudget/Transactions.swift) replace the results temporarily and show the match count. Apply commits the draft, Cancel abandons it, and removing an individual applied filter is immediate. A separate navigation push from the searchable register caused an iPhone toolbar hang in testing. |
| Save a comparison | [Spending Pivot](../../apps/budget/ios/PhooeyBudget/SpendingPivot.swift) names views inline and shows the scope each view will restore. The current dates carry over. Payee and type are not saved by the existing view model. |

[Unit coverage](../../apps/budget/ios/PhooeyBudgetTests/HomeFlowTests.swift) exercises migration, date boundaries and revision safety. [Simulator flows](../../apps/budget/ios/PhooeyBudgetUITests/FlowTests.swift) use the existing synthetic household. The remaining screen-by-screen suggestions are a backlog.

## 2026-12-26 · Follow-up to the simulator review

| Screen | Placement and reason |
| --- | --- |
| Add Transaction | [Payee suggestions](../../apps/budget/ios/PhooeyBudget/TransactionEditor.swift) need room above the keyboard for Show All Matches. Note and Tags share a row while both are collapsed and their labels fit. Each field gets its own row when opened. Payment remains under More Details so it does not push scheduled payment matching down. |
| Transfer | [Use Existing Deposit](../../apps/budget/ios/PhooeyBudget/TransferPicker.swift) names both the action and the picker for a new transfer. An existing transaction could be on either side, so its picker retains Link the Other Side. |
| Optional dates | [Each filled date](../../apps/budget/ios/PhooeyBudget/PlanSupport.swift) has a separate 44-point clear button. A date-specific accessibility label distinguishes the two bounds without squeezing the date text. |
| Planning | [Spending and Funding](../../apps/budget/ios/PhooeyBudget/LimitEditors.swift) keep the full account labels on the overview. Shorter editor titles leave room for the explicit save actions. Category Order matches the destination title and fits the options menu. |
| Category icons | The [UI test host](../../apps/budget/ios/UITestHostInfo.plist) needs the same font registration as the app. Missing registration produced fallback characters in screenshots even though the font was bundled. Stored icon identifiers and the production catalog stay the same. |
