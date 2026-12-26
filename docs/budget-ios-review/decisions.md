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
