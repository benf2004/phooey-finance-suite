import { escape, page } from "./html";
import { annualPrices, type Plan } from "./pricing";
import { trialProducts } from "./admin-trials";

export function appChoices(
  options: Plan[],
  current: string,
  kind: "subscription" | "trial" | "free" | "grant",
) {
  return `<fieldset class="app-choices"><legend>Apps</legend>
 ${options.map((p) => `<label><input type="radio" required name="plan" value="${p}"${current === p ? " checked" : ""}>${trialProducts[p]}${kind === "subscription" ? " · $" + annualPrices[p] + "/year" : ""}</label>`).join("")}
 ${kind === "trial" || kind === "free" ? `<label><input type="radio" name="plan" value="none">${kind === "trial" ? "End trial" : "Remove complimentary access"}</label>` : ""}
 </fieldset>`;
}

export function directoryPage(
  title: string,
  content: string,
  layout: "icons" | "admin" | "accounts",
  status = 200,
) {
  return page(
    title,
    `<script defer src="/business/assets/admin-directory.js"></script>${content}`,
    status,
    layout,
  );
}

export function pager(
  current: number,
  more: boolean,
  link: (page: number) => string,
  name: string,
) {
  return `<nav class="list-pages" aria-label="${name} pages">
 ${current > 1 ? `<a rel="prev" href="${escape(link(current - 1))}">Previous page</a>` : ""}
 <span aria-live="polite">Page ${current}${more ? "" : " · End of list"}</span>
 ${more ? `<a rel="next" href="${escape(link(current + 1))}">Load more</a>` : ""}
 <a href="#top">Back to top ↑</a></nav>`;
}

export function searchForm(
  query: string,
  mode: "accounts" | "merchants" | "review",
) {
  const merchant = mode !== "accounts";
  const label = merchant
    ? "Search merchants or domains"
    : "Search email or workspace";
  return `<form class="admin-search" action="/admin" role="search">
 ${merchant ? '<input type="hidden" name="merchants">' : ""}${mode === "review" ? '<input type="hidden" name="review">' : ""}
 <input type="search" name="q" aria-label="${label}" placeholder="${merchant ? "Name or domain" : "Email or slot"}" maxlength="${merchant ? 100 : 254}" value="${escape(query)}">
 <button class="button-secondary">Search</button>
 ${query ? `<a href="/admin${merchant ? "?merchants" : ""}${mode === "review" ? "&amp;review" : ""}">Clear</a>` : ""}</form>`;
}

// Only propagate a bounded directory search and page, never a return URL.
export function accountList(params: URLSearchParams, extra = "") {
  const query = params.get("q")?.trim().slice(0, 254);
  const n = Number(params.get("page"));
  const fields = [
    extra,
    query ? "q=" + encodeURIComponent(query) : "",
    Number.isInteger(n) && n > 1 && n <= 1000000 ? "page=" + n : "",
  ].filter(Boolean);
  return "/admin" + (fields.length ? "?" + fields.join("&") : "");
}
