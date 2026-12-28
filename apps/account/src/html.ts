export const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export const form = (action: string, label: string) =>
  `<form method="post" action="${escape(action)}"><button>${escape(label)}</button></form>`;
export function page(
  title: string,
  content: string,
  status = 200,
  layout:
    | "account"
    | "security"
    | "settings"
    | "admin"
    | "icons"
    | "accounts"
    | "plan" = "account",
) {
  const directory =
    layout === "admin" || layout === "icons" || layout === "accounts";
  const tabs =
    layout === "admin" || layout === "icons"
      ? `<div class="admin-nav" role="navigation" aria-label="Administration">
    <a href="/admin"${layout === "admin" ? ' aria-current="page"' : ""}><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v1M16 5a3.5 3.5 0 0 1 0 6m3 4q3 1 3 5"/></svg>Accounts</a>
    <a href="/admin?merchants"${layout === "icons" ? ' aria-current="page"' : ""}><svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="1.7"/><path d="m4 18 5-4 3 2 5-6 4 5"/></svg>Merchant icons</a>
  </div>`
      : "";
  const extra = directory
    ? `${tabs}<a class="account-back" href="/cloud/open">Open dashboard ↗</a>`
    : layout === "settings"
      ? form("/cloud/logout", "Sign out everywhere")
      : layout === "security"
        ? '<a class="account-back" href="/cloud/account">Back to account <span aria-hidden="true">↗</span></a>'
        : "";
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · phooey! account</title><link rel="stylesheet" href="/business/brand.css"><link rel="stylesheet" href="/business/assets/account-theme.css"><link rel="stylesheet" href="/business/assets/account.css">${directory || layout === "plan" ? '<link rel="stylesheet" href="/business/assets/admin.css">' : ""}<body class="account-page${layout === "account" ? "" : " " + layout + "-page"}"><header${directory ? ' id="top"' : ""}><div class="finance-wordmark" role="group" aria-label="phooey! account"><a href="https://phooey.foo/" aria-label="Phooey home"><img src="/business/assets/phooey.svg" alt="phooey!"></a><a href="/cloud/account">account</a></div>${extra}</header><main class="account-main"><h1>${escape(title)}</h1>${content}</main><footer><a href="https://legal.phooey.foo/contact/">Contact</a><a href="https://legal.phooey.foo/privacy/">Privacy policy</a><a href="https://legal.phooey.foo/terms/">Terms of service</a></footer></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html;charset=utf-8",
        "Cache-Control": "no-store",
        // Native POST forms must retain a same-origin Origin header. A
        // no-referrer document policy can make that header opaque ("null").
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy":
          "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
