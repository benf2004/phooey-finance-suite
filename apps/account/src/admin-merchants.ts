import {
  enabled,
  initialize,
  review,
  serve,
  type Merchant,
} from "../../../packages/merchant-icons/catalog";
import { assert } from "../../finance/src/server/util";
import { page, escape } from "./html";
import { redirect, type HostedEnv } from "./control";

type Row = Merchant & {
  asset: string | null;
  source: string | null;
  problem: string | null;
};
const status = {
  auto: "Auto-matched",
  review: "Needs review",
  search: "Searching",
  verified: "Verified",
  rejected: "Rejected",
};
function entry(row: Row, action: string) {
  const name = escape(row.name),
    domain = escape(row.domain || row.suggestions.split(", ")[0] || "");
  const image = row.asset
    ? `<img src="/admin?merchants&amp;icon=${encodeURIComponent(row.asset)}" width="38" height="38" loading="lazy" alt="">`
    : `<span>${escape(row.name.slice(0, 1).toUpperCase())}</span>`;
  const published = row.state === "auto" || row.state === "verified";
  return `<li><div class="merchant-summary"><div class="merchant-mark">${image}</div><div><strong>${name}</strong><small>${status[row.state]} · ${escape(row.source || "No icon")}</small>
 ${row.problem || row.reason ? `<small>${escape(row.problem || row.reason)}</small>` : ""}
 ${row.suggestions ? `<small>Suggestions · ${escape(row.suggestions)}</small>` : ""}</div></div>
 <form method="post" action="${action}" aria-label="Review ${name}">
 <input type="hidden" name="id" value="${escape(row.id)}"><input type="hidden" name="revision" value="${row.revision}">
 <input aria-label="Website for ${name}" type="text" autocapitalize="none" placeholder="example.com" maxlength="253" name="domain" value="${domain}" required>
 <button name="action" value="approve">${published ? "Save" : "Approve"}</button>
 ${published ? '<button class="secondary" name="action" value="refresh">Refresh icon</button>' : ""}
 ${row.state !== "rejected" ? '<button class="secondary reject" name="action" value="reject" formnovalidate>Reject</button>' : ""}
 </form></li>`;
}
export async function merchantAdmin(env: HostedEnv, req: Request) {
  const params = new URL(req.url).searchParams;
  assert(enabled(env), 503, "Merchant storage is not configured.");
  if (req.method === "GET" && params.has("icon"))
    return serve(env, params.get("icon")!);
  const db = env.MERCHANT_DB!;
  await initialize(db);
  const query = (params.get("q") || "").trim().slice(0, 100);
  const waiting = params.has("review");
  const current = Math.max(
    1,
    Math.min(100000, parseInt(params.get("page") || "", 10) || 1),
  );
  const target =
    "/admin?merchants" +
    (waiting ? "&review" : "") +
    "&q=" +
    encodeURIComponent(query) +
    "&page=" +
    current;
  if (req.method === "POST") {
    const fields = await req.formData();
    const ok = await review(
      db,
      String(fields.get("id")),
      Number(fields.get("revision")),
      String(fields.get("action")),
      String(fields.get("domain") || "")
        .trim()
        .toLowerCase(),
    );
    assert(
      ok,
      409,
      "Check the website domain and reload the merchant before trying again.",
    );
    return redirect(target + "&saved=1");
  }
  assert(req.method === "GET", 405, "Use GET.");
  const stats = await db
    .prepare(
      "SELECT count(*) total,count(*) FILTER(WHERE state='review') pending,count(*) FILTER(WHERE state='search') searching FROM merchants",
    )
    .first<{ total: number; pending: number; searching: number }>();
  const pause = await db
    .prepare("SELECT v FROM merchant_meta WHERE k='resume' AND v>unixepoch()")
    .first<number>("v");
  const { results } = await db
    .prepare(
      `SELECT m.*,i.source,i.asset,i.reason problem FROM merchants m LEFT JOIN merchant_images i ON m.domain=i.domain
 WHERE (?=0 OR m.state='review') AND (instr(lower(m.name),lower(?))>0 OR instr(m.domain,lower(?))>0)
 ORDER BY m.name COLLATE NOCASE,m.id LIMIT 26 OFFSET ?`,
    )
    .bind(Number(waiting), query, query, (current - 1) * 25)
    .all<Row>();
  const link = (n: number) =>
    `/admin?merchants${waiting ? "&amp;review" : ""}&amp;q=${encodeURIComponent(query)}&amp;page=${n}`;
  return page(
    "Merchants",
    `<div class="admin-directory merchant-directory">
 <div class="admin-toolbar"><p>Manage the icons shown in Budget and Finance.</p><a href="/admin">Hosted accounts</a></div>
 <div class="merchant-tools"><div class="actions"><a href="/admin?merchants" ${!waiting ? 'aria-current="page"' : ""}>All merchants (${stats?.total})</a>
 <a href="/admin?merchants&amp;review" ${waiting ? 'aria-current="page"' : ""}>Needs review (${stats?.pending})</a><small>Searching (${stats?.searching})</small></div>
 <form action="/admin" method="get"><input type="hidden" name="merchants">${waiting ? '<input type="hidden" name="review">' : ""}<input type="search" name="q" aria-label="Search merchants or domains" placeholder="Name or domain" maxlength="100" value="${escape(query)}"><button>Search</button></form></div>
 ${params.has("saved") ? '<p role="status" class="form-success">Merchant updated. Icon changes run in the background.</p>' : ""}
 ${pause ? `<p role="status">Logo.dev requests are paused until ${new Date(pause * 1000).toUTCString()}. Website icons are still being checked.</p>` : ""}
 <p>Enter the official domain to approve a match. Reject hides this match in both apps and stops automatic suggestions for the name.</p>
 <ul>${results
   .slice(0, 25)
   .map((row) => entry(row, escape(target)))
   .join("")}</ul>
 ${results.length ? "" : "<p>No matching merchants.</p>"}
 <nav aria-label="Merchant pages">${current > 1 ? `<a href="${link(current - 1)}">Previous</a>` : ""}<span>Page ${current}</span>${results.length > 25 ? `<a href="${link(current + 1)}">Next</a>` : ""}</nav></div>`,
  );
}
