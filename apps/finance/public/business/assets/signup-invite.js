// A second browser can finish verification. Leave any address being edited
// alone, and let the server decide where the original session may continue.
(() => {
  const form = document.querySelector("form.signup-profile");
  const editing = () => document.querySelector("details[open]");
  async function check() {
    if (document.hidden) {
      document.addEventListener("visibilitychange", check, { once: true });
      return;
    }
    if (!editing()) {
      try {
        const response = await fetch(location.pathname + "?status=1", {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        if (response.status === 401) return;
        if (
          response.ok &&
          (await response.json()).ready &&
          !document.hidden &&
          !editing()
        ) {
          location.replace(location.pathname);
          return;
        }
      } catch {
        // The visible refresh link also works without a live connection.
      }
    }
    setTimeout(check, 5000);
  }
  if (form) setTimeout(check, 5000);
})();
