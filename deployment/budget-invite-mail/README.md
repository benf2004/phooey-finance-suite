# Private transactional Budget invitation mail

The Worker receives only the exact internal invite/verified email-change/previous-address notice contract from the account portal's private service binding. It validates the exact HTTPS account host, action path, one-use token format, fixed subject, lifetime and unsubscribe token. It rejects arbitrary URLs or content and forwards approved messages to Resend. Provider details, recipients, tokens, and credentials are neither logged nor returned. No public domain, workers.dev endpoint, or preview is permitted; do not attach a public route.

Required secrets: a provider API key restricted to sending on the approved verified Phooey domain (`RESEND_API_KEY`) and the approved from mailbox (`RESEND_SENDER_ADDRESS`). Provision the sender/key's authorized scope separately; do not duplicate or export existing production credentials by default. Set the exact gateway manifest `budgetInviteMailService=phooey-budget-invite-mail` and `separateBudgetLogin=true` only after the real account origin, membership and delivery to an explicitly approved controlled test mailbox are verified; until then leave both settings absent.

## Sender and release checks

Use the same canonical HTTPS `BUDGET_ORIGIN` as the gateway and Budget Worker. Only the official Budget host defaults to Phooey’s published legal name and postal address. Independent hosts must set `ACCOUNT_ORIGIN`, `BUDGET_ORIGIN` and a one-line `BUDGET_MAIL_ADDRESS` containing their own legal name and current postal address. Keep that line in sync with the Budget Worker.

Apply the [Budget email rollout](../../docs/budget.md#unsubscribe-and-release-checks) to the gateway, Budget service and this private Worker together. Both `/send` and the private non-sending `/validate` endpoint require `unsubscribeToken` as 64 lowercase hexadecimal characters. The gateway obtains each recipient’s token from CONTROL. This token is independent of the single-use sign-in link. The private Worker builds the unsubscribe URL on its configured Budget host. A validation probe can use a synthetic value such as 64 zeros. Never send probe messages to a real provider.

The gateway checks the recipient’s preference before requesting a separate sign-in invitation. Verification of a new login and a security alert to the old address still go out after an opt-out. Their unsubscribe links stop optional Budget email only.

## Tests

Unit tests use an injected transport. Before the unsubscribe update, a synthetic HTTPS lab exercised one approved real provider delivery to a controlled mailbox, verified delivery, redeemed that same token only in the isolated lab, checked Budget-only access and rejected replay. Email replacement and old-address notice are covered by synthetic tests. A non-sending private connectivity probe confirms the restricted credential cannot list provider domains; the validation endpoint never sends. Use manual redirect mode and a deterministic provider idempotency key, without forwarding credentials to redirects. For future new deployments, verify controlled delivery before enabling invitations, and keep existing users unchanged.
