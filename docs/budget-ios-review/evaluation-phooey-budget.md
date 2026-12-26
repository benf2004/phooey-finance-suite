# Phooey Budget for iPhone and iPad

## Anti-Pattern Verdict

Significant issues in save feedback and recovery.

## Priority Issues

### Major

#### Save silently depends on the visible settings segment
- **What happens**  [Period & Accounts](../../apps/budget/ios/PhooeyBudget/LimitEditors.swift#L486) holds three editable sections. Changing spending accounts, switching to Funding and saving submits the funding command alone.
- **Why it matters**  A planner can leave believing the spending accounts changed too.
- **Breaks**  Visibility of system status and error prevention.
- **Change**  [Give spending, funding and calendar independent edit destinations and saves.](screen-guide.html#period-accounts)

#### A dismissal can lose an edited draft
- **What happens**  [LedgerForm](../../apps/budget/ios/PhooeyBudget/LedgerControls.swift#L393) and [PlanForm](../../apps/budget/ios/PhooeyBudget/PlanSupport.swift#L188) dismiss on Cancel and guard interactive dismissal while saving. Stale values require reopening.
- **Why it matters**  Someone interrupted during a split or multi-limit edit can lose several entries or have to reconstruct them after a refresh.
- **Breaks**  User control and freedom, Broken Error Recovery.
- **Change**  [Guard modified drafts and offer review against current values before reapplying edits.](screen-guide.html#fields-pickers-drafts)

#### A Home shortcut can change the question
- **What happens**  [Recent Activity](../../apps/budget/ios/PhooeyBudget/Home.swift#L132) filters by period but [its heading](../../apps/budget/ios/PhooeyBudget/Home.swift#L233) opens a fresh register. Spending switches tabs without setting the [report or range](../../apps/budget/ios/PhooeyBudget/Insights.swift#L15).
- **Why it matters**  An amount can appear to change because another period or filter is in effect.
- **Breaks**  Consistency and standards, recognition over recall.
- **Change**  [Carry the preview scope into the destination and expose a way to broaden it.](screen-guide.html#activity-spending-shortcuts)

#### Turning off every limit can repopulate the Watchlist
- **What happens**  [Unchecked switches](../../apps/budget/ios/PhooeyBudget/Home.swift#L501) produce an empty set, which [passes every limit through the filter](../../apps/budget/ios/PhooeyBudget/Home.swift#L335) before the row cap.
- **Why it matters**  Clearing the last selection has the opposite visible effect to the preceding choices.
- **Breaks**  Match between the system and the real world.
- **Change**  [Separate all limits, a chosen subset and hiding the section.](screen-guide.html#customize-home)

### Minor

#### Ordinary fields open independent pickers inside a draft
- **What happens**  [LedgerChooser](../../apps/budget/ios/PhooeyBudget/LedgerControls.swift#L182) opens a searchable sheet for every list size. [Payee and tags](../../apps/budget/ios/PhooeyBudget/TransactionEditor.swift#L411) add dedicated sheets. [Transfer search](../../apps/budget/ios/Previews/iPad-TransferPicker.png) covers the original form.
- **Why it matters**  A person cannot keep the purchase in view while comparing a small set of valid alternatives.
- **Breaks**  Flexibility and efficiency of use.
- **Change**  [Keep short choices inline and push long searches in the editor.](screen-guide.html#add-edit)

#### The same-looking filter edits behave differently
- **What happens**  [Register filters](../../apps/budget/ios/PhooeyBudget/Transactions.swift#L709) mutate live bindings. [Report filters](../../apps/budget/ios/PhooeyBudget/Insights.swift#L245) wait for Apply. Some report filters only affect posted activity.
- **Why it matters**  A person backing out can retain an unintended scope or misread which filters explain a total.
- **Breaks**  Consistency and standards, visibility of system status.
- **Change**  [Use visible live filters for simple constraints and explicit Apply for staged changes.](screen-guide.html#report-scope-filters)

#### Saving a pivot can imply more than it retains
- **What happens**  [Save View](../../apps/budget/ios/PhooeyBudget/SpendingPivot.swift#L139) records axes, shading, currency and optional account and category. [Loading](../../apps/budget/ios/PhooeyBudget/SpendingPivot.swift#L65) replaces the shared filters without restoring payee or type.
- **Why it matters**  A saved comparison can reopen with a different population of purchases.
- **Breaks**  Missing Feedback.
- **Change**  [Show the saved scope beside the name and disclose what loading will replace.](screen-guide.html#spending-pivot)

### Cosmetic

#### Optional controls have more visual weight than the fields they affect
- **What happens**  [Quick entry](../../apps/budget/ios/Previews/iPhone-Entry.png) groups Note, Tags and Split as equal pills between separate cards. [Edit](../../apps/budget/ios/Previews/iPhone-Edit.png) gives linking a full-width row above them.
- **Why it matters**  The eye has to cross several groups to distinguish classification, payment and annotations.
- **Breaks**  Aesthetic and minimalist design.
- **Change**  [Attach optional actions to the fields they modify and use one disclosure for secondary details.](screen-guide.html#splits-refunds-details)

## Positive Findings

- [The wide Budget layout](../../apps/budget/ios/Previews/iPad-Budget.png) keeps the selected limit and its purchases together.
- [Queue resolution](../../apps/budget/ios/PhooeyBudget/App.swift#L345) keeps the possible posted match accessible before discarding a local copy.
- [Transfer actions](../../apps/budget/ios/PhooeyBudget/Transfers.swift#L50) verify the revision and eligibility before changing a pair.
- [Widget routes](../../apps/budget/ios/PhooeyBudget/App.swift#L200) protect an open editor from replacement.
