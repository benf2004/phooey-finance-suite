import { merchantCSV } from "./admin-merchant-csv";
import { merchantDomain } from "./merchant-domain";
import {
  enabled,
  initialize,
  review,
  serve,
  type Merchant,
} from "../../../packages/merchant-icons/catalog";
import {
  OverrideError,
  setOverride,
} from "../../../packages/merchant-icons/override";
import { AppError, assert } from "../../finance/src/server/util";
import { page, escape } from "./html";
import { redirect, type HostedEnv } from "./control";

type Row = Merchant & {
  asset: string | null;
  source: string | null;
  problem: string | null;
  nextCheck: number | null;
  checking: number;
};
const status = {
  auto: "Auto-matched",
  review: "Needs review",
  search: "Searching",
  verified: "Verified",
  rejected: "Rejected",
};
function iconStatus(row: Row) {
  if (row.source === "Manual") return "Manual icon";
  const source = row.source || (row.asset ? "Icon available" : "No icon");
  if (row.checking)
    return [source, "Checking website"].filter(Boolean).join(" · ");
  if (row.nextCheck !== null && row.nextCheck <= Date.now() / 1000)
    return [row.source, "Refresh queued"].filter(Boolean).join(" · ");
  return source;
}

function iconEditor(row: Row, action: string, panel: string, image: string) {
  const manual = row.source === "Manual";
  const domain = escape(row.domain!);
  const retry =
    !manual &&
    row.nextCheck &&
    row.nextCheck > Date.now() / 1000 &&
    !row.checking
      ? "Next check " + new Date(row.nextCheck * 1000).toUTCString()
      : "";
  const diagnostics = [iconStatus(row), row.problem || row.reason, retry]
    .filter(Boolean)
    .join(" · ");
  return `<div popover="auto" id="${panel}" class="merchant-icon-editor" role="dialog" aria-labelledby="${panel}-title">
    <div class="merchant-summary">
      <div class="merchant-mark" aria-hidden="true">${image}</div>
      <div><h2 id="${panel}-title">${escape(row.name)}</h2><small>${domain}</small></div>
      <button type="button" class="secondary" popovertarget="${panel}" popovertargetaction="hide">Close</button>
    </div>
    <p>${escape(diagnostics)}</p>
    <p>This icon applies to every merchant using <strong>${domain}</strong> in Budget and Finance. Private payee uploads still take priority.</p>
    <form method="post" enctype="multipart/form-data" action="${action}">
      <input type="hidden" name="id" value="${escape(row.id)}">
      <input type="hidden" name="revision" value="${row.revision}">
      <input type="hidden" name="domain" value="${domain}">
      <label>PNG, JPEG or WebP · Up to 1 MB
        <input type="file" name="file" accept="image/png,image/jpeg,image/webp" required>
      </label>
      <button name="action" value="upload-icon">${manual ? "Replace icon" : "Upload icon"}</button>
      ${
        manual
          ? `<details><summary>Remove upload</summary>
        <p>Remove this shared icon and resume automatic discovery for ${domain}?</p>
        <button name="action" value="remove-icon" class="secondary reject" formnovalidate>Remove and resume</button>
      </details>`
          : '<button name="action" value="refresh" class="secondary" formnovalidate>Refresh icon</button>'
      }
    </form>
  </div>`;
}

function entry(row: Row, action: string, waiting: boolean, index: number) {
  const name = escape(row.name);
  const suggestions = row.suggestions.split(", ").filter(Boolean);
  const domain = row.domain || suggestions[0] || "";
  const alternatives = suggestions.filter((site) => site !== domain);
  const image = row.asset
    ? `<img src="/admin?merchants&amp;icon=${encodeURIComponent(row.asset)}" width="28" height="28" loading="lazy" alt="">`
    : `<span>${escape(row.name.slice(0, 1).toUpperCase())}</span>`;
  const published =
    !!row.domain && (row.state === "auto" || row.state === "verified");
  const panel = "merchant-icon-" + index;
  const details = [
    !waiting && status[row.state],
    published && iconStatus(row),
    row.problem || row.reason,
    alternatives.join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
  return `<li><form method="post" action="${action}" aria-label="Review ${name}">
 <div class="merchant-summary"><div class="merchant-mark" aria-hidden="true">${image}</div><div><strong>${name}</strong>
 ${details ? `<small>${escape(details)}</small>` : ""}</div></div>
 <input type="hidden" name="id" value="${escape(row.id)}"><input type="hidden" name="revision" value="${row.revision}">
 <input aria-label="Website for ${name}" type="text" autocapitalize="none" placeholder="Domain or URL" maxlength="8192" name="domain" value="${escape(domain)}" spellcheck="false" required>
 <button name="action" value="approve">${published ? "Save" : "Approve"}</button>
 ${published ? `<button type="button" class="secondary" popovertarget="${panel}" aria-haspopup="dialog" aria-label="Edit icon for ${name}">Edit icon</button>` : ""}
 ${row.state !== "rejected" ? '<button class="secondary reject" name="action" value="reject" formnovalidate>Reject</button>' : ""}
 </form>${published ? iconEditor(row, action, panel, image) : ""}</li>`;
}

// Bound multipart uploads even if the browser sent no Content-Length.
async function reviewFields(req: Request) {
  const limit = 1024 * 1024 + 8192;
  let size = 0;
  const body = req.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        assert(size <= limit, 413, "Choose an icon up to 1 MB.");
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Response(body, { headers: req.headers }).formData();
  } catch {
    if (size > limit) throw new AppError(413, "Choose an icon up to 1 MB.");
    throw new AppError(400, "Check the merchant form and try again.");
  }
}

export async function merchantAdmin(env: HostedEnv, req: Request) {
  const params = new URL(req.url).searchParams;
  assert(enabled(env), 503, "Merchant storage is not configured.");
  if (req.method === "GET" && params.has("icon"))
    return serve(env, params.get("icon")!);
  const db = env.MERCHANT_DB!;
  await initialize(db);
  if (params.has("bulk")) return merchantCSV(db, req, params);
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
    const fields = await reviewFields(req);
    const id = String(fields.get("id") || "");
    const revision = Number(fields.get("revision"));
    const action = String(fields.get("action"));
    const domain = String(fields.get("domain") || "");
    if (action === "upload-icon" || action === "remove-icon") {
      let file: File | null = null;
      if (action === "upload-icon") {
        const upload = fields.get("file");
        assert(
          upload && typeof upload !== "string" && upload.size,
          400,
          "Choose a PNG, JPEG or WebP icon up to 1 MB.",
        );
        assert(upload.size <= 1024 * 1024, 413, "Choose an icon up to 1 MB.");
        file = upload;
      }
      assert(
        id && Number.isSafeInteger(revision) && revision > 0 && domain,
        400,
        "Reload the merchant and try again.",
      );
      try {
        const ok = await setOverride(env, id, revision, domain, file);
        assert(
          ok,
          409,
          "This merchant changed. Reload the directory before editing the icon.",
        );
      } catch (error) {
        if (error instanceof OverrideError)
          throw new AppError(400, error.message);
        throw error;
      }
      return redirect(target + (file ? "&saved=icon" : "&saved=removed"));
    }
    const ok = await review(db, id, revision, action, merchantDomain(domain));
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
      `SELECT m.*,i.source,i.asset,i.reason problem,i.due nextCheck,(i.lease!='' AND i.due>unixepoch()) checking
 FROM merchants m LEFT JOIN merchant_images i ON m.domain=i.domain AND m.state IN ('auto','verified')
 WHERE (?=0 OR m.state='review') AND (instr(lower(m.name),lower(?))>0 OR instr(m.domain,lower(?))>0)
 ORDER BY m.name COLLATE NOCASE,m.id LIMIT 26 OFFSET ?`,
    )
    .bind(Number(waiting), query, query, (current - 1) * 25)
    .all<Row>();
  const link = (n: number) =>
    `/admin?merchants${waiting ? "&amp;review" : ""}&amp;q=${encodeURIComponent(query)}&amp;page=${n}`;
  const notice =
    params.get("saved") === "icon"
      ? "Shared icon saved for Budget and Finance."
      : params.get("saved") === "removed"
        ? "Upload removed. Automatic icon discovery has resumed."
        : "Merchant updated. Icon changes run in the background.";
  return page(
    "Merchants",
    `<div class="merchant-back"><a href="/admin?merchants&amp;bulk">Bulk CSV</a> <a href="/admin">Hosted accounts</a></div>
 <script defer src="/business/assets/merchant-paste.js"></script>
 <div class="admin-directory merchant-directory">
 <div class="merchant-tools"><div class="actions"><a href="/admin?merchants" ${!waiting ? 'aria-current="page"' : ""}>All merchants (${stats?.total})</a>
 <a href="/admin?merchants&amp;review" ${waiting ? 'aria-current="page"' : ""}>Needs review (${stats?.pending})</a><small>Searching (${stats?.searching})</small></div>
 <form action="/admin" method="get"><input type="hidden" name="merchants">${waiting ? '<input type="hidden" name="review">' : ""}<input type="search" name="q" aria-label="Search merchants or domains" placeholder="Name or domain" maxlength="100" value="${escape(query)}"><button>Search</button></form></div>
 ${params.has("saved") ? `<p role="status" class="form-success">${notice}</p>` : ""}
 ${pause ? `<p role="status">Logo.dev requests are paused until ${new Date(pause * 1000).toUTCString()}. Website icons are still being checked.</p>` : ""}
 <p>Approve the official domain. Reject hides the match in Budget and Finance and stops future suggestions.</p>
 <ul>${results
   .slice(0, 25)
   .map((row, index) => entry(row, escape(target), waiting, index))
   .join("")}</ul>
 ${results.length ? "" : "<p>No matching merchants.</p>"}
 <nav aria-label="Merchant pages">${current > 1 ? `<a href="${link(current - 1)}">Previous</a>` : ""}<span>Page ${current}</span>${results.length > 25 ? `<a href="${link(current + 1)}">Next</a>` : ""}</nav></div>`,
  );
}
