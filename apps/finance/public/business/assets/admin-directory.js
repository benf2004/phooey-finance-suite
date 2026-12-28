// Each batch is also a complete, navigable server page. Keep native links and
// POST forms usable without script, including after an expired admin session.
const list = document.querySelector("[data-directory]");
const pager = document.querySelector(".list-pages");
const next = pager.querySelector('[rel="next"]');
const statusLine = pager.querySelector("[aria-live]");
const keys = new Set(Array.from(list.children, (row) => row.dataset.key));
let loading = false;
const observer =
  "IntersectionObserver" in window &&
  new IntersectionObserver(
    (entries) => {
      if (
        entries.some((entry) => entry.isIntersecting) &&
        !pager.contains(document.activeElement)
      )
        load(false);
    },
    { rootMargin: "0px 0px 360px" },
  );

async function load(manual) {
  if (loading || !next.isConnected) return;
  loading = true;
  if (observer) observer.disconnect();
  list.setAttribute("aria-busy", "true");
  statusLine.textContent = "Loading more…";
  try {
    const response = await fetch(next.href, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error();
    const doc = new DOMParser().parseFromString(
      await response.text(),
      "text/html",
    );
    const batch = doc.querySelector("[data-directory]");
    const pages = doc.querySelector(".list-pages");
    if (!batch || batch.dataset.directory !== list.dataset.directory || !pages)
      throw Error();
    const following = pages.querySelector('[rel="next"]');
    const rows = Array.from(batch.children).filter(
      (row) => !keys.has(row.dataset.key),
    );
    rows.forEach((row) => keys.add(row.dataset.key));
    list.append(...rows);
    statusLine.textContent =
      keys.size + " shown" + (following ? "" : " · End of list");
    if (manual || document.activeElement === next) {
      const first = rows[0]?.querySelector(
        "a, input:not([type=hidden]), button",
      );
      (first || pager.querySelector('a[href="#top"]')).focus();
    }
    if (!following) next.remove();
    else {
      next.href = following.getAttribute("href");
      if (observer) observer.observe(next);
    }
  } catch {
    statusLine.textContent = "Couldn’t load more. Open the next page to retry.";
    next.textContent = "Next page";
    next.removeEventListener("click", onClick);
  } finally {
    list.removeAttribute("aria-busy");
    loading = false;
  }
}
function onClick(event) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  load(true);
}
if (next) {
  next.addEventListener("click", onClick);
  if (observer) observer.observe(next);
}
