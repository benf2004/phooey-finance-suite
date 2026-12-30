import { PayeeIconEditor } from "../../../../packages/shared/PayeeIconEditor";
import {
  WalkthroughGuide,
  useWalkthrough,
} from "../../../../packages/shared/Walkthrough";
import { PayeeActivity } from "../../../../packages/shared/PayeeActivity";
import { PayeeDirectory } from "../../../../packages/shared/PayeeDirectory";
import {
  HistoryChoices,
  PayeeTarget,
  useHistorySelection,
  PayeeAliases,
  linkNames,
  withAliases,
} from "../../../../packages/shared/PayeeAliases";
import { aliasKey } from "../../../../packages/shared/payee-matching";
import { Select } from "../../../../packages/shared/Select";
import { TagPills } from "../../../../packages/shared/TagInput";
import { useMemo, useState } from "react";
import {
  ArrowDown,
  Bell,
  Shapes,
  Search,
  Plus,
  Store,
  Tag as TagIcon,
  ArrowRight,
  Eye,
  ArrowUp,
  History,
  ListFilter,
  Merge,
  Tags,
  WandSparkles,
} from "lucide-react";
import type { Payee, Tag, Rule, Transaction } from "../model";
import {
  orderedRules,
  previewPayee,
  previewRun,
  findPayee,
  payeeDirectory,
  registerPayee,
} from "../server/categorization";
import {
  money,
  calendarDate,
  describeError,
  inputFor,
  amountFor,
  transactionLabel,
} from "./format";
import { Dialog } from "./shared";
import {
  AccountPicker,
  CategoryPicker,
  PayeePicker,
  PayeeSelect,
} from "./Pickers";
import { useBudget } from "./workspace";
import { PayeeIcon } from "./LedgerIcons";
import { CategoryTree } from "./CategoryTree";
import { CategoryForm } from "./Targets";
import "./organize.css";
import { CategoryIcon, IconBadge, avatarColor } from "./CategoryIcon";
import { tagNames, TagField, tone, HistoryControls } from "./LedgerFields";
import "./payee-dialog.css";

type PayeeFormProps = {
  item?: Payee;
  names?: string[];
  history: Transaction[];
};
function PayeeForm(props: PayeeFormProps) {
  const [item, choose] = useState(props.item);
  const selectionFor = useHistorySelection(5000);
  return (
    <PayeeDetails
      {...props}
      selectionFor={selectionFor}
      key={item?.id ?? "new"}
      item={item}
      choose={choose}
    />
  );
}
function PayeeDetails({
  selectionFor,
  choose,
  item,
  names = [],
  history,
}: PayeeFormProps & {
  choose: (p?: Payee) => void;
  selectionFor: ReturnType<typeof useHistorySelection>;
}) {
  const { data, save, close, edit, go, session, demo, household } = useBudget();
  const tour = useWalkthrough();
  const [iconBusy, setIconBusy] = useState(false);
  const [initial] = useState<Payee>(
    () =>
      item ?? {
        id: crypto.randomUUID(),
        name: names[0]?.slice(0, 100) ?? "",
        aliases: [],
      },
  );
  const [p, set] = useState(initial);
  const [aliases, alias] = useState(() => linkNames(initial, names));
  const [tags, tag] = useState(p.tags ?? []);
  const linking = names.length > 0 && !!item;
  const value = withAliases({ ...p, tags }, aliases);
  const past = useMemo(
    () =>
      previewPayee(data, withAliases(p, aliases)).map(({ before, after }) => ({
        id: before.id,
        date: before.date,
        before: before.payee,
        after: after.payee,
        detail:
          (before.type === "transfer" ? "Transfer · " : "") +
          money(
            before.amount,
            data.accounts.find((a) => a.id === before.accountId)?.currency ??
              data.settings.currency,
          ),
      })),
    [data, p, aliases],
  );
  const { ids, pick } = selectionFor(past);
  const [merge, target] = useState("");
  const [confirm, show] = useState(false);
  if (confirm)
    return (
      <Dialog
        title="Merge payees"
        action="Merge payees"
        danger
        close={close}
        onSave={() => save({ kind: "mergePayees", from: p.id, to: merge })}
      >
        Combine {p.name} and its aliases into{" "}
        {data.payees?.find((a) => a.id === merge)?.name}? This updates existing
        transactions and cannot be undone.
      </Dialog>
    );
  return (
    <Dialog
      title={
        !edit
          ? p.name
          : names.length && item
            ? names.length === 1
              ? "Link bank name"
              : "Link bank names"
            : item
              ? "Edit payee"
              : names.length
                ? "Set up payee"
                : "Add payee"
      }
      action={
        edit
          ? ids.length
            ? `Save and update ${ids.length}`
            : "Save payee"
          : undefined
      }
      close={close}
      saveDisabled={iconBusy}
      onSave={
        edit
          ? async () => {
              await save({ kind: "payee", value, ids });
              tour.complete("payees");
            }
          : undefined
      }
    >
      <WalkthroughGuide
        dialog
        onlyFor="payees"
        detail={
          edit
            ? "Use the name you want to see on transactions. Review any changes to past purchases before saving."
            : "Review this payee’s name and activity."
        }
      />
      {edit ? (
        <fieldset className="stack">
          {!!names.length && (
            <PayeeTarget
              options={data.payees ?? []}
              target={item}
              change={choose}
            />
          )}
          <div className={linking ? "stack" : "pair"}>
            {!linking && (
              <label>
                Name
                <input
                  data-walkthrough="payees"
                  data-focus
                  required
                  maxLength={100}
                  value={p.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    if (
                      aliasKey(p.name) === aliasKey(initial.name) &&
                      initial.name &&
                      aliasKey(name) !== aliasKey(initial.name) &&
                      !aliases.some(
                        (a) => aliasKey(a.text) === aliasKey(initial.name),
                      )
                    ) {
                      alias([
                        ...aliases,
                        {
                          text: initial.name,
                          mode: item ? "exact" : "contains",
                        },
                      ]);
                    }
                    set({ ...p, name });
                  }}
                />
              </label>
            )}
            <label>
              Default category
              <CategoryPicker
                label="Default category"
                empty="None"
                include={p.categoryId}
                value={p.categoryId ?? ""}
                disabled={!edit}
                onChange={(categoryId) =>
                  set({ ...p, categoryId: categoryId || undefined })
                }
              />
            </label>
          </div>
          <PayeeAliases
            budget
            name={p.name}
            rows={aliases}
            change={alias}
            others={data.payees?.filter((other) => other.id !== p.id)}
          />
          <HistoryChoices
            rows={past}
            selected={ids}
            change={pick}
            limit={5000}
          />
          <details className="dialog-fold">
            <summary>
              <Tags aria-hidden="true" color="#8851dd" />
              Tags, location &amp; website
            </summary>
            <div className="stack">
              <TagField value={tags} onChange={tag} label="Default tags" />
              <div className="pair">
                <label>
                  Location
                  <input
                    value={p.location ?? ""}
                    onChange={(e) =>
                      set({ ...p, location: e.target.value || undefined })
                    }
                  />
                </label>
                <label>
                  Website
                  <input
                    inputMode="url"
                    placeholder="example.com or paste a URL"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={p.domain ?? ""}
                    onChange={(e) => set({ ...p, domain: e.target.value })}
                  />
                </label>
              </div>
              <PayeeIconEditor
                base={
                  session.merchantIcons && !demo
                    ? import.meta.env.BASE_URL +
                      "api/households/" +
                      encodeURIComponent(household.id)
                    : undefined
                }
                name={p.name}
                savedName={item?.name}
                domain={p.domain ?? ""}
                saved={initial.domain}
                icon={p.customIcon}
                change={(customIcon) => set((old) => ({ ...old, customIcon }))}
                busy={iconBusy}
                setBusy={setIconBusy}
              />
            </div>
          </details>
        </fieldset>
      ) : (
        <div className="stack">
          <div className="line">
            <span>Default category</span>
            {data.categories.find((c) => c.id === p.categoryId)?.name ?? "None"}
          </div>
          <div className="line">
            <span>Tags</span>
            {tags.length ? <TagPills value={tags} /> : "None"}
          </div>
          <div className="line">
            <span>Aliases</span>
            {p.aliases.join(", ") || "None"}
          </div>
          {p.location && (
            <div className="line">
              <span>Location</span>
              {p.location}
            </div>
          )}
        </div>
      )}
      {!!history.length && (
        <details className="dialog-fold">
          <summary>
            <History aria-hidden="true" color="#008b79" />
            Recent activity ({history.length})
          </summary>
          <div className="stack">
            {history.slice(0, 4).map((t) => (
              <div className="line" key={t.id}>
                <span>{calendarDate(t.date, true)}</span>
                <span>{transactionLabel(t, data.categories)}</span>
                <span className={tone(t)}>
                  {money(
                    t.amount,
                    data.accounts.find((a) => a.id === t.accountId)!.currency,
                  )}
                </span>
              </div>
            ))}
            <button
              type="button"
              className="link"
              onClick={() => {
                close();
                go("transactions", { sourceIds: history.map((t) => t.id) });
              }}
            >
              See all {history.length} transactions
            </button>
          </div>
        </details>
      )}
      {edit && item && !linking && (data.payees?.length ?? 0) > 1 && (
        <details className="dialog-fold">
          <summary>
            <Merge aria-hidden="true" />
            Merge into another payee
          </summary>
          <div className="pair">
            <PayeeSelect
              label="Merge destination"
              empty="Choose payee"
              payees={(data.payees ?? []).filter((a) => a.id !== p.id)}
              value={merge}
              onChange={target}
            />
            <button
              type="button"
              className="secondary"
              disabled={!merge}
              onClick={() => show(true)}
            >
              Review merge
            </button>
          </div>
        </details>
      )}
    </Dialog>
  );
}
function TagForm({ item, observed }: { item?: Tag; observed?: string }) {
  const { save, close } = useBudget();
  const [name, set] = useState(item?.name ?? observed ?? "");
  const [reminder, remind] = useState(item?.reminder ?? "");
  return (
    <Dialog
      title={item ? "Edit tag" : "Add tag"}
      action="Save tag"
      close={close}
      onSave={() =>
        save({
          kind: "tag",
          value: {
            id: item?.id ?? crypto.randomUUID(),
            name,
            reminder: reminder || undefined,
          },
        })
      }
    >
      <div className="pair">
        <label>
          Name
          <input
            data-focus
            required
            pattern="[^,]+"
            disabled={!!observed && !item}
            maxLength={70}
            value={name}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <label>
          Reminder date
          <input
            type="date"
            aria-describedby="tag-reminder-help"
            value={reminder}
            onChange={(e) => remind(e.target.value)}
          />
        </label>
      </div>
      <small id="tag-reminder-help">
        Set a date to review this tag, for example to check for a reimbursement.
        The reminder stays in the household’s list until you clear or change the date.
      </small>
      {reminder && (
        <button type="button" className="quiet" onClick={() => remind("")}>
          Clear reminder date
        </button>
      )}
    </Dialog>
  );
}
function RuleForm({ rule }: { rule?: Rule }) {
  const { data, save, close, demo } = useBudget();
  const [r, set] = useState<Rule>(
    rule ?? { id: crypto.randomUUID(), match: "", categoryId: "" },
  );
  const currency =
    data.accounts.find((a) => a.id === r.accountId)?.currency ??
    data.settings.currency;
  const [min, lower] = useState(
    r.minAmount === undefined ? "" : inputFor(r.minAmount, currency),
  );
  const [max, upper] = useState(
    r.maxAmount === undefined ? "" : inputFor(r.maxAmount, currency),
  );
  const [tags, tag] = useState(r.tags ?? []);
  const [remove, del] = useState(false);
  const [createPayee, create] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  const name = r.setPayee?.trim();
  const canCreate = name && !findPayee(data.payees, name);
  const conditions = [
    r.merchant,
    r.noteMatch,
    r.accountId,
    r.groupId,
    r.source,
    r.day,
    min,
    max,
  ].filter(Boolean).length;
  const actions = [tags.length, r.setNote, r.exclude !== undefined].filter(
    Boolean,
  ).length;
  if (remove)
    return (
      <Dialog
        title="Delete rule"
        danger
        close={close}
        action="Delete rule"
        onSave={() => save({ kind: "delete", entity: "rule", id: r.id })}
      >
        Keep existing transactions and stop applying this rule?
      </Dialog>
    );
  return (
    <Dialog
      title={rule ? "Edit rule" : "Add rule"}
      action={rule ? "Save rule" : "Add rule"}
      close={close}
      onSave={() =>
        save([
          ...(canCreate && createPayee
            ? [
                {
                  kind: "payee" as const,
                  value: { id, name, aliases: [] },
                  ids: [],
                },
              ]
            : []),
          {
            kind: "rule",
            value: {
              ...r,
              minAmount: min ? amountFor(min, currency, true) : undefined,
              maxAmount: max ? amountFor(max, currency, true) : undefined,
              tags,
            },
          },
        ])
      }
    >
      <fieldset className="stack">
        <legend>Match all conditions</legend>
        <small>
          Payee uses the name after aliases. Match the original bank text under
          More conditions.
        </small>
        <div className="pair compact-fields">
          <label>
            Payee contains
            <input
              data-focus
              maxLength={200}
              value={r.match}
              onChange={(e) => set({ ...r, match: e.target.value })}
            />
          </label>
          <label>
            Type
            <Select
              value={r.type ?? ""}
              onChange={(choice) =>
                set({
                  ...r,
                  type: (choice as Rule["type"]) || undefined,
                })
              }
              options={[
                { value: "", label: "Any" },
                { value: "expense", label: "Expense" },
                { value: "income", label: "Income" },
              ]}
            />
          </label>
        </div>
        <details className="dialog-fold">
          <summary>
            <ListFilter aria-hidden="true" /> More conditions
            {conditions > 0 && " (" + conditions + ")"}
          </summary>
          <div className="stack">
            <div className="pair compact-fields">
              <label>
                Bank name contains
                <input
                  value={r.merchant ?? ""}
                  onChange={(e) =>
                    set({ ...r, merchant: e.target.value || undefined })
                  }
                />
              </label>
              <label>
                Note contains
                <input
                  value={r.noteMatch ?? ""}
                  onChange={(e) =>
                    set({ ...r, noteMatch: e.target.value || undefined })
                  }
                />
              </label>
              <label>
                Account
                <AccountPicker
                  label="Account"
                  empty="Any"
                  include={r.accountId}
                  value={r.accountId ?? ""}
                  onChange={(accountId) =>
                    set({ ...r, accountId: accountId || undefined })
                  }
                />
              </label>
              <label>
                Account group
                <Select
                  value={r.groupId ?? ""}
                  onChange={(choice) =>
                    set({ ...r, groupId: choice || undefined })
                  }
                  options={[
                    { value: "", label: "Any" },
                    ...[
                      ...new Set(
                        data.accounts
                          .map((a) => a.groupId)
                          .filter((id): id is string => !!id),
                      ),
                    ].map((g) => ({ value: g, label: g })),
                  ]}
                />
              </label>
              <label>
                Source
                <Select
                  value={r.source ?? ""}
                  onChange={(choice) =>
                    set({
                      ...r,
                      source: (choice as Rule["source"]) || undefined,
                    })
                  }
                  options={[
                    { value: "", label: "Any" },
                    { value: "manual", label: "Manual" },
                    { value: "csv", label: "File" },
                    ...(!demo
                      ? [{ value: "simplefin", label: "SimpleFIN" }]
                      : []),
                  ]}
                />
              </label>
              <label>
                Day of month
                <input
                  type="number"
                  min={1}
                  max={31}
                  value={r.day ?? ""}
                  onChange={(e) =>
                    set({ ...r, day: Number(e.target.value) || undefined })
                  }
                />
              </label>
              <label>
                Minimum ({currency})
                <input
                  inputMode="decimal"
                  value={min}
                  onChange={(e) => lower(e.target.value)}
                />
              </label>
              <label>
                Maximum ({currency})
                <input
                  inputMode="decimal"
                  value={max}
                  onChange={(e) => upper(e.target.value)}
                />
              </label>
            </div>
          </div>
        </details>
      </fieldset>
      <fieldset className="stack">
        <legend>Then apply</legend>
        <div className="pair">
          <label>
            Category
            <CategoryPicker
              label="Category"
              empty="Unchanged"
              include={r.categoryId}
              value={r.categoryId}
              onChange={(categoryId) => set({ ...r, categoryId })}
            />
          </label>
          <label>
            Set payee
            <PayeePicker
              label="Set payee"
              maxLength={100}
              empty="Unchanged"
              value={r.setPayee ?? ""}
              onChange={(setPayee) =>
                set({ ...r, setPayee: setPayee || undefined })
              }
            />
          </label>
        </div>
        {canCreate && (
          <label className="check">
            <input
              type="checkbox"
              checked={createPayee}
              onChange={(e) => create(e.target.checked)}
            />
            Save “{name}” in Payees
          </label>
        )}
        <details className="dialog-fold">
          <summary>
            <WandSparkles aria-hidden="true" color="#8851dd" /> More actions
            {actions > 0 && " (" + actions + ")"}
          </summary>
          <div className="stack">
            <div className="pair">
              <TagField value={tags} onChange={tag} label="Add tags" />
              <label>
                Set note
                <input
                  value={r.setNote ?? ""}
                  onChange={(e) =>
                    set({ ...r, setNote: e.target.value || undefined })
                  }
                />
              </label>
              <label>
                Budget
                <Select
                  value={r.exclude === undefined ? "" : String(r.exclude)}
                  onChange={(choice) =>
                    set({
                      ...r,
                      exclude: choice ? choice === "true" : undefined,
                    })
                  }
                  options={[
                    { value: "", label: "Unchanged" },
                    { value: "true", label: "Exclude" },
                    { value: "false", label: "Include" },
                  ]}
                />
              </label>
            </div>
          </div>
        </details>
      </fieldset>
      {rule && (
        <button
          className="quiet negative"
          type="button"
          onClick={() => del(true)}
        >
          Delete rule
        </button>
      )}
    </Dialog>
  );
}
function Preview({ rule }: { rule: Rule }) {
  const { data, save, close, demo } = useBudget();
  const rows = useMemo(() => previewRun(data, rule), [data, rule]);
  const [checked, check] = useState(rows.map((e) => e.before.id));
  const summary = (t: Transaction) =>
    [
      t.payee,
      transactionLabel(t, data.categories),
      t.tags?.join(", "),
      t.excluded ? "Excluded" : "",
      t.note,
      t.location,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Dialog
      title="Review matches"
      close={close}
      action={checked.length ? "Apply to " + checked.length : undefined}
      onSave={
        checked.length
          ? () => save({ kind: "applyRule", ruleId: rule.id, ids: checked })
          : undefined
      }
    >
      {!rows.length ? (
        <p>No existing transactions would change.</p>
      ) : (
        <label className="check">
          <input
            type="checkbox"
            checked={checked.length === rows.length}
            onChange={(e) =>
              check(e.target.checked ? rows.map((r) => r.before.id) : [])
            }
          />
          Select all
        </label>
      )}
      {rows.map(({ before, after }) => (
        <label key={before.id} className="check">
          <input
            type="checkbox"
            checked={checked.includes(before.id)}
            onChange={(e) =>
              check(
                e.target.checked
                  ? [...checked, before.id]
                  : checked.filter((id) => id !== before.id),
              )
            }
          />
          <span>
            {calendarDate(before.date, true)} ·{" "}
            {money(
              before.amount,
              data.accounts.find((a) => a.id === before.accountId)!.currency,
            )}
            <small>{summary(before)}</small>
            <strong>{summary(after)}</strong>
          </span>
        </label>
      ))}
    </Dialog>
  );
}
const tabs = [
  ["organize", "Categories", "category", Shapes],
  ["payees", "Payees", "payee", Store],
  ["rules", "Rules", "rule", WandSparkles],
  ["tags", "Tags", "tag", Tags],
] as const;
type Tab = (typeof tabs)[number][0];
function includes(query: string, ...values: (string | undefined)[]) {
  const haystack = values.join(" ").toLocaleLowerCase();
  return query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((term) => haystack.includes(term));
}
export function Payees({
  tab = "organize",
  branch,
}: {
  tab?: Tab;
  branch?: string;
}) {
  const { data, open, edit, go } = useBudget();
  const [search, setSearch] = useState<Partial<Record<Tab, string>>>({});
  const query = search[tab] ?? "";
  const [archived, archive] = useState(false);
  const [status, filter] = useState("");
  const [, title, singular] = tabs.find(([id]) => id === tab)!;
  const hint = "Search " + title.toLowerCase();
  return (
    <section className="org-root">
      <div className="org-tabs" role="group" aria-label="Organize sections">
        {tabs.map(([id, label, , Icon]) => (
          <button
            key={id}
            data-walkthrough={id === "payees" ? "nav-payees" : undefined}
            aria-pressed={tab === id}
            onClick={() => go(id)}
          >
            <Icon aria-hidden />
            {label}
          </button>
        ))}
      </div>
      <div className="org-toolbar">
        <div className="org-search">
          <Search aria-hidden />
          <input
            type="search"
            aria-label={tab === "payees" ? "Search payees and aliases" : hint}
            data-walkthrough={tab === "payees" ? "search-payees" : undefined}
            data-walkthrough-detail="Type a payee or bank name here, then open a result to see its transactions."
            placeholder={tab === "payees" ? "Payee or bank name" : hint}
            value={query}
            onChange={(e) => setSearch({ ...search, [tab]: e.target.value })}
          />
        </div>
        {tab === "organize" && data.categories.some((c) => c.archived) && (
          <Select
            aria-label="Category status"
            value={archived ? "archived" : "active"}
            onChange={(choice) => archive(choice === "archived")}
            options={[
              { value: "active", label: "Active" },
              { value: "archived", label: "Archived" },
            ]}
          />
        )}
        {tab === "rules" && (
          <Select
            value={status}
            onChange={filter}
            aria-label="Rule status"
            options={[
              { value: "", label: "All statuses" },
              { value: "active", label: "Active" },
              { value: "paused", label: "Paused" },
            ]}
          />
        )}
        {edit && (
          <button
            className="primary"
            data-walkthrough={tab === "payees" ? "add-payee" : undefined}
            data-walkthrough-action="Open payee form"
            data-walkthrough-detail="Choose Add payee to save a name for future purchases, or open a payee below to update it."
            onClick={() =>
              open(
                tab === "organize" ? (
                  <CategoryForm />
                ) : tab === "payees" ? (
                  <PayeeForm history={[]} />
                ) : tab === "rules" ? (
                  <RuleForm />
                ) : (
                  <TagForm />
                ),
              )
            }
          >
            <Plus aria-hidden /> Add {singular}
          </button>
        )}
      </div>
      {tab === "organize" ? (
        <CategoryTree
          key={archived ? "archived" : "active"}
          archived={archived}
          branch={branch}
          query={query}
        />
      ) : tab === "payees" ? (
        <PayeeList query={query} />
      ) : tab === "rules" ? (
        <RuleList query={query} status={status} />
      ) : (
        <TagList query={query} />
      )}
    </section>
  );
}
function PayeeList({ query }: { query: string }) {
  const { data, today, open, save, close, edit, go } = useBudget();
  const directory = useMemo(() => payeeDirectory(data), [data]);
  return (
    <PayeeDirectory
      entries={[...directory.values()]}
      query={query}
      readOnly={!edit}
      inspect={(entry) => {
        const history = [...directory.get(entry.key)!.history].sort((a, b) =>
          b.date.localeCompare(a.date),
        );
        const accounts = new Map(data.accounts.map((a) => [a.id, a]));
        open(
          <Dialog title="Transactions" close={close}>
            <WalkthroughGuide
              dialog
              onlyFor="payees"
              detail="Check the transactions linked to this payee."
            />
            <PayeeActivity
              name={entry.name}
              money={money}
              load={async (offset) => ({
                total: history.length,
                items: history.slice(offset, offset + 50).map((t) => {
                  const account = accounts.get(t.accountId);
                  return {
                    id: t.id,
                    date: calendarDate(t.date, true),
                    account: account?.name ?? "Unknown account",
                    currency: account?.currency ?? data.settings.currency,
                    name: registerPayee(data, t).payee,
                    original: t.rawPayee || t.payee,
                    transfer: t.type === "transfer",
                    amount: t.amount,
                  };
                }),
              })}
            >
              <button
                type="button"
                className="link"
                onClick={() => {
                  close();
                  go("transactions", { sourceIds: history.map((t) => t.id) });
                }}
              >
                Open in Transactions
              </button>
            </PayeeActivity>
          </Dialog>,
        );
      }}
      edit={(item, rows) =>
        open(
          <PayeeForm
            item={item}
            names={rows.filter((row) => !row.saved).map((row) => row.name)}
            history={rows
              .flatMap((e) => directory.get(e.key)!.history)
              .sort((a, b) => b.date.localeCompare(a.date))}
          />,
        )
      }
      merge={(target, others) =>
        open(
          <Dialog
            title="Merge payees"
            danger
            action="Merge payees"
            close={close}
            onSave={() =>
              save(
                others.map((p) => ({
                  kind: "mergePayees",
                  from: p.id,
                  to: target.id,
                })),
              )
            }
          >
            Combine {others.map((p) => p.name).join(", ")} and their aliases
            into <strong>{target.name}</strong>? Linked transactions and rules
            will use this payee. This merge cannot be undone.
          </Dialog>,
        )
      }
      ignore={(row) =>
        save({ kind: "ignorePayees", names: [row.name], ignored: !row.ignored })
      }
      renderIcon={(e) => (
        <PayeeIcon
          data={data}
          name={e.name}
          payeeId={e.saved?.id}
          lookup={
            !!e.saved ||
            directory.get(e.key)!.history.some((t) => t.type !== "transfer")
          }
        />
      )}
      renderCategory={(p) => {
        const c = data.categories.find((c) => c.id === p.categoryId);
        return c ? (
          <>
            <CategoryIcon
              category={c}
              categories={data.categories}
              day={today}
            />
            {c.name}
          </>
        ) : (
          "No default"
        );
      }}
    >
      <HistoryControls />
    </PayeeDirectory>
  );
}
function RuleList({ query, status }: { query: string; status: string }) {
  const { data, edit, open, notice, save } = useBudget();
  const rules = orderedRules(data);
  const [drag, setDrag] = useState<number>();
  const reorder = edit && !query.trim() && !status;
  const fail = (e: unknown) => notice(describeError(e));
  const shown = rules
    .map((r, i) => {
      const account = data.accounts.find((a) => a.id === r.accountId);
      const fmt = (v: number) =>
        money(v, account?.currency ?? data.settings.currency);
      const condition = [
        r.match && "Payee contains “" + r.match + "”",
        r.merchant && "Merchant contains “" + r.merchant + "”",
        r.noteMatch && "Note contains “" + r.noteMatch + "”",
        r.type,
        r.source,
        r.day && "Day " + r.day,
        account?.name,
        r.groupId,
        r.minAmount !== undefined && "Min " + fmt(r.minAmount),
        r.maxAmount !== undefined && "Max " + fmt(r.maxAmount),
      ]
        .filter(Boolean)
        .join(" · ");
      const category = data.categories.find((c) => c.id === r.categoryId);
      const result = [
        category?.name,
        r.setPayee,
        r.setNote,
        r.tags?.join(", "),
        r.exclude === undefined ? "" : r.exclude ? "Exclude" : "Include",
      ]
        .filter(Boolean)
        .join(" · ");
      return { r, i, condition, category, result };
    })
    .filter(
      ({ r, condition, result }) =>
        (!status || !!r.paused === (status === "paused")) &&
        includes(query, condition, result),
    );
  return (
    <>
      <div className="org-helper">
        <small>
          New transactions use the first active match.{" "}
          {edit &&
            (reorder
              ? "Drag or use the arrows to reorder."
              : "Clear filters to reorder.")}
        </small>
        <HistoryControls />
      </div>
      <div className="org-list">
        {shown.map(({ r, i, condition, result, category }) => {
          const content = (
            <>
              <strong>{condition}</strong>
              <span>
                <ArrowRight aria-hidden />
                {category && (
                  <CategoryIcon
                    category={category}
                    categories={data.categories}
                  />
                )}
                {result}
              </span>
            </>
          );
          return (
            <div
              key={r.id}
              className="org-rule"
              draggable={reorder}
              onDragStart={() => setDrag(i)}
              onDragEnd={() => setDrag(undefined)}
              onDragOver={(e) => {
                if (drag !== undefined) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (!reorder || drag === undefined || drag === i) return;
                save(
                  Array.from({ length: Math.abs(drag - i) }, () => ({
                    kind: "moveRule" as const,
                    id: rules[drag].id,
                    direction: drag > i ? (-1 as const) : (1 as const),
                  })),
                ).catch(fail);
                setDrag(undefined);
              }}
            >
              <span className="org-count">{i + 1}</span>
              {edit ? (
                <button
                  className="org-condition"
                  onClick={() => open(<RuleForm rule={r} />)}
                >
                  {content}
                </button>
              ) : (
                <span className="org-condition">{content}</span>
              )}
              {edit ? (
                <div className="org-controls">
                  {reorder &&
                    ([-1, 1] as const).map((direction) => (
                      <button
                        key={direction}
                        aria-label={
                          (direction < 0 ? "Move up " : "Move down ") +
                          condition
                        }
                        disabled={!rules[i + direction]}
                        onClick={() =>
                          save({ kind: "moveRule", id: r.id, direction }).catch(
                            fail,
                          )
                        }
                      >
                        {direction < 0 ? <ArrowUp /> : <ArrowDown />}
                      </button>
                    ))}
                  <button
                    className="quiet"
                    aria-label={"Preview " + condition}
                    title="Preview"
                    onClick={() => open(<Preview rule={r} />)}
                  >
                    <Eye />
                    <span>Preview</span>
                  </button>
                  <button
                    role="switch"
                    aria-checked={!r.paused}
                    aria-label={"Active · " + condition}
                    title={r.paused ? "Resume" : "Pause"}
                    onClick={() =>
                      save({
                        kind: "rule",
                        value: { ...r, paused: !r.paused },
                      }).catch(fail)
                    }
                  >
                    <i />
                  </button>
                </div>
              ) : (
                <small>{r.paused ? "Paused" : "Active"}</small>
              )}
            </div>
          );
        })}
        {!shown.length && (
          <p className="empty">
            {rules.length
              ? "No matching rules."
              : "Add a rule to categorize recurring transactions."}
          </p>
        )}
      </div>
    </>
  );
}
function TagList({ query }: { query: string }) {
  const { data, today, edit, open, go } = useBudget();
  const counts = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const t of data.transactions) {
      const tags = new Set(
        [
          ...(t.tags ?? []),
          ...(t.splits ?? []).flatMap((s) => s.tags ?? []),
        ].map((s) => s.toLowerCase()),
      );
      for (const tag of tags) {
        if (!map.has(tag)) map.set(tag, []);
        map.get(tag)!.push(t.id);
      }
    }
    return map;
  }, [data.transactions]);
  const shown = tagNames(data).filter((name) => includes(query, name));
  return (
    <div className="org-list">
      {shown.map((name) => {
        const tag = data.tags?.find((t) => t.name === name);
        const ids = counts.get(name.toLowerCase()) ?? [];
        const content = (
          <>
            <IconBadge color={avatarColor(name)}>
              <TagIcon />
            </IconBadge>
            {name}
            {tag?.reminder && (
              <span className={tag.reminder <= today ? "negative" : ""}>
                <Bell aria-label="Reminder" />
                {calendarDate(tag.reminder, true)}
              </span>
            )}
          </>
        );
        return (
          <div key={name} className="org-tag">
            {edit ? (
              <button
                onClick={() => open(<TagForm item={tag} observed={name} />)}
              >
                {content}
              </button>
            ) : (
              <span>{content}</span>
            )}
            <button
              className="quiet"
              disabled={!ids.length}
              onClick={() => go("transactions", { sourceIds: ids })}
            >
              {ids.length} {ids.length === 1 ? "transaction" : "transactions"}
            </button>
          </div>
        );
      })}
      {!shown.length && (
        <p className="empty">
          {query
            ? "No matching tags."
            : "Add a tag here or enter one on a transaction."}
        </p>
      )}
    </div>
  );
}
