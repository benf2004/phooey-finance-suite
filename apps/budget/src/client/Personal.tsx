import { Select } from "../../../../packages/shared/Select";
import { canTransact } from "../../../../packages/shared/account-kinds";
import { useState } from "react";
import { Sun, Moon, Trash2, Palette, Globe, ReceiptText } from "lucide-react";
import { useBudget } from "./workspace";
import { AccountPicker } from "./Pickers";
import { configureFormat } from "./format";
import { Dialog } from "./shared";
import { request } from "../api";
import { clearFinances } from "../reset";

export function applyPreferences(key: string) {
  const get = (name: string) =>
    localStorage.getItem("budget-" + name + ":" + key) ?? "";
  const root = document.documentElement;
  root.dataset.theme = get("theme");
  root.dataset.density = get("density");
  configureFormat(get("language"), get("currency"));
}
export function Personal() {
  const { household, session, data, darkMode, changeDarkMode } = useBudget(),
    key = household.id + ":" + session.userId;
  const [, redraw] = useState(0);
  const defaultKey = "budget-default:" + key;
  const accountId = localStorage.getItem(defaultKey);
  function update(id: string, value: string) {
    localStorage.setItem(id, value);
    applyPreferences(key);
    redraw((i) => i + 1);
  }
  function select(name: string, title: string, options: string[][]) {
    const id = "budget-" + name + ":" + key;
    return (
      <label className="pref-line" key={name}>
        {title}
        <Select
          value={localStorage.getItem(id) ?? options[0][0]}
          onChange={(choice) => update(id, choice)}
          options={options.map(([value, label]) => ({ value, label }))}
        />
      </label>
    );
  }
  return (
    <section className="preferences device-settings">
      <h2>
        <Palette aria-hidden />
        Appearance
      </h2>
      <label className="pref-line">
        Theme
        <Select
          value={darkMode ? "dark" : ""}
          onChange={(choice) => changeDarkMode(choice === "dark")}
          options={[
            { value: "", label: "Light", icon: Sun },
            { value: "dark", label: "Dark", icon: Moon },
          ]}
        />
      </label>
      {select("density", "Navigation and row spacing", [
        ["", "Standard"],
        ["compact", "Compact"],
      ])}
      <h2>
        <Globe aria-hidden />
        Regional formats
      </h2>
      {select("language", "Date and number format", [
        ["", "English (US)"],
        ["en-GB", "English (UK)"],
        ["de-DE", "Deutsch"],
        ["fr-FR", "Français"],
        ["es-ES", "Español"],
        ["ja-JP", "日本語"],
      ])}
      {select("currency", "Currency display", [
        ["", "Symbol"],
        ["code", "Currency code"],
      ])}
      <h2>
        <ReceiptText aria-hidden />
        Transaction defaults
      </h2>
      <label className="pref-line">
        Default account
        <AccountPicker
          label="Default account"
          empty="First available"
          value={
            data.accounts.find(
              (a) => canTransact(a) && !a.archived && a.id === accountId,
            )?.id ?? ""
          }
          onChange={(id) => update(defaultKey, id)}
        />
      </label>
      {select("payment", "Payment method", [
        ["", "Ask each time"],
        ["Cash", "Cash"],
        ["Card", "Card"],
        ["Direct debit", "Direct debit"],
      ])}
      {select("fields", "Extra transaction fields", [
        ["hidden", "Hide"],
        ["", "Show"],
      ])}
      {select("archive", "Archived accounts", [
        ["", "Show"],
        ["hide", "Hide"],
      ])}
    </section>
  );
}
export function ClearData() {
  const { data, household, owner, refresh, replaceDemo, notice } = useBudget();
  const [dialog, set] = useState(false),
    [name, setName] = useState("");
  if (!owner) return null;
  return (
    <section>
      <div className="pref-line">
        <div>
          <h2>Clear financial data</h2>
          <p>
            Delete financial records, plans, bank links, imports and history for everyone.
            Keep your household, members, preferences, categories, payees and
            reusable rules.
          </p>
        </div>
        <button
          className="secondary danger-action"
          onClick={() => {
            setName("");
            set(true);
          }}
        >
          <Trash2 aria-hidden="true" />
          Clear financial data
        </button>
      </div>
      {dialog && (
        <Dialog
          danger
          title="Start over?"
          close={() => set(false)}
          action="Clear financial data"
          onSave={async () => {
            if (name !== data.settings.name)
              throw Error("Enter the household name exactly.");
            if (replaceDemo) {
              const copy = structuredClone(data);
              clearFinances(copy);
              replaceDemo(copy);
            } else {
              const r = await request<{ cleanupPending: boolean }>(
                household.id,
                "/clear",
                { revision: data.revision, name },
              );
              await refresh();
              if (r.cleanupPending) {
                notice(
                  "Financial data cleared. Private file removal is pending and will retry automatically.",
                );
                return;
              }
            }
            notice(
              replaceDemo
                ? "Financial data cleared."
                : "Financial data cleared. Bank sync is disconnected.",
            );
          }}
        >
          <p>
            {data.accounts.length} accounts · {data.transactions.length}{" "}
            transactions · {data.bills.length} schedules ·{" "}
            {data.assets?.length ?? 0} assets
          </p>
          <p>
            This also removes budget targets, goals, saved views, templates,
            {!replaceDemo && "bank links, "} imports, backups and undo history.
            Download a backup first.
          </p>
          <label>
            Type “{data.settings.name}” to confirm
            <input
              required
              data-focus
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </Dialog>
      )}
    </section>
  );
}
