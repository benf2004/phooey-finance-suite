# Phooey Budget on iPhone and iPad

## Users

- A household member enters a purchase while the receipt is available. They may have only one free hand or no connection. [Transaction entry](../../apps/budget/ios/PhooeyBudget/TransactionEditor.swift#L74)
- Someone checking a balance needs to distinguish posted cash, budget availability and a queued purchase. A partner may be changing the same records. [Balance](../../apps/budget/ios/PhooeyBudget/HomeBalance.swift#L13) · [Queue](../../apps/budget/ios/PhooeyBudget/App.swift#L330)
- A planner checks limits, schedules and reports side by side on iPad. A viewer can inspect records without changing them. An owner manages other people’s access. [Native workflows](../../apps/budget/ios/README.md) · [Sharing](../../apps/budget/ios/PhooeyBudget/Settings.swift#L292)

## Product

[Native Budget](../../apps/budget/ios/README.md) serves hosted and self-hosted households on iOS and iPadOS 18 and later. Compact entry and wide review share a household, device preferences and three optional [widgets](../../apps/budget/ios/BudgetWidgets/BudgetWidgets.swift).

## Constraints

Preserve the [shared engine](../../apps/budget/ios/Engine/bridge.ts), server permissions, household isolation, revision checks, authentication and offline eligibility. Keep the [four destinations and keyboard access](../../apps/budget/ios/PhooeyBudget/App.swift#L185). Preserve the [native palette](../../apps/budget/ios/PhooeyBudget/BudgetStyle.swift) and the [product preference for compact financial rows](../design.md). Adapt to text size, keyboard and available width before reducing information.

## Ethical stance

- Prevent **Missing Feedback**. Distinguish queued, submitted, posted and failed. Show what changed and where to recover.
- Prevent **Destructive Defaults**. Explain the affected records, household, date and permanence before a consequential write. Keep optional sharing and write permissions explicit.
- Prevent **Dead Ends**. Connect blocked actions to the missing prerequisite without circumventing access limits.
- Prevent **Inconsistent Patterns**. A local choice leaves the person beside the value. A draft commits only through its named action. [Entry eligibility](../../apps/budget/ios/PhooeyBudget/TransactionEditor.swift#L80) · [Household data](../../apps/budget/ios/PhooeyBudget/Settings.swift#L632)

## Success

A member can record an ordinary purchase in one draft, tell which amounts include it and find it again from Home. A planner can tell what a save affects before tapping. A household can resolve a conflict, manage access and recover a mistake without guessing which records will change.

## Open questions

Which task should win space on a small phone when quick entry and reviewing imported purchases compete?
