# Troubleshooting

## Due assignments and tasks

If coursework is missing, [check Canvas and Learning Suite sync](due/sync.md#if-something-is-missing). For a missing alert, [check reminder permissions](due/tasks.md#set-a-reminder). For assistant access, [review your Due connections](due/mcp.md#test-and-review-access).

## Bank sync

**Budget and Finance**

| Problem | What to try |
| --- | --- |
| Setup token expired or already used | Check whether the connection was created. Refresh the account list if connected. Otherwise create a new setup token in SimpleFIN and paste it into the correct app. |
| Institution not available | Check SimpleFIN Bridge for current availability or import a CSV instead. |
| Missing accounts | Open SimpleFIN to verify the bank connection, then refresh the account list in Phooey and select the missing accounts. |
| Sync failed or is behind | Check the last successful sync and job history. Confirm SimpleFIN's subscription and institution connection are active. Try refreshing after the provider updates. |
| Older transactions missing | Request additional history in Finance if available, or use CSV import. Institutions can limit the history they provide. |
| Duplicate accounts | Check the accounts you selected. In Budget, map to the corresponding existing account rather than creating a second one. Review before deleting any records. |

SimpleFIN normally refreshes data on a daily basis; a new bank transaction may not arrive immediately. Bank sync imports data and cannot move funds.

## CSV import

**Budget and Finance**

If amounts are wrong, review the debit/credit signs, date format, and column mappings in the preview. Correct the file or mappings before confirming. If the import overlaps an earlier import or bank sync, review duplicates. See [Budget](budget/import-csv.md) or [Finance](finance/import-csv.md).

## Transfer matching

**Budget and Finance**

Check for a posted matching entry in another account. Confirm the amount and direction, and remove a split or save unrelated edits before attempting to link. Read the [Budget](budget/link-transactions.md) and [Finance](finance/link-transactions.md) guides.

## Invoice PDF

**Invoicer**

Preview the final document before sending it. If it contains a demo watermark, use the signed-in workspace rather than the public demo. Check that the invoice is saved or issued before returning to it later.

## Subscription invoices and receipts

Open [Billing in Phooey Account](https://account.phooey.foo/cloud/account/billing) and find the payment by date, amount or card ending. Choose **Invoice** or **Receipt** to download the matching PDF. If the documents are still being prepared, check back in a few minutes. Free trials have no payment to download.

Both documents use the billing address available to Stripe at payment time. If the PDF directs you to an attachment, open its attachments panel in a PDF reader and choose **billing-name.txt** or **billing-address.txt**.

If Apple billed you through the App Store, [view your Apple purchase history](https://reportaproblem.apple.com/) or look for the receipt from Apple in your email. Apple Pay purchases made on the Phooey website appear in Phooey Account.

## Subscription and privacy

Phooey's hosted subscription and SimpleFIN Bridge are separate. You can use manual account entry and CSV imports without a Bridge subscription. Never send setup tokens, access credentials, or bank login details to support.

For questions about SimpleFIN itself, go to [SimpleFIN Bridge](https://beta-bridge.simplefin.org/).
