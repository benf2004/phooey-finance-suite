# Payees, aliases and rules

**A payee is the name you want to see. An alias is a name your bank uses for that payee.** One saved payee can have many aliases.

| Bank text | Alias to enter | Match | Payee you see |
| --- | --- | --- | --- |
| ACH ROBINHOOD CCB #123 | ROBINHOOD CCB | Contains | Robinhood |
| Ch JesusChrist 482 | Ch JesusChrist | Starts with | The Church of Jesus Christ of Latter-day Saints |
| JUNIPER BOOKS | Juniper Books | Exact match | Juniper Books |

## Find a transaction name

In **Payees**, choose **All** and search for the name you see in Transactions or the original bank name. If it matches a saved payee, look under that payee instead of **Unrecognized**. On the web, choose the transaction count to see dates, accounts, amounts and original names. In Budget on iOS, open the payee and tap **Transactions**. Searching **All** also finds ignored names.

Transfers count too. Each side keeps its own name, so a transfer can appear under two different payees. A payee alias or a rule that only renames the payee can update a transfer without changing its amount, category or link. Review past matches before saving. Names you edited by hand stay as you entered them.

## Change a payee icon

Edit a payee and paste its website. On Budget web, expand **Tags, location & website** first. Save the payee to start a fresh lookup. You can reopen the editor to see progress or choose **Retry**. The last working icon stays visible while the new one loads.

To use your own image, choose **Upload icon** and save. A small square copy stays with this payee in your household or workspace. Remove it to use website icons again.

## Save a bank name

A transaction can have a payee name without a saved payee. Start in your app’s payee list.

- **Budget** — Open **Organize → Payees**.
- **Finance** — Open **Payees**.

1. Choose **Unrecognized**. Frequently used names appear first.
2. Open a name and enter the name you prefer. Choose **Link to existing payee** to search saved names and aliases. You can also select several bank names together.
3. Check the preview under **Bank aliases**. Keep just the part that identifies the business. For example, remove a changing reference number.
4. Past matches start selected. Review the count, uncheck any exceptions or choose **Future only**. Budget can update 5,000 matches per save and Finance can update 500. Renaming past transactions leaves their amounts, categories, notes and tags alone.

To fix one purchase, edit its payee in **Transactions**. Leave **Remember this payee** off. Turn it on to recognize that bank name again when the option appears.

**Saved** lists your payees and their defaults. **Ignore** hides a name from Unrecognized. You can restore it under **Ignored**. Merging saved payees combines their names and aliases. Check the destination carefully. Undoing a batch of transaction edits does not undo a merge.

## Choose a match

- **Contains** finds the phrase anywhere. Use it when the bank adds text at both ends. A short alias like **Gas** also matches **Gaslight**.
- **Starts with** allows extra text after the phrase. It won’t match a bank prefix before it.
- **Exact match** requires the full name.

New aliases ignore capitalization and repeated spaces. Exact matches take priority over starts with, then contains. A longer alias wins within a match type. If a new match is still tied between two payees, use a more precise alias.

Older aliases keep their original behavior until you change their match type.

- **Budget** — **Bank prefix** checks for a word boundary.
- **Finance** — **Bank match** compares names after removing common bank formatting.

## When to use a rule

Use an alias when a bank name always means the same payee. Use a rule when something else matters, such as **only transactions from Checking**. A rule can set a payee without changing the category.

Phooey recognizes the payee first, then runs the first matching active rule in priority order. Match the payee to use the recognized name, or match the original bank text to distinguish two aliases. Payee defaults fill in missing details on new transactions. Review historical matches separately before applying a rule.

For assistant tools and permissions, see [Budget MCP](budget/mcp.md) or [Finance MCP](finance/mcp.md).
