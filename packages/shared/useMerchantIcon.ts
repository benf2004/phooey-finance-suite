import { useEffect, useState } from "react";

// Batch visible names per authenticated API. Never put a payee in the URL.
// This endpoint reads the directory only. Discovery runs after ledger writes.
type Listener = (value: string | undefined) => void;
const pending = new Map<string, Map<string, Set<Listener>>>();
function flush(path: string) {
  const group = pending.get(path);
  pending.delete(path);
  if (!group) return;
  const names = [...group.keys()].filter((n) => group.get(n)?.size);
  for (let i = 0; i < names.length; i += 64) {
    const batch = names.slice(i, i + 64);
    void fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names: batch }),
      credentials: "same-origin",
    })
      .then(async (r) =>
        r.ok ? ((await r.json()) as { icons: (string | null)[] }).icons : [],
      )
      .then((ids) =>
        batch.forEach((n, j) => {
          const id = ids[j];
          for (const notify of group.get(n)!)
            notify(
              id && /^[0-9a-f-]{36}$/.test(id) ? path + "/" + id : undefined,
            );
        }),
      )
      .catch(() => {
        /* Initials stay visible when offline. */
      });
  }
}
export function useMerchantIcon(
  base: string | undefined,
  name: string,
  revision: unknown,
) {
  const [result, set] = useState<{
    base: string;
    name: string;
    url?: string;
  }>();
  useEffect(() => {
    if (!base || !name || name.length > 200) return;
    const path = base + "/merchant-icons";
    function subscribe() {
      let group = pending.get(path);
      if (!group) {
        group = new Map();
        pending.set(path, group);
        setTimeout(() => flush(path), 15);
      }
      const listeners = group.get(name) || new Set<Listener>();
      group.set(name, listeners);
      const receive: Listener = (url) => set({ base: base!, name, url });
      listeners.add(receive);
      return () => listeners.delete(receive);
    }
    let remove = subscribe();
    function update() {
      remove();
      remove = subscribe();
    }
    window.addEventListener("focus", update);
    window.addEventListener("merchant-icons-changed", update);
    return () => {
      remove();
      window.removeEventListener("focus", update);
      window.removeEventListener("merchant-icons-changed", update);
    };
  }, [base, name, revision]);
  return result && result.name === name && result.base === base
    ? result.url
    : undefined;
}
