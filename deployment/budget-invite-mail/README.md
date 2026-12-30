# Private transactional Budget invitation mail

The Worker receives only the exact internal invite/verified email-change/previous-address notice contract from the account portal's private service binding. It validates the exact HTTPS account host, action path, one-use token format, fixed subject, lifetime and unsubscribe token. It rejects arbitrary URLs or content and delivers approved messages through Cloudflare Email Sending. Provider details, recipients, tokens, and credentials are neither logged nor returned. No public domain, workers.dev endpoint, or preview is permitted; do not attach a public route.

Configure the native `BUDGET_EMAIL` binding with `allowed_sender_addresses` restricted to the single `BUDGET_SENDER_ADDRESS` mailbox on an enabled Cloudflare sending domain. This Worker needs no provider secrets. Set the exact gateway manifest `budgetInviteMailService=phooey-budget-invite-mail` and `separateBudgetLogin=true` only after the real account origin, membership and delivery to an explicitly approved controlled test mailbox are verified; until then leave both settings absent.

## Sender and release checks

Use the same canonical HTTPS `BUDGET_ORIGIN` as the gateway and Budget Worker. Only the official Budget host defaults to Phooey’s published legal name and postal address. Independent hosts must set `ACCOUNT_ORIGIN`, `BUDGET_ORIGIN` and a one-line `BUDGET_MAIL_ADDRESS` containing their own legal name and current postal address. Keep that line in sync with the Budget Worker.

Apply the [Budget email rollout](../../docs/budget.md#unsubscribe-and-release-checks) to the gateway, Budget service and this private Worker together. Both `/send` and the private non-sending `/validate` endpoint require `unsubscribeToken` as 64 lowercase hexadecimal characters. The gateway obtains each recipient’s token from CONTROL. This token is independent of the single-use sign-in link. The private Worker builds the unsubscribe URL on its configured Budget host. A validation probe can use a synthetic value such as 64 zeros. Never send probe messages to a real provider.

The gateway checks the recipient’s preference before requesting a separate sign-in invitation. Verification of a new login and a security alert to the old address still go out after an opt-out. Their unsubscribe links stop optional Budget email only.

## Tests

Unit tests inject the native email binding and cover invitations, verification and security notices. The private connectivity endpoint only checks binding configuration. Neither that endpoint nor validation sends mail. A message ID confirms provider acceptance. The gateway sends each action once and issues a fresh single-use token on explicit resend. Verify controlled inbox delivery before enabling new installations.
