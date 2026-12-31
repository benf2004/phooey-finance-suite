import { sendTransactional } from "./phooey-mail";
import { z } from "zod";
import type { formatBudgetMail } from "./budget-mail";

export type BudgetSender = {
  BUDGET_EMAIL?: SendEmail;
  BUDGET_SENDER_ADDRESS?: string;
};

export function configuredSender(env: BudgetSender) {
  const email = env.BUDGET_SENDER_ADDRESS;
  return typeof env.BUDGET_EMAIL?.send === "function" &&
    email &&
    z.email().max(254).safeParse(email).success
    ? email
    : undefined;
}

// All six templates go through the sender-restricted Workers binding. Never
// pass through user-supplied headers or log exceptions containing addresses.
export async function sendBudgetMail(
  env: BudgetSender,
  to: string,
  subject: string,
  mail: ReturnType<typeof formatBudgetMail>,
) {
  const from = configuredSender(env);
  if (!from || !env.BUDGET_EMAIL || !z.email().max(254).safeParse(to).success)
    return false;
  // Give each inline part a globally unique MIME Content-ID (RFC 2392).
  // Pass PNG bytes directly so the binding handles transfer encoding.
  let html = mail.html;
  const attachments = mail.attachments.map((image) => {
    const contentId = crypto.randomUUID() + "@" + from.split("@")[1];
    html = html.replaceAll(`src="cid:${image.contentId}"`, `src="cid:${contentId}"`);
    return {
      ...image,
      contentId,
      content: Uint8Array.from(atob(image.content), (char) => char.charCodeAt(0)),
    };
  });
  return sendTransactional(
    env.BUDGET_EMAIL,
    from,
    to,
    { subject, ...mail, html, attachments },
    "budget.email.rejected",
  );
}
