import artwork from "../../../../packages/shared/phooey-wordmark.json";
import { check } from "./helpers";

function page(state: "confirm" | "done" | "invalid" | "retry") {
  const [title, message] = {
    confirm: [
      "Unsubscribe from Budget email?",
      "This stops reminders, weekly digests and invitations for this email address across all households.",
    ],
    done: [
      "You’re unsubscribed",
      "Reminders, weekly digests and invitations are off for this email address across all households. In Budget, you can turn specific reminders or digests back on for each household.",
    ],
    invalid: [
      "This link is invalid",
      "Open the unsubscribe link in the original Budget email and try again.",
    ],
    retry: [
      "We couldn’t save your choice",
      "Please try again. You can also reopen this link later.",
    ],
  }[state];
  const confirm = state === "confirm" || state === "retry";
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · Phooey Budget</title>
    <style>
      body{margin:0;background:#f8fafd;color:#152238;font:16px/1.5 system-ui,sans-serif}
      main{max-width:28rem;margin:10vh auto;padding:24px}
      .brand{display:flex;align-items:center;gap:4px;font-size:22px;font-weight:500;letter-spacing:-.04em}
      .brand svg{display:block;width:97px;height:auto}
      h1{font-size:clamp(26px,6vw,32px);letter-spacing:-.03em;line-height:1.18;margin:36px 0 14px;text-wrap:balance}
      p{margin:12px 0}p+p{color:#57667b}
      button{margin-top:16px;min-height:48px;font:inherit;font-weight:600;color:white;background:#2056d9;border:0;border-radius:4px;padding:12px 18px;cursor:pointer}
      button:hover{filter:brightness(.85)}button:focus-visible{outline:3px solid #2056d9;outline-offset:4px}
    </style></head>
    <body><main>
    <div class="brand">${artwork.svg} budget</div>
    <h1>${title}</h1><p>${message}</p>
    ${state === "invalid" ? "" : "<p>Sign-in verification and security alerts will still arrive.</p>"}
    ${confirm ? `<form method="post"><button name="List-Unsubscribe" value="One-Click">Unsubscribe</button></form>` : ""}
    </main></body></html>`,
    {
      status: state === "invalid" ? 400 : state === "retry" ? 503 : 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );
}

// RFC 8058 callers do not send a session or an Origin. This narrowly scoped
// capability can only turn mail off. Link previews and scanners may GET it.
export async function unsubscribe(req: Request, db: D1Database) {
  const url = new URL(req.url);
  const tokens = url.searchParams.getAll("token");
  if (tokens.length !== 1 || !/^[0-9a-f]{64}$/.test(tokens[0]))
    return page("invalid");
  const [token] = tokens;
  const post = req.method === "POST";
  check(post || req.method === "GET", 405, "Unsupported request.");
  if (post) {
    const type = req.headers
      .get("Content-Type")
      ?.split(";")[0]
      .trim()
      .toLowerCase();
    check(
      type === "application/x-www-form-urlencoded" ||
        type === "multipart/form-data",
      400,
      "Expected form data.",
    );
    const reader = req.body?.getReader();
    check(reader, 400, "Missing unsubscribe action.");
    const bytes = new Uint8Array(4096);
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      check(size + value.byteLength <= bytes.length, 413, "Request too large.");
      bytes.set(value, size);
      size += value.byteLength;
    }
    const form = await new Response(bytes.slice(0, size), {
      headers: { "Content-Type": req.headers.get("Content-Type")! },
    })
      .formData()
      .catch(() => null);
    check(
      form?.get("List-Unsubscribe") === "One-Click",
      400,
      "Missing unsubscribe action.",
    );
  }
  try {
    if (!post) {
      const found = await db
        .prepare("SELECT 1 FROM budget_email_recipients WHERE token=?")
        .bind(token)
        .first();
      return page(found ? "confirm" : "invalid");
    }
    // Invalidate every previous household consent with one CONTROL write.
    const result = await db
      .prepare(
        "UPDATE budget_email_recipients SET generation=?,unsubscribed_at=unixepoch() WHERE token=?",
      )
      .bind(crypto.randomUUID(), token)
      .run();
    return page(result.meta.changes ? "done" : "invalid");
  } catch {
    return page("retry");
  }
}
