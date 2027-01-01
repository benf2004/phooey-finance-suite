import artwork from "./phooey-wordmark.json" with { type: "json" };

// Account and Budget use the same suppression list. Each address gets an
// opaque, durable unsubscribe capability, independent of sessions and invites.
async function recipientKey(email: string) {
  const input = "budget-mail\n" + email.trim().toLowerCase();
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export async function budgetMailGeneration(db: D1Database, email: string) {
  return db
    .prepare("SELECT generation FROM budget_email_recipients WHERE recipient=?")
    .bind(await recipientKey(email))
    .first<string>("generation");
}

export async function budgetRecipient(db: D1Database, email: string) {
  const key = await recipientKey(email);
  const read = () =>
    db
      .prepare(
        "SELECT token,generation FROM budget_email_recipients WHERE recipient=?",
      )
      .bind(key)
      .first<{ token: string; generation: string | null }>();
  let row = await read();
  if (!row) {
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    await db
      .prepare(
        "INSERT INTO budget_email_recipients(recipient,token) VALUES(?,?) ON CONFLICT(recipient) DO NOTHING",
      )
      .bind(key, token)
      .run();
    row = await read();
    if (!row) throw new Error("Email settings are unavailable.");
  }
  return { ...row, blocked: !!row.generation };
}

export function mailAddress(
  origin: string | undefined,
  configured: string | undefined,
) {
  if (
    !origin ||
    !URL.canParse(origin) ||
    !origin.startsWith("https://") ||
    new URL(origin).origin !== origin
  )
    return;
  const address = configured?.trim();
  if (address)
    return address.length >= 10 &&
      address.length <= 500 &&
      !/[\x00-\x1f\x7f]/.test(address)
      ? address
      : undefined;
  // Published contact in apps/legal/build.mjs. Independent operators supply
  // their own sender name and physical mailing address.
  if (origin === "https://budget.phooey.foo")
    return "AI Prompt Genius LLC, 788 N 700 E Apt 2, Provo, UT 84606, United States";
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const table =
  'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
const muted = "font-size:14px;line-height:21px;color:#57667b";
export const wordmark = {
  filename: "phooey.png",
  type: "image/png",
  disposition: "inline" as const,
  contentId: "phooey-logo",
  content: artwork.png,
};

// Reference the same MIME part in every Budget template, including the digest.
export const budgetMailBrand = `<img src="cid:${wordmark.contentId}" alt="phooey!" width="97" height="33" style="vertical-align:middle;display:inline-block;font-size:18px;line-height:30px;color:#4b2948;font-weight:bold"><span style="font-size:22px;color:#152238;font-weight:480;letter-spacing:-.85px;vertical-align:middle;margin-left:4px">budget</span>`;

type MailContent = {
  kind: "signin" | "verify" | "security" | "household" | "reminders" | "digest";
  url?: string;
  role?: "editor" | "viewer";
  items?: { title: string; detail: string }[];
  digest?: {
    html: string;
    text: string;
    settings: string;
    household: string;
    attachments: (Extract<EmailAttachment, { disposition: "inline" }> & {
      content: string;
    })[];
  };
};

function content(message: MailContent) {
  const { kind, role, items, url, digest } = message;
  if (kind === "digest" && digest)
    return {
      ...digest,
      preview: "Your weekly income, spending and cash flow summary.",
      reason: "You turned on the weekly digest for this household.",
    };
  let title: string,
    summary: string,
    detail: string,
    reason: string,
    action = "",
    list = "";
  switch (kind) {
    case "reminders":
      if (!items?.length) throw new Error("Missing reminders.");
      if (items.length === 1) {
        title = items[0].title;
        summary = items[0].detail;
      } else {
        title = "Your Budget reminders";
        summary = items
          .map((item) => item.title + "\n" + item.detail)
          .join("\n\n");
        list = items
          .map(
            (item, index) =>
              `<p style="margin:0;padding:12px 0;${index ? "border-top:1px solid #ccd9ef" : ""}">
             <strong style="font-size:17px;line-height:24px">${escape(item.title)}</strong><br>
             <span style="font-size:15px;line-height:22px;color:#263e68">${escape(item.detail)}</span>
           </p>`,
          )
          .join("");
      }
      detail =
        "You can change which reminders arrive by email in Budget’s notification settings.";
      reason = "You turned on reminder emails for this household.";
      action = "Review reminders";
      break;
    case "household":
      title = "Join a shared household";
      summary =
        "A household owner invited you to join as " +
        (role === "editor" ? "an editor" : "a viewer") +
        ". Everyone in the household can see all its financial records.";
      detail =
        "Sign in with the invited address. This single-use link expires in 24 hours. If you need a new link, ask the household owner.";
      reason =
        "A household owner sent this invitation to your address. If you weren’t expecting it, you can ignore it.";
      action = "Review invitation";
      break;
    case "signin":
      title = "Set up your Budget sign-in";
      summary = "You were invited to use a separate sign-in for Phooey Budget.";
      detail =
        "This link expires in 24 hours. If you did not expect this message, ignore it.";
      reason = "An account owner invited this address to set up Budget.";
      action = "Set up Budget";
      break;
    case "verify":
      title = "Verify your new sign-in";
      summary = "Confirm the change to your Phooey Budget sign-in.";
      detail =
        "This link expires in 30 minutes. If you did not request this change, ignore this email. Your sign-in will stay the same.";
      reason = "Someone requested this address as their new Budget sign-in.";
      action = "Verify new sign-in";
      break;
    case "security":
      title = "Your Budget sign-in changed";
      summary =
        "Your Budget sign-in email was changed. If this wasn’t you, contact support.";
      detail =
        "For your security, open Phooey directly to get help with your account.";
      reason = "This was the previous sign-in address for a Budget account.";
      break;
    default:
      throw new Error("Missing digest.");
  }
  if (action && !url) throw new Error("Missing email action.");
  return {
    household: "",
    reason,
    preview:
      kind === "reminders"
        ? "Your latest reminders from Phooey Budget."
        : summary,
    text: [
      title,
      summary,
      ...(action ? [action + "\n" + url] : []),
      detail,
    ].join("\n\n"),
    html: `<tr><td class="pad" bgcolor="#eef4ff" style="padding:24px 32px 26px;overflow-wrap:anywhere;word-break:break-word">
        <h1 style="font-size:26px;line-height:32px;letter-spacing:-.7px;margin:0 0 10px">${escape(title)}</h1>
        ${list || `<p style="font-size:16px;line-height:24px;margin:0;color:#263e68">${escape(summary)}</p>`}
        ${action ? `<p style="margin:21px 0 0"><a href="${escape(url!)}" style="display:inline-block;padding:12px 19px;font-size:15px;line-height:21px;background:#2056d9;color:#fff;border-radius:4px;font-weight:600;text-decoration:none">${escape(action)}</a></p>` : ""}
      </td></tr>
      <tr><td class="pad" style="padding:22px 32px;font-size:15px;line-height:23px">${escape(detail)}</td></tr>`,
  };
}

function digestDocument(
  digest: NonNullable<MailContent["digest"]>,
  preview: string,
  reason: string,
  link: string,
  label: string,
  address: string,
) {
  const action =
    "display:inline-block;padding:10px 0;color:#2056d9;text-decoration:underline;line-height:24px";
  return `<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>
    @media(min-width:501px){.other{font-size:24px!important}}
    @media(max-width:569px){.pad{padding-left:20px!important;padding-right:20px!important}.donut,.legend{width:100%!important}.donut{text-align:center!important}.donut img{width:162px!important;height:auto!important}.donut{padding-bottom:5px}}
    @media(max-width:500px){.total{font-size:44px!important}.other{font-size:21px!important}}
    @media(max-width:360px){.other{font-size:18px!important}.total{font-size:38px!important}}
  </style>
</head><body style="margin:0;padding:0;background:#fff">
  <div style="display:none;max-height:0;overflow:hidden">${escape(preview)}</div>
  <table ${table} bgcolor="#ffffff"><tr><td align="center">
    <!--[if mso]><table role="presentation" width="570" align="center"><tr><td><![endif]-->
    <table ${table} style="max-width:570px;table-layout:fixed;color:#152238;font-family:'DM Sans',Arial,sans-serif;font-size:16px;line-height:143%;font-variant-numeric:tabular-nums;text-align:left">
      ${digest.html}
      <tr><td class="pad" style="padding:23px 32px 24px">
        <div style="border-top:1px solid #dce2eb;padding-top:14px;font-size:13px;line-height:20px;color:#57667b;overflow-wrap:anywhere">
          ${escape(reason)}<br>
          <a style="${action}" href="${escape(digest.settings)}">Email preferences</a> &nbsp;·&nbsp;
          <a style="${action}" href="${escape(link)}" aria-label="${label}">Unsubscribe</a>
          <p style="margin:0 0 9px">Unsubscribe stops all optional Budget emails across households.</p>
          <p style="margin:0">${escape(address)}</p>
        </div>
      </td></tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table>
</body></html>`;
}

// Wrap the reusable report *after* resolving the recipient. Never cache a
// personalized footer with the household's report.
export function formatBudgetMail(
  options: MailContent & { origin: string; address: string; token: string },
) {
  const { origin, address, token, kind } = options;
  const message = content(options);
  const link = origin + "/api/unsubscribe?token=" + token;
  const label = "Unsubscribe from all optional Budget email";
  const required = kind === "verify" || kind === "security";
  const scope = required
    ? "Sign-in verification and security alerts will still arrive."
    : "This stops reminders, weekly digests and invitations across all households.";
  const text = [
    message.text,
    message.reason,
    label + "\n" + link + "\n" + scope,
    address,
  ].join("\n\n");
  const digest = kind === "digest" ? options.digest : undefined;
  const html = digest
    ? digestDocument(
        digest,
        message.preview,
        message.reason,
        link,
        label,
        address,
      )
    : `<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    @media(max-width:500px){.pad{padding-left:14px!important;padding-right:14px!important}}
  </style>
</head><body style="margin:0;padding:0;background:#f8fafd">
  <div style="display:none;max-height:0;overflow:hidden">${escape(message.preview)}</div>
  <table ${table} bgcolor="#f8fafd"><tr><td align="center" style="padding:22px 8px">
  <table ${table} bgcolor="#ffffff" style="max-width:600px;table-layout:fixed;border:1px solid #dce2eb;border-radius:8px;color:#152238;font:14px/20px 'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-variant-numeric:tabular-nums">
    <tr><td class="pad" style="padding:18px 32px">
      ${budgetMailBrand}
    </td></tr>
    ${message.html}
    <tr><td class="pad" style="border-top:1px solid #dce2eb;padding:20px 32px 24px;${muted};overflow-wrap:anywhere">
      <p style="margin:0">${escape(message.reason)}</p>
      <a href="${escape(link)}" style="display:inline-block;padding:12px 0;color:#2056d9;text-decoration:underline;font-weight:600">${label}</a>
      <p style="margin:0 0 16px">${scope}</p>
      <p style="margin:0;font-size:13px;line-height:19px">${escape(address)}</p>
    </td></tr>
  </table></td></tr></table>
</body></html>`;
  // Required notices do not advertise themselves as a subscription in inboxes.
  return {
    text,
    html,
    attachments: digest ? digest.attachments : [wordmark],
    ...(required
      ? {}
      : {
          headers: {
            "List-Unsubscribe": "<" + link + ">",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        }),
  };
}
