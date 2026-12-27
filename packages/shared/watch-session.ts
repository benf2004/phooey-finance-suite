// Each hosted product owns its cookies. Recheck with that host when a tab
// returns after sign-out in another product, including a history restore.
export function watchSession(path: string, onExpired: () => void) {
  let pending: AbortController | undefined;
  const check = async () => {
    if (document.hidden || pending) return;
    pending = new AbortController();
    try {
      const res = await fetch(path, { cache: "no-store", signal: pending.signal });
      if (res.status === 401) onExpired();
    } catch {
      // An offline tab or a cancelled request doesn't imply sign-out.
    } finally {
      pending = undefined;
    }
  };
  const restore = (event: PageTransitionEvent) => {
    if (event.persisted) void check();
  };
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", restore);
  return () => {
    pending?.abort();
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("pageshow", restore);
  };
}
