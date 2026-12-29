import { PayeeIconEditor } from "../../../../packages/shared/PayeeIconEditor";
import {
  useWalkthrough,
  WalkthroughGuide,
} from "../../../../packages/shared/Walkthrough";
import { formatMoney } from "../shared/money";
import {
  PayeeActivity,
  type PayeeActivityPage,
} from "../../../../packages/shared/PayeeActivity";
import {
  PayeeDirectory,
  type DirectoryEntry,
} from "../../../../packages/shared/PayeeDirectory";
import {
  PayeeAliases,
  PayeeTarget,
  useHistorySelection,
  linkNames,
  withAliases,
} from "../../../../packages/shared/PayeeAliases";
import { fresh, ref, usePastNames, announceUndo } from "./PayeeHistory";
import { useMerchantIcon } from "../../../../packages/shared/useMerchantIcon";
import { BusinessAvatar } from "../../../../packages/shared/BusinessAvatar";
import { useCallback, useMemo, useState } from "react";
import { Plus, Search, Trash2, Tag, Globe, Check } from "lucide-react";
import { type Payee, displayPayee, payeeFor, matchKey } from "../shared/payees";
import type { Transaction } from "../shared/models";
import { api, post, useSubmit } from "./api";
import { useWorkspace } from "./context";
import { Button, ErrorNotice, Field, Modal, PageHeading, useAsync } from "./ui";
import { FinancePicker } from "./FinancePicker";
import { CategorySymbol } from "./CategorySymbol";
import { brandUrl, sampleBrand } from "../../../../packages/shared/brands";
import { TagInput } from "../../../../packages/shared/TagInput";
import { useTagSuggestions } from "./TransactionTags";
import "./payees.css";

type Source = Pick<Transaction, "description" | "merchant">;
export function usePayeeName() {
  const { payees = [] } = useWorkspace();
  return useCallback((tx: Source) => displayPayee(payees, tx), [payees]);
}
export function PayeeIcon({ name }: { name: string }) {
  const {
    payees = [],
    demo,
    logoDevKey,
    merchantIcons,
    version,
  } = useWorkspace();
  const payee = payeeFor(payees, { merchant: name, description: "" });
  const value = payee?.name || name;
  const cached = useMerchantIcon(
    !demo && merchantIcons && !payee?.customIcon ? "/api" : undefined,
    value,
    version,
  );
  const logo = demo
    ? sampleBrand(value)
    : merchantIcons
      ? cached
      : brandUrl(logoDevKey, value, payee?.domain, false);
  return <BusinessAvatar name={value} logo={payee?.customIcon || logo} />;
}
export function PayeePicker({
  value,
  onChange,
  label = "Payee",
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  disabled?: boolean;
}) {
  const { payees = [] } = useWorkspace();
  const choices = payees
    .filter((p) => !p.ignored)
    .map((r) => ({
      value: r.name,
      label: r.name,
      detail: "Saved",
      keywords: r.aliases.join(" "),
      icon: <PayeeIcon name={r.name} />,
    }));
  return (
    <FinancePicker
      {...{ label, value, onChange, disabled, choices }}
      placeholder="Find or add a payee"
      allowCustom
    />
  );
}
export async function undoCategory(
  tx: Transaction,
  savedRevision: number,
  payeeId?: string,
): Promise<void> {
  await post("/undo-category", { id: tx.id, revision: savedRevision, payeeId });
}
export async function rememberPayee(
  tx: Transaction,
  categoryId: string,
  payees: Payee[] = [],
  savedRevision = tx.revision + 1,
) {
  const prior = payeeFor(payees, tx) ?? fresh(displayPayee(payees, tx));
  await post("/payees", {
    id: prior.id,
    revision: prior.revision,
    value: { ...prior, category_id: categoryId },
    items: [],
    correction: { id: tx.id, revision: savedRevision },
  });
  return () => undoCategory(tx, savedRevision, prior.id);
}
type Editing = { item: Payee; names?: string[]; sources?: Payee[] };
function EditPayee(props: Editing & { close: () => void }) {
  const [item, choose] = useState(props.item);
  const selectionFor = useHistorySelection(500);
  return (
    <PayeeDetails
      {...props}
      selectionFor={selectionFor}
      key={item.id}
      item={item}
      choose={(p) => choose(p ?? fresh(props.names?.[0]?.slice(0, 200)))}
    />
  );
}
function PayeeDetails({
  selectionFor,
  choose,
  item,
  names = [],
  sources = [],
  close,
}: Editing & {
  close: () => void;
  choose: (p?: Payee) => void;
  selectionFor: ReturnType<typeof useHistorySelection>;
}) {
  const {
    categories,
    refresh,
    notify,
    payees = [],
    demo,
    merchantIcons,
  } = useWorkspace();
  const [customIcon, setIcon] = useState(item.customIcon);
  const tour = useWalkthrough();
  const [iconBusy, setIconBusy] = useState(false);
  const [name, setName] = useState(item.name),
    [aliases, setAliases] = useState(() => linkNames(item, names)),
    [domain, setDomain] = useState(item.domain),
    [category, setCategory] = useState(item.category_id || ""),
    [tags, setTags] = useState(item.tags);
  const suggestions = useTagSuggestions();
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const submit = useSubmit();
  const value = withAliases(
    {
      ...item,
      name,
      category_id: category || null,
      tags,
      domain: domain.trim(),
      customIcon,
    },
    aliases,
  );
  const merging = sources.length > 0;
  const change = {
    ...ref(item),
    value,
    merge: merging ? sources.map(ref) : undefined,
  };
  const linking = names.length > 0 && !!item.revision;
  const { items, review, blocked } = usePastNames(
    selectionFor,
    name.trim() ? change : undefined,
  );
  async function save(remove = false) {
    if (busy || iconBusy || (!remove && blocked)) return;
    setBusy(true);
    setError("");
    try {
      const saved = await submit<{ undoId?: string }>("/payees", {
        ...change,
        value: remove ? null : value,
        items: remove ? [] : items,
      });
      if (!remove) tour.complete("payees");
      refresh();
      if (saved.undoId) announceUndo(saved.undoId, items.length);
      else
        notify(
          remove
            ? "Payee removed. Existing transactions are unchanged."
            : merging
              ? "Payees merged."
              : "Payee saved for future transactions.",
        );
      close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        merging
          ? "Merge payees"
          : item.revision
            ? names.length
              ? names.length === 1
                ? "Link bank name"
                : "Link bank names"
              : "Edit payee"
            : item.name
              ? "Set up payee"
              : "New payee"
      }
      onClose={() => !busy && close()}
    >
      {!merging && !linking && !confirm && (
        <WalkthroughGuide
          dialog
          onlyFor="payees"
          title={name.trim() ? "Choose your defaults" : "Name the payee"}
          detail={
            name.trim()
              ? "Add a category or tags to apply to future transactions. Check any matches before saving."
              : "Enter the name you want to see on transactions, like Studio supplies."
          }
        />
      )}
      <form
        className="pf-editor"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {merging && (
          <p>
            Merge {sources.map((p) => p.name).join(", ")} into{" "}
            <strong>{item.name}</strong>? Their names and aliases move here.
            This payee’s defaults win. The merge cannot be undone.
          </p>
        )}
        {!!names.length && (
          <PayeeTarget
            options={payees.filter((p) => !p.ignored)}
            target={linking ? item : undefined}
            change={choose}
          />
        )}
        {!linking && (
          <Field label="Payee name">
            <input
              required
              data-walkthrough={!merging && !name.trim() ? "payees" : undefined}
              maxLength={200}
              value={name}
              onChange={(e) => {
                if (
                  item.name &&
                  matchKey(name) === matchKey(item.name) &&
                  matchKey(e.target.value) !== matchKey(item.name) &&
                  !aliases.some((a) => matchKey(a.text) === matchKey(item.name))
                ) {
                  setAliases([
                    ...aliases,
                    {
                      text: item.name,
                      mode: item.revision ? "exact" : "contains",
                    },
                  ]);
                }
                setName(e.target.value);
              }}
            />
          </Field>
        )}
        <PayeeAliases
          name={name}
          rows={aliases}
          change={setAliases}
          others={payees.filter(
            (p) => !p.ignored && p.id !== item.id && !sources.includes(p),
          )}
        />
        {review}
        <Field label="Website">
          <input
            inputMode="url"
            autoCapitalize="none"
            spellCheck="false"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="example.com or paste a URL"
          />
        </Field>
        <PayeeIconEditor
          base={merchantIcons && !demo ? "/api" : undefined}
          name={name}
          savedName={item.revision ? item.name : undefined}
          domain={domain}
          saved={item.domain}
          icon={customIcon}
          change={setIcon}
          busy={iconBusy}
          setBusy={setIconBusy}
        />
        <div className="pf-caption">
          <Tag size={16} />
          Future transactions
        </div>
        <div className="field">
          <span>Default category</span>
          <FinancePicker
            label="Default category"
            value={category}
            onChange={setCategory}
            choices={[
              { value: "", label: "No default" },
              ...categories
                .filter((c) => c.type !== "transfer")
                .map((c) => ({
                  value: c.id,
                  label: c.name,
                  icon: (
                    <CategorySymbol
                      name={c.name}
                      color={c.color}
                      icon={c.icon}
                    />
                  ),
                  detail: c.type,
                })),
            ]}
          />
        </div>
        <TagInput
          label="Default tags"
          inputLabel="Default tags"
          value={tags}
          onChange={setTags}
          suggestions={suggestions}
          hint="Your existing rules take priority."
        />
        {error && <div role="alert">{error}</div>}
        {confirm ? (
          <div className="pf-confirm">
            Remove this payee’s aliases and defaults? Existing transactions will
            stay as recorded.
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setConfirm(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                busy={busy}
                onClick={() => void save(true)}
              >
                Remove payee
              </Button>
            </div>
          </div>
        ) : (
          <div className="pf-actions">
            {!merging && !linking && item.revision > 0 && (
              <Button
                variant="ghost"
                type="button"
                onClick={() => setConfirm(true)}
              >
                <Trash2 size={16} />
                Remove
              </Button>
            )}
            <Button
              busy={busy}
              disabled={blocked || iconBusy}
              data-walkthrough={
                !merging && !linking && name.trim() ? "payees" : undefined
              }
            >
              <Check size={16} />
              {merging
                ? "Merge payees"
                : items.length
                  ? `Save and update ${items.length}`
                  : "Save payee"}
            </Button>
          </div>
        )}
      </form>
    </Modal>
  );
}
function Transactions({
  entry,
  close,
}: {
  entry: DirectoryEntry<Payee>;
  close: () => void;
}) {
  const load = useCallback(
    (offset: number) => {
      const params = new URLSearchParams({
        key: entry.key,
        offset: String(offset),
      });
      return api<PayeeActivityPage>("/payee-transactions?" + params);
    },
    [entry.key],
  );
  return (
    <Modal title="Transactions" onClose={close}>
      <PayeeActivity name={entry.name} money={formatMoney} load={load} />
    </Modal>
  );
}

type Candidate = {
  transferOnly?: boolean;
  names?: string[];
  name: string;
  payeeId?: string | null;
  uses: number;
  last: string;
};
export default function Payees() {
  const {
    categories,
    payees = [],
    version,
    logoDevKey,
    merchantIcons,
    refresh,
  } = useWorkspace();
  const { data, error, loading } = useAsync(
    () => api<Candidate[]>("/payee-names"),
    [version],
  );
  const [activity, inspect] = useState<DirectoryEntry<Payee>>();
  const [editing, setEditing] = useState<Editing>(),
    [query, setQuery] = useState("");
  const submit = useSubmit();
  const entries = useMemo(() => {
    const groups = new Map<string, DirectoryEntry<Payee>>();
    for (const p of payees)
      groups.set(p.id, {
        key: p.id,
        name: p.name,
        saved: p,
        uses: 0,
        last: "",
        ignored: p.ignored,
      });
    const variants = new Map<string, Set<string>>();
    for (const row of data ?? []) {
      if (!row.name.trim()) continue;
      const key = row.payeeId || "bank:" + row.name.trim().toLowerCase();
      const group: DirectoryEntry<Payee> = groups.get(key) ?? {
        key,
        name: row.name,
        uses: 0,
        last: "",
      };
      const names = variants.get(key) ?? new Set<string>();
      for (const n of row.names ?? [row.name])
        if (n !== group.name) names.add(n);
      variants.set(key, names);
      group.transferOnly = (group.transferOnly ?? true) && !!row.transferOnly;
      group.uses += row.uses;
      if (group.last < row.last) group.last = row.last;
      groups.set(key, group);
    }
    for (const [key, names] of variants) groups.get(key)!.names = [...names];
    return [...groups.values()];
  }, [data, payees]);
  return (
    <div className="finance-layout">
      <div className="pf-directory">
        <PageHeading
          title="Payees"
          actions={
            <Button
              data-walkthrough="payees"
              data-walkthrough-action="Open payee form"
              data-walkthrough-detail="Choose New payee, or open an existing name to group bank descriptions and set defaults for future transactions."
              onClick={() => setEditing({ item: fresh() })}
            >
              <Plus size={16} />
              New payee
            </Button>
          }
        />
        <div className="pf-tools">
          <label>
            <Search size={17} />
            <input
              type="search"
              aria-label="Search payees"
              placeholder="Payee or bank name"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
            />
          </label>
        </div>
        <ErrorNotice error={error} />
        <PayeeDirectory
          entries={entries}
          inspect={inspect}
          query={query}
          loading={loading}
          edit={(item, rows) =>
            setEditing({
              item: item ?? fresh(rows[0].name.slice(0, 200)),
              names: rows.filter((e) => !e.saved).map((e) => e.name),
            })
          }
          merge={(item, sources) => setEditing({ item, sources })}
          ignore={async (e) => {
            const item = e.saved ?? fresh(e.name);
            await submit("/payees", {
              ...ref(item),
              value: e.ignored ? null : { ...item, ignored: true },
              items: [],
            });
            refresh();
          }}
          renderIcon={(e) =>
            e.transferOnly && (!e.saved || e.ignored) ? (
              <BusinessAvatar name={e.name} />
            ) : (
              <PayeeIcon name={e.name} />
            )
          }
          renderCategory={(p) => {
            const c = categories.find((c) => c.id === p.category_id);
            return c ? (
              <>
                <CategorySymbol name={c.name} color={c.color} icon={c.icon} />
                {c.name}
              </>
            ) : (
              "No default"
            );
          }}
        />
        {merchantIcons && (
          <p className="pf-note">
            A saved domain overrides automatic matching. Icons come from
            business websites and, when configured, Logo.dev.
          </p>
        )}
        {logoDevKey && !merchantIcons && (
          <p className="pf-note">
            <Globe size={15} aria-hidden="true" />
            Logos load from Logo.dev using a business domain.
          </p>
        )}
      </div>
      {activity && (
        <Transactions entry={activity} close={() => inspect(undefined)} />
      )}
      {editing && (
        <EditPayee
          key={
            editing.item.id + JSON.stringify([editing.names, editing.sources])
          }
          {...editing}
          close={() => setEditing(undefined)}
        />
      )}
    </div>
  );
}
