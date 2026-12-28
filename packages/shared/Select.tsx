import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import "./select.css";

export type SelectOption = {
  value: string | number;
  label: string;
  keywords?: string;
  icon?: React.ComponentType<{ size: number }>;
  disabled?: boolean;
};

type Props = {
  options: readonly (SelectOption | false | null | undefined)[];
  searchLabel?: string;
  multiple?: {
    values: readonly string[];
    label: string;
    icon?: SelectOption["icon"];
    onToggle: (value: string) => void;
  };
  value?: string | number;
  defaultValue?: string;
  onChange?: (value: string) => void;
  onReselect?: () => void;
  onBlur?: () => void;
  ref?: RefObject<HTMLButtonElement | null>;
  id?: string;
  name?: string;
  title?: string;
  className?: string;
  disabled?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  children?: ReactNode;
};

const normalize = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();

export function Select({
  options,
  searchLabel,
  multiple,
  value,
  defaultValue,
  onChange,
  onReselect,
  onBlur,
  ref,
  name,
  required,
  className = "",
  children,
  ...props
}: Props) {
  const local = useRef<HTMLButtonElement>(null);
  const trigger = ref ?? local;
  const popup = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [saved, setSaved] = useState(defaultValue);
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState("");
  const prefix = useRef({ text: "", time: 0 });
  const items = options.filter((o): o is SelectOption => !!o);
  const selected =
    items.find(
      (o) => String(o.value) === String(multiple?.values[0] ?? value ?? saved),
    ) ?? items.find((o) => !o.disabled);
  const current = String(selected?.value ?? "");
  const Icon = multiple ? multiple.icon : selected?.icon;
  const searchable = !!searchLabel || items.length >= 8;
  const needle = open && searchable ? normalize(query) : "";
  const matches = needle
    ? items.filter(
        (o) =>
          normalize(o.label).includes(needle) ||
          normalize(o.keywords ?? "").includes(needle),
      )
    : items;
  const enabled = matches.filter((o) => !o.disabled);
  const active =
    enabled.find((o) => String(o.value) === highlight) ?? enabled[0];
  const activeId =
    open && active ? listId + "-" + matches.indexOf(active) : undefined;

  function show(text = "") {
    setQuery(text);
    setHighlight(text ? "" : current);
    setOpen(true);
  }
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  function choose(item: SelectOption) {
    if (item.disabled) return;
    const next = String(item.value);
    if (multiple) {
      multiple.onToggle(next);
      setQuery("");
      setHighlight(next);
      return;
    }
    close();
    setInvalid(false);
    if (next === current) return onReselect?.();
    if (value === undefined) setSaved(next);
    onChange?.(next);
  }

  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!;
    const menu = popup.current!;
    if (button.matches(":disabled")) {
      setOpen(false);
      return;
    }
    // Keep the menu inside its modal, above scroll containers and sticky rows.
    if (menu.showPopover && !menu.matches(":popover-open")) menu.showPopover();
    const viewport = window.visualViewport;
    function place() {
      const rect = button.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? innerHeight);
      const width = viewport?.width ?? innerWidth;
      const left = viewport?.offsetLeft ?? 0;
      const below = bottom - rect.bottom - 14;
      const above = rect.top - top - 14;
      const flip = below < 344 && above > below;
      menu.style.minWidth =
        Math.min(width - 16, Math.max(rect.width, 188)) + "px";
      menu.style.maxWidth =
        Math.min(width - 16, Math.max(rect.width, 420)) + "px";
      menu.style.maxHeight =
        Math.min(344, Math.max(0, flip ? above : below)) + "px";
      menu.style.left =
        Math.max(
          left + 8,
          Math.min(rect.left, left + width - menu.offsetWidth - 8),
        ) + "px";
      menu.style.top =
        (flip ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6) + "px";
    }
    function outside(event: Event) {
      const target = event.target as Node;
      if (!button.contains(target) && !menu.contains(target)) setOpen(false);
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(button);
    observer.observe(menu);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    (search.current ?? button).focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open, trigger, props.disabled, searchable]);

  useLayoutEffect(() => {
    if (activeId)
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId, query]);

  function keyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const { key } = event;
    const typing = event.target === search.current;
    if (key === "Tab") {
      if (open) close();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (key === "Escape" && open) close();
    else if (key === "Enter" || (key === " " && !typing)) {
      if (!open) show();
      else if (active) choose(active);
    } else if (
      key === "ArrowDown" ||
      key === "ArrowUp" ||
      (!typing && (key === "Home" || key === "End"))
    ) {
      if (!open) show();
      const index = open
        ? enabled.indexOf(active)
        : selected
          ? enabled.indexOf(selected)
          : -1;
      const next =
        key === "Home"
          ? 0
          : key === "End"
            ? enabled.length - 1
            : Math.max(
                0,
                Math.min(
                  enabled.length - 1,
                  index + (key === "ArrowDown" ? 1 : -1),
                ),
              );
      if (enabled[next]) setHighlight(String(enabled[next].value));
    } else if (!typing && key.length === 1) {
      if (searchable) show(key);
      else {
        const { text, time } = prefix.current;
        const start =
          (event.timeStamp - time < 600 ? text : "") + normalize(key);
        prefix.current = { text: start, time: event.timeStamp };
        const found = items.find(
          (o) => !o.disabled && normalize(o.label).startsWith(start),
        );
        if (!open) show();
        if (found) setHighlight(String(found.value));
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function blur(event: React.FocusEvent) {
    if (
      !popup.current?.contains(event.relatedTarget) &&
      event.relatedTarget !== trigger.current
    )
      onBlur?.();
  }
  return (
    <>
      <button
        {...props}
        ref={trigger}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-required={required}
        aria-invalid={(invalid && !current) || undefined}
        aria-activedescendant={searchable ? undefined : activeId}
        value={current}
        className={children ? className : ("ph-select " + className).trim()}
        onClick={() => (open ? close() : show())}
        onKeyDown={keyDown}
        onBlur={blur}
      >
        {children ?? (
          <>
            {Icon && <Icon aria-hidden size={16} />}
            <span className="ph-select-value">
              {multiple?.label ?? selected?.label ?? "Choose…"}
            </span>
            <ChevronDown aria-hidden className="ph-select-arrow" size={16} />
          </>
        )}
      </button>
      {/* Preserve FormData and constraint validation for button-based fields. */}
      {(name || required) && (
        <input
          type={required ? "text" : "hidden"}
          name={name}
          value={current}
          disabled={props.disabled}
          required={required}
          tabIndex={-1}
          autoComplete="off"
          aria-hidden
          className="ph-select-form"
          onChange={() => {}}
          onInvalid={(event) => {
            event.preventDefault();
            setInvalid(true);
            trigger.current?.focus();
          }}
        />
      )}
      {open &&
        createPortal(
          <div
            popover="manual"
            ref={popup}
            className="ph-select-popup"
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => {
              if (e.target !== search.current) e.preventDefault();
            }}
          >
            {searchable && (
              <div className="ph-select-search">
                <Search size={16} aria-hidden />
                <input
                  ref={search}
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={listId}
                  aria-activedescendant={activeId}
                  aria-autocomplete="list"
                  aria-label={searchLabel || "Search options"}
                  placeholder={searchLabel ? searchLabel + "…" : "Search…"}
                  autoComplete="off"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlight("");
                  }}
                  onKeyDown={keyDown}
                  onBlur={blur}
                />
              </div>
            )}
            <div
              id={listId}
              role="listbox"
              aria-label="Available options"
              aria-multiselectable={multiple ? true : undefined}
            >
              {matches.map((item, index) => {
                const OptionIcon = item.icon;
                const checked = multiple
                  ? multiple.values.includes(String(item.value))
                  : item === selected;
                return (
                  <div
                    key={item.value}
                    role="option"
                    id={listId + "-" + index}
                    aria-selected={checked}
                    data-value={item.value}
                    data-active={item === active}
                    aria-disabled={item.disabled}
                    onPointerMove={(e) => {
                      if (!item.disabled && e.pointerType === "mouse")
                        setHighlight(String(item.value));
                    }}
                    onClick={() => choose(item)}
                  >
                    {OptionIcon && <OptionIcon size={16} aria-hidden />}
                    <span>{item.label}</span>
                    {multiple ? (
                      <span className="ph-select-check" aria-hidden>
                        {checked && <Check size={14} />}
                      </span>
                    ) : (
                      checked && <Check size={16} aria-hidden />
                    )}
                  </div>
                );
              })}
            </div>
            {!matches.length && <div role="status">No matching options</div>}
          </div>,
          trigger.current?.closest("dialog") ?? document.body,
        )}
    </>
  );
}
