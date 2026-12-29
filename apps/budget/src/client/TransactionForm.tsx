import {
  aliasKey,
  type AliasMode,
} from "../../../../packages/shared/payee-matching";
import {
  HistoryChoices,
  useHistorySelection,
  RememberName,
  linkNames,
  withAliases,
} from "../../../../packages/shared/PayeeAliases";
import { previewPayee } from "../server/categorization";
import { canTransact } from "../../../../packages/shared/account-kinds";
import {
  WalkthroughGuide,
  useWalkthrough,
} from "../../../../packages/shared/Walkthrough";
import { TagPills } from "../../../../packages/shared/TagInput";
import { useMemo, useState } from "react";
import {
  AccountPicker,
  CategoryPicker,
  PayeePicker,
  RecordPicker,
  CurrencyPicker,
} from "./Pickers";
import {
  type Creation,
  TransactionCreate,
  newAddition,
} from "./TransactionCreate";
import {
  type Addition,
  withAdditions,
  validateAddition,
  selectedAdditions,
} from "./transaction-additions";
import "./transaction-form.css";
import {
  X,
  Copy,
  ArrowUpRight,
  ArrowDownLeft,
  ArrowLeftRight,
  Link2,
  Unlink,
  Undo2,
  Split,
  Trash2,
  CalendarCheck,
  ReceiptText,
  Plus,
  ChevronDown,
  SlidersHorizontal,
} from "lucide-react";
import type { Transaction, Bill } from "../model";
import { useBudget } from "./workspace";
import {
  active,
  inputFor,
  amountFor,
  calendarDate,
  money,
  transactionLabel,
} from "./format";
import {
  type Draft,
  paymentMatches,
  splitBalance,
  transactionAction,
} from "./edits";
import { Dialog } from "./shared";
import { canLinkTransfer, originalTransferEntry } from "../transfers";
import { SplitTransfer, SplitDetails } from "./SplitTransfer";
import { TransferFields, transferDetails } from "./TransferFields";
import { ledgerIndex } from "./ledger-amount";
import { TransferPicker } from "./TransferPicker";

import { annotate, parseTags } from "../server/categorization";
import { plannedAmount } from "../planned-postings";
import { CategoryIcon } from "./CategoryIcon";
import { TagField, tone } from "./LedgerFields";

const types = [
  ["expense", "Expense", ArrowUpRight],
  ["income", "Income", ArrowDownLeft],
  ["transfer", "Transfer", ArrowLeftRight],
  ["refund", "Refund", Undo2],
] as const;
type FormProps = {
  initialDate?: string;
  initialAccount?: string;
  prefill?: Transaction;
  transaction?: Transaction;
  scheduled?: { bill: Bill; date: string; occurrence: string };
};
export function TransactionForm({
  initialDate,
  initialAccount,
  transaction: t,
  scheduled,
  prefill,
}: FormProps) {
  const tour = useWalkthrough();
  const {
    data,
    save,
    edit,
    close,
    today,
    day,
    result,
    session,
    household,
    open,
  } = useBudget();
  const bill = scheduled?.bill;
  // Display withdrawals first, but keep the clicked entry as the anchor for Change match.
  const [partner] = useState(() =>
    t?.transferId ? ledgerIndex(data).pairs.get(t.id) : undefined,
  );
  const pair =
    edit && t && partner
      ? t.amount < 0
        ? [t, partner]
        : [partner, t]
      : undefined;
  const [initialDetails] = useState(() => pair?.map(transferDetails) ?? []);
  const [details, setDetails] = useState(initialDetails);
  const detailsChanged =
    details !== initialDetails &&
    JSON.stringify(details) !== JSON.stringify(initialDetails);
  const seed = pair?.[0] ?? t ?? prefill;
  const key = household.id + ":" + session.userId;
  const [showAll] = useState(
    () => localStorage.getItem("budget-fields:" + key) === "",
  );
  const [tags, setTags] = useState(seed?.tags?.join(", ") ?? "");
  const [info, patch] = useState<Partial<Transaction>>(() => ({
    time: seed?.time,
    location: seed?.location,
    method:
      seed?.method ??
      (!t
        ? localStorage.getItem("budget-payment:" + key) || undefined
        : undefined),
    reference: seed?.reference,
    url: seed?.url,
    groupId: seed?.groupId,
    excluded: seed?.excluded,
    originalCurrency: seed?.originalCurrency,
    refundOf: t?.refundOf,
    refundSplit: t?.refundSplit,
  }));
  const [foreign, convert] = useState(() => {
    try {
      return seed?.originalCurrency && seed.originalAmount
        ? inputFor(Math.abs(seed.originalAmount), seed.originalCurrency)
        : "";
    } catch {
      return "";
    }
  });
  const [received, receive] = useState("");
  const [funding, fund] = useState<{ accountId: string; value: string }[]>([]);
  const [template, nameTemplate] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => {
    const current = seed?.amount ?? bill?.amount;
    const accountId =
      seed?.accountId ??
      bill?.accountId ??
      initialAccount ??
      active(data.accounts)
        .filter(canTransact)
        .find((a) => a.id === localStorage.getItem("budget-default:" + key))
        ?.id ??
      active(data.accounts).filter(canTransact)[0]?.id ??
      "";
    const unit =
      data.accounts.find((a) => a.id === accountId)?.currency ??
      data.settings.currency;
    const occurrence = t?.occurrence ?? scheduled?.occurrence;
    return {
      current: t,
      id: t?.id ?? crypto.randomUUID(),
      accountId,
      type: seed
        ? seed.type === "expense" && seed.amount > 0
          ? "refund"
          : seed.type
        : bill?.toAccountId
          ? "transfer"
          : bill && bill.amount > 0
            ? "income"
            : "expense",
      date:
        pair?.[0].date ??
        t?.date ??
        scheduled?.date ??
        initialDate ??
        (today >= result.period.start && today < result.period.end
          ? today
          : day),
      to: pair?.[1].accountId ?? bill?.toAccountId ?? "",
      value: current ? inputFor(Math.abs(current), unit) : "",
      categoryId: seed?.categoryId ?? bill?.categoryId ?? "",
      pending: seed?.pending ?? false,
      payee: seed?.payee ?? bill?.name ?? "",
      note: seed?.note ?? "",
      parts:
        seed?.splits?.map((s) => ({
          categoryId: s.categoryId,
          value: inputFor(Math.abs(s.amount), unit),
          tags: s.tags?.join(", "),
          note: s.note,
        })) ?? [],
      occurrence: data.bills.some((b) => occurrence?.startsWith(b.id + ":"))
        ? occurrence
        : undefined,
    };
  });
  const [allocating, setAllocating] = useState(false);
  const [matching, setMatching] = useState(false);
  const [original] = useState(() => ({
    draft,
    info,
    foreign,
    tags,
    revision: data.revision,
  }));
  const canLink = useMemo(
    () => !!t && !t.transferId && edit && canLinkTransfer(data, t.id),
    [data, t, edit],
  );
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  const source = data.accounts.find((a) => a.id === draft.accountId);
  const currency = source?.currency ?? data.settings.currency;
  const bank = !!t && (t.source === "simplefin" || !!t.providerId);
  const locked = bank || !!t?.paymentId || !!t?.transferId;
  const destination = data.accounts.find((a) => a.id === draft.to);
  const cross = destination && destination.currency !== currency;
  const refunds = useMemo(() => {
    if (draft.type !== "refund") return [];
    const refunded = new Map<string, number>();
    for (const r of data.transactions) {
      if (!r.refundOf || r.id === draft.id) continue;
      const id = r.refundOf + ":" + (r.refundSplit ?? "");
      refunded.set(id, (refunded.get(id) ?? 0) + r.amount);
    }
    const accounts = new Set(
      data.accounts.filter((a) => a.currency === currency).map((a) => a.id),
    );
    return data.transactions
      .flatMap((row) => {
        if (
          row.id === draft.id ||
          row.type !== "expense" ||
          row.amount >= 0 ||
          !accounts.has(row.accountId)
        )
          return [];
        return (row.splits?.length ? row.splits : [row])
          .map((part, i) => {
            const split = row.splits?.length ? i : undefined;
            const id = row.id + ":" + (split ?? "");
            const remaining = Math.abs(part.amount) - (refunded.get(id) ?? 0);
            return { row, split, remaining, category: part.categoryId, id };
          })
          .filter((o) => o.remaining > 0);
      })
      .sort((a, b) => b.row.date.localeCompare(a.row.date));
  }, [data, draft.id, draft.type, currency]);
  const linked = refunds.find(
    (r) => r.row.id === info.refundOf && r.split === info.refundSplit,
  );
  const [creating, create] = useState<Creation>();
  const [returnTo, setReturnTo] = useState<Creation>();
  const [additions, stage] = useState<Addition[]>([]);
  const catalog = useMemo(
    () => withAdditions(data, additions),
    [data, additions],
  );
  const [remember, setRemember] = useState(false);
  const [mode, setMode] = useState<AliasMode>("contains");

  const [payeeId] = useState(() => crypto.randomUUID());
  const renamed = draft.payee.trim();
  const raw = t?.rawPayee || t?.payee || "";
  const target = catalog.payees?.find(
    (p) => aliasKey(p.name) === aliasKey(renamed),
  );
  const offer =
    !!t &&
    !t.transferId &&
    renamed.length > 0 &&
    renamed.length <= 100 &&
    !!raw &&
    aliasKey(renamed) !== aliasKey(t.payee) &&
    aliasKey(raw) !== aliasKey(renamed) &&
    !catalog.payees?.some(
      (p) =>
        aliasKey(p.name) === aliasKey(raw) ||
        p.aliases.some((a) => aliasKey(a) === aliasKey(raw)),
    );
  const remembered = useMemo(() => {
    if (!offer || !remember) return;
    const p = target ?? { id: payeeId, name: renamed, aliases: [] };
    const rows = linkNames(p, [raw]);
    rows[0].mode = mode;
    return withAliases(p, rows);
  }, [offer, remember, renamed, raw, mode, target, payeeId]);
  const matchesToRename = useMemo(
    () =>
      remembered
        ? previewPayee(data, remembered)
            .filter((m) => m.before.id !== t?.id)
            .map(({ before, after }) => ({
              id: before.id,
              date: before.date,
              detail: before.type === "transfer" ? "Transfer" : undefined,
              before: before.payee,
              after: after.payee,
            }))
        : [],
    [data, remembered, t?.id],
  );
  const selectionFor = useHistorySelection(5000);
  const { ids, pick: selectHistory } = selectionFor(matchesToRename);
  const selected = selectedAdditions(additions, draft).filter(
    (a) => a.kind !== "payee" || !remembered,
  );
  if (remembered) selected.push({ kind: "payee", value: remembered, ids });
  const transactionValue = (entry: Transaction): Transaction => {
    if (foreign && !info.originalCurrency)
      throw Error("Enter the original currency.");
    return {
      ...entry,
      ...info,
      tags: parseTags(tags),
      refundOf: linked?.row.id,
      refundSplit: linked?.split,
      originalAmount: info.originalCurrency
        ? amountFor(foreign, info.originalCurrency)
        : undefined,
    };
  };
  const submit = async () => {
    if (t?.transferId) {
      if (stale || !origin || !detailsChanged) return false;
      return save({
        kind: "editTransfer",
        transferId: t.transferId,
        rows: details,
      });
    }
    const action = transactionAction({ ...draft, currency });
    if (action.kind === "transfer")
      return save({
        ...action,
        ...(destination &&
          cross && { toAmount: amountFor(received, destination.currency) }),
      });
    if (action.kind !== "transaction")
      throw Error("Choose a transaction type.");
    const value = transactionValue(action.value);
    if (t && transfer && destination && canLink) {
      if (stale) throw Error("Reopen this transfer before linking.");
      if (value.pending) throw Error("Wait for this transfer to post.");
      if (!source) throw Error("Choose an account first.");
      const other = {
        id: crypto.randomUUID(),
        accountId: destination.id,
        date: value.date,
        type: "transfer" as const,
        payee: (value.amount < 0 ? "From " : "To ") + source.name,
        amount: cross
          ? (value.amount < 0 ? 1 : -1) *
            amountFor(received, destination.currency)
          : -value.amount,
      };
      return save([
        ...selected,
        // Save draft metadata before pairing, but let linkTransfer capture
        // the existing classification as the before-image for Unlink.
        ...(changed
          ? [
              {
                kind: "transaction" as const,
                value: { ...value, type: t.type, categoryId: t.categoryId },
              },
            ]
          : []),
        { kind: "transaction", value: other },
        { kind: "linkTransfer", left: t.id, right: other.id },
      ]);
    }
    if (template.trim())
      return save([
        ...selected,
        {
          kind: "template",
          value: { id: crypto.randomUUID(), name: template, entry: value },
        },
        { kind: "transaction", value },
      ]);
    if (draft.type === "expense" && funding.length && !t) {
      const payments = funding.map((p) => ({
        accountId: p.accountId,
        amount: amountFor(p.value, currency),
      }));
      const amount =
        Math.abs(value.amount) - payments.reduce((sum, p) => sum + p.amount, 0);
      if (amount <= 0)
        throw Error("Leave a positive amount for the first account.");
      return save([
        ...selected,
        {
          kind: "fundPayment",
          value,
          payments: [{ accountId: draft.accountId, amount }, ...payments],
        },
      ]);
    }
    await save([...selected, { kind: "transaction", value }]);
  };
  const transfer = draft.type === "transfer";
  const split =
    !transfer && draft.parts.length ? splitBalance(draft, currency) : null;
  const matches = useMemo(
    () =>
      paymentMatches(
        data,
        draft.accountId,
        draft.date,
        t?.occurrence ?? scheduled?.occurrence ?? draft.occurrence,
      ).filter(
        (m) =>
          m.occurrence === draft.occurrence ||
          (transfer
            ? m.bill.toAccountId && m.bill.toAccountId === draft.to
            : !m.bill.toAccountId &&
              (draft.type === "income") === m.bill.amount > 0),
      ),
    [
      data,
      t?.occurrence,
      scheduled?.occurrence,
      draft.accountId,
      draft.date,
      draft.occurrence,
      transfer,
      draft.to,
      draft.type,
    ],
  );
  const sample: Transaction = {
    id: "",
    payee: draft.payee,
    amount: 0,
    type: draft.type === "refund" ? "expense" : draft.type,
    date: draft.date,
    accountId: draft.accountId,
    note: draft.note,
    source: "manual",
  };
  try {
    sample.amount =
      amountFor(draft.value, currency) * (draft.type === "expense" ? -1 : 1);
  } catch {
    /* incomplete entry */
  }
  if (!t) annotate(catalog, sample);
  const category = active(catalog.categories).find(
    (c) => c.id === sample.categoryId,
  );
  const updatePart = (index: number, change: Partial<Draft["parts"][number]>) =>
    set({
      parts: draft.parts.map((part, i) =>
        i === index ? { ...part, ...change } : part,
      ),
    });
  const label = t?.transferId ? "transfer" : "transaction";
  const canMatch = !funding.length && !!matches.length;
  const showEntryFields = !pair && (!transfer || !!t);
  const canTemplate = !transfer && !linked && !funding.length;
  const detailSummary = [
    info.method,
    info.time,
    info.location,
    info.reference,
    info.groupId,
    info.url && "Link",
    info.originalCurrency,
    template && "Template",
    funding.length && "Multiple accounts",
  ]
    .filter(Boolean)
    .join(" · ");
  const chooseType = (type: Draft["type"]) => {
    if (type === draft.type) return;
    fund([]);
    nameTemplate("");
    patch({ ...info, refundOf: undefined, refundSplit: undefined });
    set({ type, parts: [], categoryId: "", occurrence: undefined, to: "" });
  };
  const typeSelector = (
    <div className="entry-types" role="group" aria-label="Type">
      {types.map(([id, name, Icon]) => (
        <button
          key={id}
          type="button"
          data-kind={id}
          disabled={
            (!!t?.transferId && id !== "transfer") ||
            !!t?.paymentId ||
            (bank &&
              (id === "expense"
                ? t!.amount > 0
                : id !== "transfer" && t!.amount < 0))
          }
          aria-pressed={id === draft.type}
          onClick={() => chooseType(id)}
        >
          <Icon aria-hidden="true" />
          {name}
        </button>
      ))}
    </div>
  );
  const schedule = (
    <label>
      Match scheduled item
      <RecordPicker
        label="Match scheduled item"
        empty="No match"
        value={draft.occurrence ?? ""}
        onChange={(occurrence) => set({ occurrence: occurrence || undefined })}
        options={matches.map(({ bill, date, occurrence }) => {
          const category = data.categories.find(
            (c) => c.id === bill.categoryId,
          );
          const amount = Math.abs(plannedAmount(bill, date));
          return {
            value: occurrence,
            label: bill.name,
            detail: money(amount, currency),
            subtitle: [
              calendarDate(date, true),
              category?.name ??
                (bill.toAccountId
                  ? destination?.name
                  : bill.amount > 0
                    ? "Income"
                    : "Expense"),
            ].join(" · "),
            keywords: [date, source?.name, inputFor(amount, currency)].join(
              " ",
            ),
            icon: category ? (
              <CategoryIcon
                category={category}
                categories={data.categories}
                day={date}
              />
            ) : (
              <CalendarCheck />
            ),
          };
        })}
      />
    </label>
  );
  const stale = original.revision !== data.revision;
  const remove = t && (
    <button
      className="negative"
      aria-label={"Delete " + label}
      title={"Delete " + label}
      type="button"
      disabled={!!pair && stale}
      onClick={() => setDeleting(true)}
    >
      <Trash2 />
      <span>Delete {label}</span>
    </button>
  );
  const origin = useMemo(
    () => t && partner && originalTransferEntry(data, t),
    [data, t, partner],
  );
  // Selecting Transfer in the editor is a shortcut to pairing. Keep the
  // original category for Unlink and never discard unrelated draft edits.
  const expected =
    transfer && original.draft.type !== "transfer"
      ? {
          ...original.draft,
          type: "transfer",
          parts: [],
          categoryId: "",
          occurrence: undefined,
        }
      : original.draft;
  const changed =
    canLink &&
    (JSON.stringify({
      ...draft,
      to: original.draft.to,
      value: draft.value || original.draft.value,
    }) !== JSON.stringify(expected) ||
      JSON.stringify(info) !== JSON.stringify(original.info) ||
      tags !== original.tags ||
      foreign !== original.foreign ||
      !!template ||
      !!additions.length);
  const incoming = !pair && !!t && t.amount > 0;
  const targetLabel = incoming ? "From account" : "To account";
  const accountLabel = transfer
    ? incoming
      ? "To account"
      : "From account"
    : "Account";
  function linkDisabledReason() {
    if (stale) return "Reopen this transaction to see the latest matches.";
    if (!edit) return "You need edit access to link transactions.";
    if (t?.pending) return "You can link this transaction once it posts.";
    if (t?.splits?.length) return "Remove the split before linking.";
    if (t?.transferId)
      return "The other side is missing. Check the original transfer.";
    if (t && !canLink) return "This entry is reserved and can’t be paired.";
    if (!t && (draft.occurrence || scheduled))
      return "Scheduled transfers create both entries.";
    if (changed) return "Save your changes before linking.";
    if (!source) return "Choose an account first.";
    if (!draft.date) return "Choose a date first.";
    if (!t && draft.value.trim() && !sample.amount)
      return "Enter a positive amount or leave it blank.";
    return "";
  }
  const reason = linkDisabledReason();
  if (t?.transferOrigin?.allocated)
    return <SplitDetails entry={t} stale={stale} />;
  const splitSource = () => {
    if (t) return t;
    if (
      reason ||
      !sample.amount ||
      draft.pending ||
      draft.parts.length ||
      draft.type === "refund" ||
      funding.length ||
      template.trim()
    )
      return;
    if (transfer)
      return {
        id: draft.id,
        accountId: draft.accountId,
        date: draft.date,
        type: "transfer" as const,
        payee: "Withdrawal",
        amount: -sample.amount,
      };
    try {
      const action = transactionAction({ ...draft, currency });
      if (action.kind === "transaction") return transactionValue(action.value);
    } catch {
      /* Wait until all draft fields are valid. */
    }
  };
  const entry = splitSource();
  if (allocating && entry)
    return (
      <SplitTransfer
        source={entry}
        added={
          t ? undefined : [...selected, { kind: "transaction", value: entry }]
        }
        back={() => setAllocating(false)}
      />
    );
  const splitButton = (
    <button
      type="button"
      className="secondary transfer-link"
      disabled={!!reason || !entry}
      onClick={() => setAllocating(true)}
    >
      <Link2 aria-hidden="true" /> Split and link
    </button>
  );
  const linkButton = (
    <>
      <button
        type="button"
        className="secondary transfer-link"
        disabled={!!reason}
        onClick={() => setMatching(true)}
      >
        <Link2 aria-hidden="true" /> Link the other side
      </button>
      {splitButton}
      {reason && <small>{reason}</small>}
    </>
  );
  if (matching)
    return (
      <TransferPicker
        entry={
          t ?? {
            id: draft.id,
            type: "transfer",
            accountId: draft.accountId,
            date: draft.date,
            payee: "New withdrawal",
            amount: -sample.amount,
          }
        }
        adding={!t}
        partner={partner}
        back={() => setMatching(false)}
      />
    );
  if (edit && t && partner && origin && unlinking)
    return (
      <Dialog
        title="Unlink this transfer?"
        action="Unlink transfer"
        saveDisabled={stale}
        close={close}
        onSave={() =>
          save({ kind: "unlinkTransfer", left: t.id, right: partner.id })
        }
      >
        <p>
          {t.payee} · {partner.payee}
        </p>
        <p>
          Both entries stay in their accounts and return to their original
          types.
        </p>
      </Dialog>
    );
  if (t && deleting)
    return (
      <Dialog
        title={"Delete " + label}
        action={"Delete " + label}
        danger
        saveDisabled={!!pair && stale}
        close={close}
        onSave={() => save({ kind: "delete", entity: "transaction", id: t.id })}
      >
        <p>
          Move {t.payee} to trash for{" "}
          {money(
            t.amount,
            ledgerIndex(data).accounts.get(t.accountId)?.currency ?? currency,
          )}
          ? {t.transferId && "This removes both sides of the transfer."}
          {t.paymentId &&
            "This removes all payment accounts for this purchase."}{" "}
          Budget will recalculate affected periods.
        </p>
      </Dialog>
    );
  if (t && (!edit || (t.transferId && !partner)))
    return (
      <Dialog title={t.payee} close={close}>
        <p>
          {calendarDate(t.date, true)} · {source?.name}
        </p>
        <h2 className={tone(t)}>{money(t.amount, currency)}</h2>
        <p>
          {transactionLabel(t, data.categories)}
          {t.pending ? " · Pending" : ""}
        </p>
        {t.splits?.map((s, i) => (
          <p key={i}>
            {data.categories.find((c) => c.id === s.categoryId)?.name} ·{" "}
            {money(s.amount, currency)}
          </p>
        ))}
        {t.note && <p>{t.note}</p>}
        <TagPills value={t.tags ?? []} />
        <p>
          {[
            t.time,
            t.method,
            t.location,
            t.reference,
            t.groupId,
            t.excluded && "Excluded",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {t.url && /^https?:\/\//i.test(t.url) && (
          <a href={t.url} target="_blank" rel="noopener noreferrer">
            Open link
          </a>
        )}
        {transfer && !partner && linkButton}
        {partner && (
          <p>
            <strong>Other side</strong>
            <br />
            {partner.payee} ·{" "}
            {data.accounts.find((a) => a.id === partner.accountId)?.name} ·{" "}
            {calendarDate(partner.date, true)} ·{" "}
            {money(
              partner.amount,
              data.accounts.find((a) => a.id === partner.accountId)!.currency,
            )}
          </p>
        )}
        {partner && !origin && (
          <p className="muted">This pair can’t be unlinked safely.</p>
        )}
        {origin && (
          <>
            <p>
              {origin.automatic ? "Linked automatically" : "Linked manually"}
            </p>
            {stale && (
              <p role="alert">
                Reopen the transaction to see its latest match.
              </p>
            )}
          </>
        )}
        {edit && remove}
      </Dialog>
    );
  if (!edit) return null;
  function backToEntry() {
    setReturnTo(creating);
    create(undefined);
  }
  async function addChoice() {
    if (!creating) return false;
    const addition = newAddition(creating);
    validateAddition(catalog, addition);
    stage((items) => [...items, addition]);
    if (addition.kind === "payee") set({ payee: addition.value.name });
    else if (creating.split !== undefined)
      updatePart(creating.split, { categoryId: addition.value.id });
    else set({ categoryId: addition.value.id });
    backToEntry();
    return false;
  }
  return (
    <Dialog
      wide={!transfer || !!t}
      title={t ? "Edit transaction" : "Add transaction"}
      step={creating?.kind}
      saveDisabled={
        pair
          ? stale || !origin || !detailsChanged
          : !creating && !!split && !split.valid
      }
      action={
        transfer && t && destination && canLink
          ? "Add and link"
          : creating
            ? "Use " + creating.kind
            : t
              ? "Save transaction"
              : "Add transaction"
      }
      secondaryActions={
        !creating &&
        t && (
          <>
            {!pair && (
              <button
                type="button"
                aria-label="Duplicate transaction"
                title="Duplicate transaction"
                onClick={() =>
                  open(
                    <TransactionForm key={crypto.randomUUID()} prefill={t} />,
                  )
                }
              >
                <Copy />
                <span>Duplicate</span>
              </button>
            )}
            {remove}
          </>
        )
      }
      close={creating ? backToEntry : close}
      onSave={
        creating
          ? addChoice
          : async () => {
              const saved = await submit();
              if (saved !== false && !t) tour.complete("transaction");
              return saved;
            }
      }
    >
      {!t && (
        <WalkthroughGuide
          dialog
          onlyFor="transaction"
          detail={
            creating
              ? "This choice stays with the entry until you save the transaction."
              : "Choose the account you used, enter the amount and payee, then check the date."
          }
        />
      )}
      {bank && !pair && (
        <p className="muted">The bank controls the amount, date and account.</p>
      )}
      {t?.paymentId && (
        <p>
          Part of a purchase paid from{" "}
          {data.transactions
            .filter((row) => row.paymentId === t.paymentId)
            .map(
              (row) =>
                data.accounts.find((a) => a.id === row.accountId)?.name +
                " " +
                money(row.amount, currency),
            )
            .join(", ")}
          .
        </p>
      )}
      {t?.review && !pair && (
        <p className="muted">
          Possible duplicate. Save to confirm this transaction or delete it.
        </p>
      )}
      <div className={transfer && !t ? "entry-transfer" : "entry-form"}>
        <fieldset className="stack entry-primary" disabled={!!creating}>
          {typeSelector}
          <div className="pair transaction-start">
            <label>
              Amount ({currency})
              <input
                data-walkthrough={
                  !t && !draft.value ? "transaction" : undefined
                }
                data-focus={returnTo ? undefined : true}
                required
                disabled={locked}
                inputMode="decimal"
                placeholder="0.00"
                className={
                  transfer
                    ? ""
                    : draft.type === "expense"
                      ? "negative"
                      : "positive"
                }
                value={draft.value}
                onChange={(e) => set({ value: e.target.value })}
              />
            </label>
            <label>
              Date
              <input
                required
                disabled={locked}
                type="date"
                value={draft.date}
                onChange={(e) => set({ date: e.target.value })}
              />
            </label>
          </div>
          <label>
            {accountLabel}
            <AccountPicker
              label={accountLabel}
              required
              disabled={locked}
              value={draft.accountId}
              include={draft.accountId}
              onChange={(accountId) => {
                receive("");
                fund([]);
                patch({ ...info, refundOf: undefined, refundSplit: undefined });
                set({ accountId, to: "", occurrence: undefined });
              }}
            />
          </label>
          {source && draft.date && draft.date < source.date && (
            <p className="muted">
              Budget uses older posted transactions to estimate past balances.
              The recorded balance stays the same.
            </p>
          )}
          {transfer ? (
            <div className="transfer-destination">
              {(!t || canLink || pair) && (
                <label>
                  {targetLabel}
                  <AccountPicker
                    label={targetLabel}
                    required={!t}
                    disabled={!!pair}
                    include={draft.to}
                    value={draft.to}
                    onChange={(to) => {
                      receive("");
                      set({ to, occurrence: undefined });
                    }}
                    except={pair ? undefined : draft.accountId}
                    crossCurrency
                    empty={t ? "Leave unlinked" : "Choose account"}
                  />
                </label>
              )}
              {(!t || canLink) && (
                <>
                  {destination && cross && (
                    <label>
                      {incoming ? "Amount sent" : "Amount received"} (
                      {destination.currency})
                      <input
                        required
                        inputMode="decimal"
                        value={received}
                        onChange={(e) => receive(e.target.value)}
                      />
                    </label>
                  )}
                  {t && destination && (
                    <small>
                      Add a new {incoming ? "withdrawal" : "deposit"} in{" "}
                      {destination.name}.
                    </small>
                  )}
                  <span className="transfer-or">or</span>
                </>
              )}
              {pair && destination ? (
                <>
                  <div className="pair transaction-start">
                    <label>
                      Amount received ({destination.currency})
                      <input
                        disabled
                        value={inputFor(pair[1].amount, destination.currency)}
                      />
                    </label>
                    <label>
                      Date received
                      <input type="date" disabled value={pair[1].date} />
                    </label>
                  </div>
                  {stale ? (
                    <small role="alert">
                      Reopen the transaction to see its latest match.
                    </small>
                  ) : origin ? (
                    <>
                      <small className="transfer-status">
                        <Link2 aria-hidden="true" />
                        {origin.automatic
                          ? "Linked automatically"
                          : "Linked manually"}
                      </small>
                      <div className="transfer-actions">
                        <button
                          type="button"
                          className="secondary"
                          disabled={detailsChanged}
                          onClick={() => setMatching(true)}
                        >
                          Change match
                        </button>
                        <button
                          type="button"
                          className="secondary transfer-link"
                          disabled={detailsChanged}
                          onClick={() => setUnlinking(true)}
                        >
                          <Unlink aria-hidden="true" /> Unlink transfer
                        </button>
                      </div>
                      {detailsChanged && (
                        <small>
                          Save your edits before changing or unlinking this
                          match.
                        </small>
                      )}
                    </>
                  ) : (
                    <small>This pair can’t be unlinked safely.</small>
                  )}
                </>
              ) : (
                linkButton
              )}
            </div>
          ) : canLink ? (
            linkButton
          ) : (
            !t && entry && splitButton
          )}
          {showEntryFields && (
            <>
              <label
                data-walkthrough={
                  !t && draft.value && !draft.payee ? "transaction" : undefined
                }
              >
                Payee
                <PayeePicker
                  label="Payee"
                  data-focus={returnTo?.kind === "payee" || undefined}
                  maxLength={500}
                  required
                  value={draft.payee}
                  onChange={(payee) => {
                    set({ payee });
                    setRemember(false);
                    selectHistory(undefined);
                  }}
                  payees={catalog.payees}
                  onCreate={
                    transfer
                      ? undefined
                      : (query) => create({ kind: "payee", query })
                  }
                />
              </label>
              {offer && (
                <RememberName
                  raw={raw}
                  name={renamed}
                  enabled={remember}
                  onChange={(value) => {
                    setRemember(value);
                  }}
                  mode={mode}
                  setMode={(value) => {
                    setMode(value);
                  }}
                />
              )}
              {remembered && (
                <HistoryChoices
                  rows={matchesToRename}
                  selected={ids}
                  change={selectHistory}
                  limit={5000}
                />
              )}
              {draft.type === "refund" && (
                <label>
                  Original purchase
                  <RecordPicker
                    label="Original purchase"
                    empty="Unlinked refund"
                    value={linked?.id ?? ""}
                    options={refunds.map((o) => {
                      const category = data.categories.find(
                        (c) => c.id === o.category,
                      );
                      const account = data.accounts.find(
                        (a) => a.id === o.row.accountId,
                      );
                      return {
                        value: o.id,
                        label: o.row.payee,
                        detail: money(o.remaining, currency) + " left",
                        subtitle: [
                          calendarDate(o.row.date, true),
                          category?.name ?? "Uncategorized",
                          account?.name,
                          o.split === undefined ? "" : "Split " + (o.split + 1),
                        ]
                          .filter(Boolean)
                          .join(" · "),
                        keywords: [
                          o.row.date,
                          inputFor(o.remaining, currency),
                          inputFor(Math.abs(o.row.amount), currency),
                        ].join(" "),
                        icon: category ? (
                          <CategoryIcon
                            category={category}
                            categories={data.categories}
                            day={o.row.date}
                          />
                        ) : (
                          <ReceiptText />
                        ),
                      };
                    })}
                    onChange={(id) => {
                      const selected = refunds.find((o) => o.id === id);
                      patch({
                        ...info,
                        refundOf: selected?.row.id,
                        refundSplit: selected?.split,
                      });
                      if (selected) {
                        nameTemplate("");
                        set({
                          categoryId: selected.category ?? "",
                          parts: [],
                          payee: draft.payee || selected.row.payee,
                          value:
                            draft.value ||
                            inputFor(selected.remaining, currency),
                        });
                      }
                    }}
                  />
                </label>
              )}
              {transfer ? null : draft.parts.length ? (
                <fieldset className="stack tight">
                  <legend>Split between categories</legend>
                  {split && (
                    <div className="split-balance" role="status">
                      <strong
                        className={
                          split.remaining !== null && split.remaining < 0
                            ? "negative"
                            : ""
                        }
                      >
                        {split.remaining === null
                          ? "Check the amounts"
                          : split.remaining === 0
                            ? split.valid
                              ? "Split matches total"
                              : "Complete each category and amount"
                            : money(Math.abs(split.remaining), currency) +
                              (split.remaining < 0
                                ? " over total"
                                : " left to assign")}
                      </strong>
                      {split.remaining !== null &&
                        split.remaining > 0 &&
                        split.empty >= 0 && (
                          <button
                            type="button"
                            className="quiet"
                            onClick={() =>
                              updatePart(split.empty, {
                                value: inputFor(split.remaining!, currency),
                              })
                            }
                          >
                            Use remaining
                          </button>
                        )}
                    </div>
                  )}
                  {draft.parts.map((part, i) => (
                    <div className="stack tight" key={i}>
                      <div className="split">
                        <CategoryPicker
                          required
                          label={"Category " + (i + 1)}
                          data-focus={
                            (returnTo?.kind === "category" &&
                              returnTo.split === i) ||
                            undefined
                          }
                          empty="Category"
                          value={part.categoryId}
                          day={draft.date || today}
                          categories={active(
                            catalog.categories,
                            part.categoryId,
                          )}
                          onChange={(categoryId) =>
                            updatePart(i, { categoryId })
                          }
                          onCreate={(query) =>
                            create({ kind: "category", query, split: i })
                          }
                        />
                        <input
                          required
                          aria-label={"Amount " + (i + 1)}
                          inputMode="decimal"
                          placeholder="0.00"
                          value={part.value}
                          onChange={(e) =>
                            updatePart(i, { value: e.target.value })
                          }
                        />
                        <button
                          aria-label={"Remove split " + (i + 1)}
                          type="button"
                          onClick={() =>
                            set({
                              parts:
                                draft.parts.length === 2
                                  ? []
                                  : draft.parts.filter((_, n) => n !== i),
                            })
                          }
                        >
                          <X />
                        </button>
                      </div>
                      <details className="split-meta">
                        <summary>Tags and note</summary>
                        <div className="pair">
                          <TagField
                            label={"Split " + (i + 1) + " tags"}
                            value={part.tags ?? ""}
                            onChange={(tags) => updatePart(i, { tags })}
                          />
                          <label>
                            Split {i + 1} note
                            <input
                              value={part.note ?? ""}
                              onChange={(e) =>
                                updatePart(i, { note: e.target.value })
                              }
                            />
                          </label>
                        </div>
                      </details>
                    </div>
                  ))}
                  <div className="row">
                    {draft.parts.length < 30 && (
                      <button
                        className="quiet"
                        type="button"
                        onClick={() =>
                          set({
                            parts: [
                              ...draft.parts,
                              { categoryId: "", value: "" },
                            ],
                          })
                        }
                      >
                        Add split
                      </button>
                    )}
                    <button
                      className="quiet"
                      type="button"
                      onClick={() => set({ parts: [] })}
                    >
                      Use one category
                    </button>
                  </div>
                </fieldset>
              ) : (
                <div className="split-choice">
                  <label>
                    Category
                    <CategoryPicker
                      label="Category"
                      data-focus={
                        (returnTo?.kind === "category" &&
                          returnTo.split === undefined) ||
                        undefined
                      }
                      disabled={!!linked}
                      value={draft.categoryId}
                      day={draft.date || today}
                      suggested={category}
                      categories={active(catalog.categories, draft.categoryId)}
                      empty={
                        category && !t
                          ? "Use rule · " + category.name
                          : "Uncategorized"
                      }
                      onChange={(categoryId) => set({ categoryId })}
                      onCreate={
                        linked
                          ? undefined
                          : (query) => create({ kind: "category", query })
                      }
                    />
                  </label>
                  {!linked && (
                    <button
                      title="Split transaction"
                      aria-label="Split transaction"
                      className="secondary"
                      type="button"
                      onClick={() =>
                        set({
                          parts: [
                            { categoryId: draft.categoryId, value: "" },
                            { categoryId: "", value: "" },
                          ],
                        })
                      }
                    >
                      <Split /> Split
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {!!selected.length && (
            <small role="status">
              {selected.length === 1
                ? "The new " +
                  selected[0].kind +
                  " will be saved with this transaction."
                : selected.length +
                  " new items will be saved with this transaction."}
            </small>
          )}
          {transfer && !t && canMatch && schedule}
        </fieldset>
        {creating && (
          <TransactionCreate
            creation={creating}
            data={catalog}
            day={draft.date || today}
            update={create}
          />
        )}
        {pair && (
          <fieldset className="stack entry-options" disabled={!origin || stale}>
            {pair.map((entry, i) => (
              <TransferFields
                key={entry.id}
                entry={entry}
                value={details[i]}
                onChange={(updated) =>
                  setDetails((rows) =>
                    rows.map((row) => (row.id === updated.id ? updated : row)),
                  )
                }
              />
            ))}
          </fieldset>
        )}
        {showEntryFields && (
          <fieldset
            className="stack entry-options"
            disabled={!!creating}
            hidden={!!creating}
          >
            <label className="entry-note">
              Note
              <textarea
                placeholder="Add a note…"
                rows={2}
                maxLength={4000}
                value={draft.note}
                onChange={(e) => set({ note: e.target.value })}
              />
            </label>

            <TagField value={tags} onChange={setTags} />
            {canMatch && schedule}
            <label
              className="check"
              title="Excluded from spending until posted"
            >
              <input
                type="checkbox"
                disabled={locked}
                checked={draft.pending}
                onChange={(e) => set({ pending: e.target.checked })}
              />
              Pending
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={!!info.excluded}
                onChange={(e) => patch({ ...info, excluded: e.target.checked })}
              />
              Exclude from the budget and spending reports
            </label>
            {t?.rawPayee && <small>Original payee · {t.rawPayee}</small>}
            {t?.ruleFields
              ? Object.entries(t.ruleFields).map(([field, id]) => (
                  <small key={field}>
                    {field === "categoryId" ? "Category" : field} · Rule{" "}
                    {data.rules.find((r) => r.id === id)?.match ||
                      "Custom conditions"}
                  </small>
                ))
              : t?.ruleId && (
                  <small>
                    Matched rule ·{" "}
                    {data.rules.find((r) => r.id === t.ruleId)?.match ||
                      "Custom conditions"}
                  </small>
                )}
          </fieldset>
        )}
        {showEntryFields && !creating && (
          <details className="entry-advanced" open={showAll}>
            <summary>
              <SlidersHorizontal aria-hidden="true" />
              <strong>More details</strong>
              <span>
                {detailSummary || "Payment method, location, currency and more"}
              </span>
              <ChevronDown aria-hidden="true" />
            </summary>
            <div className="entry-fields">
              <div>
                <label>
                  Method
                  <input
                    list="methods"
                    value={info.method ?? ""}
                    onChange={(e) =>
                      patch({ ...info, method: e.target.value || undefined })
                    }
                  />
                </label>
                <datalist id="methods">
                  {["Cash", "Card", "Check", "Bank draft", "Online"].map(
                    (s) => (
                      <option key={s}>{s}</option>
                    ),
                  )}
                </datalist>
              </div>{" "}
              <div>
                <label>
                  Time
                  <input
                    type="time"
                    value={info.time ?? ""}
                    onChange={(e) =>
                      patch({ ...info, time: e.target.value || undefined })
                    }
                  />
                </label>
              </div>{" "}
              <div>
                <label>
                  Location
                  <input
                    value={info.location ?? ""}
                    onChange={(e) =>
                      patch({
                        ...info,
                        location: e.target.value || undefined,
                      })
                    }
                  />
                </label>
              </div>{" "}
              <div>
                <label>
                  Reference
                  <input
                    value={info.reference ?? ""}
                    onChange={(e) =>
                      patch({
                        ...info,
                        reference: e.target.value || undefined,
                      })
                    }
                  />
                </label>
              </div>{" "}
              <div>
                <label>
                  Group
                  <input
                    list="ledger-groups"
                    value={info.groupId ?? ""}
                    onChange={(e) =>
                      patch({ ...info, groupId: e.target.value || undefined })
                    }
                  />
                </label>
                <datalist id="ledger-groups">
                  {[
                    ...new Set(
                      data.transactions.map((t) => t.groupId).filter(Boolean),
                    ),
                  ].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </datalist>
              </div>{" "}
              <div>
                <label>
                  Link
                  <input
                    type="url"
                    value={info.url ?? ""}
                    placeholder="https://"
                    onChange={(e) =>
                      patch({ ...info, url: e.target.value || undefined })
                    }
                  />
                </label>
              </div>{" "}
              <label>
                Original currency
                <CurrencyPicker
                  label="Original currency"
                  empty="None"
                  value={info.originalCurrency ?? ""}
                  onChange={(currency) =>
                    patch({
                      ...info,
                      originalCurrency: currency || undefined,
                    })
                  }
                />
              </label>
              <label>
                Original amount
                <input
                  inputMode="decimal"
                  value={foreign}
                  onChange={(e) => convert(e.target.value)}
                />
              </label>
              {canTemplate && (
                <label>
                  Save as template
                  <input
                    placeholder="Template name"
                    aria-label="Template name"
                    maxLength={100}
                    value={template}
                    onChange={(e) => nameTemplate(e.target.value)}
                  />
                </label>
              )}
            </div>
            <div className="stack tight entry-funding">
              {!t &&
                !scheduled &&
                draft.type === "expense" &&
                !draft.occurrence &&
                !template && (
                  <>
                    {funding.map((item, i) => (
                      <div className="split" key={i}>
                        <AccountPicker
                          label={"Payment account " + (i + 2)}
                          required
                          empty="Choose account"
                          value={item.accountId}
                          except={draft.accountId}
                          onChange={(accountId) =>
                            fund(
                              funding.map((f, j) =>
                                i === j ? { ...f, accountId } : f,
                              ),
                            )
                          }
                        />
                        <input
                          aria-label={"Payment amount " + (i + 2)}
                          required
                          placeholder="0.00"
                          inputMode="decimal"
                          value={item.value}
                          onChange={(e) =>
                            fund(
                              funding.map((f, j) =>
                                i === j ? { ...f, value: e.target.value } : f,
                              ),
                            )
                          }
                        />
                        <button
                          type="button"
                          aria-label="Remove account"
                          onClick={() =>
                            fund(funding.filter((_, j) => j !== i))
                          }
                        >
                          <X />
                        </button>
                      </div>
                    ))}
                    {!!funding.length && (
                      <small>
                        {source?.name} covers the rest of this purchase.
                      </small>
                    )}
                    {active(data.accounts)
                      .filter(canTransact)
                      .filter((a) => a.currency === currency).length >
                      funding.length + 1 && (
                      <button
                        className="quiet"
                        type="button"
                        onClick={() =>
                          fund([...funding, { accountId: "", value: "" }])
                        }
                      >
                        <Plus /> Add payment account
                      </button>
                    )}
                  </>
                )}
            </div>
          </details>
        )}
      </div>
    </Dialog>
  );
}
