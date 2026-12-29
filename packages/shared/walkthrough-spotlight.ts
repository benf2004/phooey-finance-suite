import { useLayoutEffect, useRef, useState } from "react";

type Hint = {
  target?: HTMLElement;
  title?: string;
  detail?: string;
  action?: string;
  typing?: boolean;
};

// Only explicitly marked, non-submitting controls get a shortcut. Connecting a
// bank, saving a record and importing transactions always use the actual form.
export function runShortcut(target: HTMLElement, typing: boolean) {
  if (!target.isConnected || target.matches(":disabled, [aria-disabled=true]"))
    return;
  const fieldId = target.dataset.walkthroughFocus;
  if (fieldId) {
    const field = document.getElementById(fieldId);
    if (field instanceof HTMLInputElement) field.focus();
  } else if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement
  ) {
    if (typing) target.blur();
    else target.focus();
  } else if (
    target instanceof HTMLButtonElement &&
    !(target.form && target.type === "submit")
  ) {
    target.click();
  }
}

function findTarget(root: Document | HTMLDialogElement, name: string) {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      `[data-walkthrough="${CSS.escape(name)}"]`,
    ),
  ).find((el) => {
    const r = el.getBoundingClientRect();
    return (
      r.width &&
      r.height &&
      r.right > 0 &&
      r.left < innerWidth &&
      !el.closest("[hidden], [inert], [aria-hidden=true]") &&
      getComputedStyle(el).visibility === "visible"
    );
  });
}

const clamp = (n: number, low: number, high: number) =>
  Math.max(low, Math.min(n, high));

// Work in layout-viewport coordinates even when an on-screen keyboard has
// reduced the visible space. The pointer stays on the control when the card
// has to slide along an edge, e.g. over the last item in the bottom bar.
function position(layer: HTMLElement, el: HTMLElement | undefined) {
  const rect = el?.getBoundingClientRect();
  const viewport = window.visualViewport;
  const x = viewport?.offsetLeft ?? 0;
  const y = viewport?.offsetTop ?? 0;
  const right = x + (viewport?.width ?? document.documentElement.clientWidth);
  const bottom = y + (viewport?.height ?? innerHeight);
  const gap = 18,
    margin = 12;
  const card = layer.querySelector<HTMLElement>(".web-tour-card")!;
  const content = layer.querySelector<HTMLElement>(".web-tour-content")!;
  const ring = layer.querySelector<HTMLElement>(".web-tour-spotlight")!;
  card.style.maxWidth = right - x - 2 * margin + "px";
  const w = card.offsetWidth;
  const h = content.scrollHeight + 2;
  let maxH = bottom - y - 2 * margin;
  let left = right - w - margin;
  let top = Math.max(y + margin, bottom - h - 88);
  let side = "dock";
  let arrow = 0;

  if (
    rect &&
    rect.right > x &&
    rect.left < right &&
    rect.top < bottom &&
    rect.bottom > y
  ) {
    const l = Math.max(x + 4, rect.left - 7),
      r = Math.min(right - 4, rect.right + 7);
    const t = Math.max(y + 4, rect.top - 7),
      b = Math.min(bottom - 4, rect.bottom + 7);
    const cx = (l + r) / 2,
      cy = (t + b) / 2;
    const above = t - y - margin - gap,
      below = bottom - b - margin - gap;
    const fitsRight = r + gap + w <= right - margin;
    const fitsLeft = l - gap - w >= x + margin;
    const field = el?.matches(
      'input, textarea, [aria-haspopup="listbox"], [data-walkthrough-focus]',
    );
    if (
      (fitsRight || fitsLeft) &&
      (field || cx < x + 260 || Math.max(above, below) < h)
    ) {
      side = fitsRight ? "right" : "left";
      left = fitsRight ? r + gap : l - w - gap;
      top = clamp(cy - h / 2, y + margin, bottom - margin - h);
      arrow = clamp(cy - top, 24, Math.min(maxH, h) - 24);
    } else if (Math.max(above, below) >= Math.min(h, 64)) {
      // Leave the next field visible where possible.
      side =
        (field && above >= h) || (below < h && above > below)
          ? "above"
          : "below";
      maxH = side === "below" ? below : above;
      top = side === "below" ? b + gap : t - gap - Math.min(maxH, h);
      left = clamp(cx - w / 2, x + margin, right - margin - w);
      arrow = clamp(cx - left, 24, w - 24);
    }
    Object.assign(ring.style, {
      left: l + "px",
      top: t + "px",
      width: r - l + "px",
      height: b - t + "px",
    });
  }
  layer.dataset.side = side;
  card.style.setProperty("--arrow-offset", arrow + "px");
  Object.assign(card.style, { left: left + "px", top: top + "px" });
  content.style.maxHeight = maxH - 2 + "px";
}

export function useSpotlight(
  name: string,
  step: string,
  description: string,
  minimized: boolean,
) {
  const ref = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState<Hint>({});
  useLayoutEffect(() => {
    const layer = ref.current!;
    let target: HTMLElement | undefined;
    let frame = 0;
    let describedBy = "";
    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    const size = new ResizeObserver(schedule);
    size.observe(layer.querySelector(".web-tour-card")!);
    size.observe(document.documentElement);

    function detach() {
      if (!target) return;
      size.unobserve(target);
      target.removeAttribute("data-walkthrough-active");
      const ids = target.getAttribute("aria-describedby")?.split(" ");
      if (ids?.includes(describedBy)) {
        const remaining = ids.filter((id) => id !== describedBy);
        if (remaining.length)
          target.setAttribute("aria-describedby", remaining.join(" "));
        else target.removeAttribute("aria-describedby");
      }
    }

    function update() {
      frame = 0;
      const dialog = Array.from(
        document.querySelectorAll<HTMLDialogElement>("dialog[open]"),
      ).at(-1);
      const suspended =
        !!dialog || !!document.querySelector(".ph-select-popup");
      layer.hidden = suspended;
      const root = dialog ?? document;
      const el =
        name && (!suspended || dialog) && (!minimized || dialog)
          ? (findTarget(root, name) ??
            (dialog
              ? findTarget(root, step)
              : name.startsWith("nav-")
                ? findTarget(root, "nav-more")
                : undefined))
          : undefined;
      const editing = document.activeElement?.matches(
        'input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable=true]',
      );
      if (el !== target) {
        detach();
        target = el;
        if (el) {
          size.observe(el);
          el.dataset.walkthroughActive = "";
          describedBy = dialog
            ? (dialog.querySelector(".web-tour-copy")?.id ?? "")
            : description;
          if (describedBy)
            el.setAttribute(
              "aria-describedby",
              [el.getAttribute("aria-describedby"), describedBy]
                .filter(Boolean)
                .join(" "),
            );
          const rect = el.getBoundingClientRect();
          // A sticky header or bottom bar may cover a field even if its
          // bounds are within the viewport. Only scroll on target changes.
          const hit = document
            .elementsFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            )
            .find((element) => !layer.contains(element));
          if (
            !dialog &&
            !editing &&
            (!hit ||
              !el.contains(hit) ||
              rect.top < 0 ||
              rect.bottom > innerHeight - 8)
          ) {
            el.scrollIntoView({
              block: "center",
              inline: "nearest",
              behavior: "instant",
            });
          }
        }
      }
      if (suspended) return;
      const data = el?.dataset;
      const action = !el?.matches(":disabled, [aria-disabled=true]")
        ? data?.walkthroughAction
        : undefined;
      const detail = data?.walkthroughDetail;
      const title = data?.walkthroughTitle;
      const typing = !!editing && el === document.activeElement;
      setHint((prev) =>
        prev.target === el &&
        prev.title === title &&
        prev.detail === detail &&
        prev.action === action &&
        prev.typing === typing
          ? prev
          : { target: el, title, detail, action, typing },
      );
      layer.toggleAttribute("data-editing", !!editing);
      position(layer, el);
    }

    // Navigation, lazy screens and form state can all replace a marker without
    // changing the saved step. Never inspect field values or persist form data.
    const changes = new MutationObserver(schedule);
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: [
        "data-walkthrough",
        "data-walkthrough-action",
        "data-walkthrough-title",
        "data-walkthrough-detail",
        "open",
        "class",
        "disabled",
        "aria-expanded",
        "aria-hidden",
      ],
    });
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    update();
    return () => {
      changes.disconnect();
      size.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      detach();
    };
  }, [name, step, description, minimized]);
  return { ref, hint };
}
