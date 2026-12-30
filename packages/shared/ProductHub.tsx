import { InlineWordmark } from "./InlineWordmark";
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type AnchorHTMLAttributes,
} from "react";
import {
  ChartPie,
  ChevronRight,
  CircleHelp,
  CircleUserRound,
  LayoutGrid,
  ReceiptText,
  Wallet,
} from "lucide-react";
import "./product-hub.css";

export function ProductHub({
  product,
  logo,
  accountUrl,
  budgetUrl,
  financeUrl,
  invoicerUrl,
  linkProps = (href) => ({ href }),
  collapsed,
  initiallyOpen = false,
}: {
  product: "budget" | "finance" | "invoicer";
  logo: string;
  accountUrl?: string;
  budgetUrl?: string;
  financeUrl?: string;
  invoicerUrl?: string;
  linkProps?: (url: string) => AnchorHTMLAttributes<HTMLAnchorElement>;
  collapsed: boolean;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const hover = useRef<number>(undefined);
  const pinned = useRef(initiallyOpen);
  const focusOnOpen = useRef<"first" | "last" | null>(null);

  function show() {
    window.clearTimeout(hover.current);
    pinned.current = true;
    setOpen(true);
  }
  function close() {
    window.clearTimeout(hover.current);
    pinned.current = false;
    setOpen(false);
  }
  useLayoutEffect(() => () => window.clearTimeout(hover.current), []);
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!;
    const menu = popup.current!;
    // Use the top layer so the scrolling navigation can't clip the flyout.
    if (menu.showPopover && !menu.matches(":popover-open")) menu.showPopover();
    function place() {
      const rect = button.getBoundingClientRect();
      const right = document.documentElement.clientWidth - menu.offsetWidth - 8;
      const bottom = window.innerHeight - menu.offsetHeight - 8;
      const beside = rect.right <= right;
      const top = beside
        ? rect.top - 6
        : rect.bottom <= bottom
          ? rect.bottom
          : rect.top - menu.offsetHeight;
      menu.style.left =
        Math.max(8, Math.min(right, beside ? rect.right : rect.left)) + "px";
      menu.style.top = Math.max(8, Math.min(bottom, top)) + "px";
    }
    function outside(event: Event) {
      if (!button.parentElement?.contains(event.target as Node)) close();
    }
    function dismiss(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (menu.contains(document.activeElement)) button.focus();
      close();
    }
    place();
    if (focusOnOpen.current) {
      const links = menu.querySelectorAll("a");
      links[focusOnOpen.current === "first" ? 0 : links.length - 1]?.focus();
      focusOnOpen.current = null;
    }
    const observer = new ResizeObserver(place);
    observer.observe(button);
    observer.observe(menu);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("keydown", dismiss, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("keydown", dismiss, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  function navigate(event: ReactKeyboardEvent) {
    const { key } = event;
    if (open && key === "ArrowLeft") {
      event.preventDefault();
      close();
      trigger.current?.focus();
    } else if (
      key === "ArrowRight" ||
      key === "ArrowDown" ||
      key === "ArrowUp"
    ) {
      event.preventDefault();
      show();
      const links = Array.from(popup.current?.querySelectorAll("a") ?? []);
      if (!links.length) {
        focusOnOpen.current = key === "ArrowUp" ? "last" : "first";
        return;
      }
      const index = links.findIndex((link) => link === document.activeElement);
      const next =
        key === "ArrowUp"
          ? (index <= 0 ? links.length : index) - 1
          : (index + 1) % links.length;
      links[next].focus();
    }
  }

  return (
    <div
      className="product-hub"
      onKeyDown={navigate}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        window.clearTimeout(hover.current);
        if (!open) hover.current = window.setTimeout(() => setOpen(true), 140);
      }}
      onPointerLeave={() => {
        window.clearTimeout(hover.current);
        if (!pinned.current) hover.current = window.setTimeout(close, 200);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label="phooey! hub"
        title={collapsed && !open ? "phooey! hub" : undefined}
        aria-expanded={open}
        aria-controls={open ? "hub-links" : undefined}
        onClick={() => (pinned.current ? close() : show())}
      >
        <LayoutGrid aria-hidden />
        <span className="nav-label"><InlineWordmark src={logo} /> hub</span>
        <ChevronRight aria-hidden />
      </button>
      {open && (
        <div id="hub-links" ref={popup} popover="manual" onFocus={show}>
          {accountUrl && (
            <a {...linkProps(accountUrl)}>
              <CircleUserRound aria-hidden />
              Account settings
            </a>
          )}
          {budgetUrl && (
            <a {...linkProps(budgetUrl)}>
              <Wallet aria-hidden />
              Budget
            </a>
          )}
          {financeUrl && (
            <a {...linkProps(financeUrl)}>
              <ChartPie aria-hidden />
              Finance
            </a>
          )}
          {invoicerUrl && (
            <a {...linkProps(invoicerUrl)}>
              <ReceiptText aria-hidden />
              Invoicer
            </a>
          )}
          <a
            href={`https://docs.phooey.foo/${product}/`}
            target="_blank"
            rel="noopener noreferrer"
            aria-description="Opens in a new tab"
          >
            <CircleHelp aria-hidden />
            Help
          </a>
        </div>
      )}
    </div>
  );
}
