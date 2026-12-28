import { useLayoutEffect } from "react";

// Page navigation, inline filters and row switches use the same draft guard.
const leaveEvent = "finance-before-leave";
export function canLeaveTransaction() {
  return window.dispatchEvent(new Event(leaveEvent, { cancelable: true }));
}

export function useTransactionGuard(changed: boolean, locked: boolean) {
  useLayoutEffect(() => {
    if (!changed && !locked) return;
    function leave(event: Event) {
      if (locked || !window.confirm("Discard unsaved transaction changes?"))
        event.preventDefault();
    }
    function unloading(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener(leaveEvent, leave);
    window.addEventListener("beforeunload", unloading);
    return () => {
      window.removeEventListener(leaveEvent, leave);
      window.removeEventListener("beforeunload", unloading);
    };
  }, [changed, locked]);
}
