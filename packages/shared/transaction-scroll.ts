import { useCallback, useLayoutEffect, useRef } from "react";

// Both views scroll inside the table's container, including on small screens.
export function useTransactionScroll(resetKey: unknown, loadMore?: () => void) {
  const container = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (container.current) container.current.scrollTop = 0;
  }, [resetKey]);

  return useCallback(
    (node: HTMLDivElement | null) => {
      container.current = node;
      if (!node || !loadMore) return;
      let pending = false;
      const check = () => {
        if (pending || !node.clientHeight) return;
        if (node.scrollHeight - node.scrollTop - node.clientHeight <= 320) {
          pending = true;
          loadMore();
        }
      };
      // Also fill a tall viewport without waiting for a first scroll event.
      const resize = new ResizeObserver(check);
      resize.observe(node);
      node.addEventListener("scroll", check, { passive: true });
      return () => {
        pending = true;
        resize.disconnect();
        node.removeEventListener("scroll", check);
        container.current = null;
      };
    },
    [loadMore],
  );
}
