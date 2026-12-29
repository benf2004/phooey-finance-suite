import { Select } from "../../../../packages/shared/Select";
import { useWalkthrough } from "../../../../packages/shared/Walkthrough";
import { canTransact } from "../../../../packages/shared/account-kinds";
import { managedSyncNotice } from "../../../../packages/shared/managed-sync";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Data } from "../model";
import {
  CalendarDays,
  CircleCheck,
  CircleAlert,
  ChevronRight,
  Clock3,
  ExternalLink,
  Landmark,
  Link2,
  RefreshCw,
  Search,
  Undo2,
} from "lucide-react";
import { addDays } from "../engine-calendar";
import { bankCurrency } from "../statement-money";
import { supportedCurrency } from "../currency";
import {
  active,
  calendarDate,
  calendarRange,
  describeError,
  money,
} from "./format";
import { ReportDatePicker } from "../../../../packages/shared/ReportDatePicker";
import { Dialog } from "./shared";
import { reportDates } from "./report-range";
import { AccountPicker } from "./Pickers";
import { useBudget } from "./workspace";
import {
  excludedRows,
  householdJobs,
  readCSV,
  type Connection,
  type ImportPreview,
  type Job,
  type Mapping,
} from "./jobs";
import { statementFile } from "./portable";
import {
  previewCSV,
  prepareImport,
  applyImport,
  type Decisions,
} from "../server/import-plan";
import { digest } from "../server/jobs-common";
import {
  SyncDates,
  SyncRangeForm,
  type SyncRange,
} from "../../../../packages/shared/SyncDates";
import "./imports.css";
import "./connections.css";

function useRequests() {
  const { household } = useBudget();
  return useMemo(() => householdJobs(household.id), [household.id]);
}

const jobLabels = {
  queued: "Queued",
  running: "In progress",
  paused: "Paused",
  complete: "Complete",
  failed: "Failed",
  cancelled: "Cancelled",
};
const inProgress = (job: Job) =>
  job.status === "queued" || job.status === "running";
function JobHistory({
  kind,
  watch,
  afterSync,
  connectionError,
}: {
  kind: Job["kind"];
  watch?: string;
  afterSync?: () => Promise<void>;
  connectionError?: string;
}) {
  const api = useRequests();
  const { refresh, owner } = useBudget();
  const [jobs, setJobs] = useState<Job[]>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let previous: Job[] = [];
    async function poll() {
      try {
        const next = await api.list(kind);
        if (!live) return;
        setJobs(next);
        setError("");
        const changed = next.some((job) => {
          const prev = previous.find((j) => j.id === job.id);
          return prev
            ? prev.processed !== job.processed || prev.status !== job.status
            : attempt > 0 ||
                job.id === watch ||
                (job.processed > 0 && inProgress(job));
        });
        previous = next;
        if (changed) {
          await refresh();
          if (live && afterSync && !next.some(inProgress)) await afterSync();
        }
        const active = next.find(inProgress);
        if (live && active) {
          const wait = (active.retryAt ?? 0) * 1000 - Date.now();
          timer = window.setTimeout(
            poll,
            Math.max(document.hidden ? 15000 : 2500, Math.min(wait, 60000)),
          );
        }
      } catch (e) {
        if (live) setError(describeError(e));
      }
    }
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [api, kind, watch, attempt, afterSync, refresh]);
  async function resume(id: string) {
    setPending(id);
    try {
      await api.resume(id);
      await afterSync?.();
      retry((n) => n + 1);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setPending("");
    }
  }
  if (!jobs?.length && !error) {
    if (kind !== "sync") return null;
    return (
      <small role="status">
        {jobs ? "No bank syncs yet." : "Checking sync history…"}
      </small>
    );
  }
  return (
    <>
      {jobs?.length ? (
        <JobRows
          jobs={jobs}
          kind={kind}
          watch={watch}
          connectionError={connectionError}
          pending={pending}
          resume={owner ? resume : undefined}
        />
      ) : null}
      {error && (
        <div className="row">
          <p className="error" role="alert">
            {error}
          </p>
          <button className="quiet" onClick={() => retry((n) => n + 1)}>
            Check progress again
          </button>
        </div>
      )}
    </>
  );
}

function JobRows({
  jobs,
  kind,
  watch,
  connectionError,
  pending,
  resume,
}: {
  jobs: Job[];
  kind: Job["kind"];
  watch?: string;
  connectionError?: string;
  pending?: string;
  resume?: (id: string) => Promise<void>;
}) {
  const visible = jobs.filter(
    (job, i) =>
      !i ||
      job.id === watch ||
      inProgress(job) ||
      job.status === "failed" ||
      job.status === "paused",
  );
  const older = jobs.filter((job) => !visible.includes(job));
  function entry(job: Job) {
    const latest = kind === "sync" && job === jobs[0];
    const batches =
      job.totalBatches && job.totalBatches > 1 ? job.totalBatches : 0;
    const label = kind === "sync" ? "Bank sync" : "CSV import";
    const Icon =
      job.retryAt || inProgress(job)
        ? Clock3
        : job.status === "complete" && !job.error
          ? CircleCheck
          : CircleAlert;
    const status = job.retryAt
      ? "Waiting"
      : kind === "sync" && job.status === "complete" && job.error
        ? "Partial"
        : jobLabels[job.status];
    return (
      <div className="job-row" key={job.id}>
        <div>
          <strong>
            {kind === "sync" && (
              <Icon
                className={
                  Icon === CircleCheck ? "sync-success" : "sync-status"
                }
                aria-hidden
              />
            )}
            {latest ? "Latest sync" : label}
            {(!latest || job.status !== "complete") && " · " + status}
          </strong>
          <small>
            {new Date(job.updated * 1000).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </small>
        </div>
        <div>
          {batches > 0 ? (
            <span>
              {job.completedBatches} of {batches} batches complete ·{" "}
              {job.processed} rows processed
            </span>
          ) : kind === "sync" &&
            job.status === "complete" &&
            job.total === job.processed ? (
            <span>
              {job.processed.toLocaleString()}{" "}
              {job.processed === 1 ? "row" : "rows"}
            </span>
          ) : (
            job.total > 0 && (
              <span>
                {job.processed} of {job.total}{" "}
                {job.total === 1 ? "row" : "rows"} processed
              </span>
            )
          )}
          {(batches > 0 || job.total > 0) && inProgress(job) && (
            <progress
              aria-label={label + " progress"}
              max={batches || job.total}
              value={batches ? job.completedBatches : job.processed}
            />
          )}
        </div>
        {resume && (job.status === "paused" || job.status === "failed") && (
          <button
            className="secondary"
            disabled={!!pending}
            onClick={() => void resume(job.id)}
          >
            {pending === job.id
              ? "Resuming…"
              : "Resume " + (kind === "sync" ? "sync" : "import")}
          </button>
        )}
        {job.retryAt ? (
          <p className="muted">
            {job.error} Budget will retry automatically at{" "}
            {new Date(job.retryAt * 1000).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
            .
          </p>
        ) : (
          job.error &&
          !(latest && job.error === connectionError) && (
            <p className={job.status === "cancelled" ? "muted" : "error"}>
              {job.error}
            </p>
          )
        )}
      </div>
    );
  }
  return (
    <div className="job-history">
      <div aria-live="polite">{visible.map(entry)}</div>
      {older.length > 0 && (
        <details className={kind === "sync" ? "connection-history" : undefined}>
          <summary>
            {kind === "sync" && <ChevronRight aria-hidden />}
            {kind === "sync" ? "Earlier syncs" : "Earlier imports"} (
            {older.length})
          </summary>
          {older.map(entry)}
        </details>
      )}
    </div>
  );
}

type Selection = {
  preview: ImportPreview;
  skip: Set<number>;
  decisions: Decisions;
};
function Review({
  selection,
  choose,
  update,
  currency,
}: {
  selection: Selection;
  choose: (skip: Set<number>, decisions: Decisions) => void;
  update: (skip: Set<number>) => void;
  currency: string;
}) {
  const { data } = useBudget();
  const { preview, skip, decisions } = selection;
  function resolve(
    ids: number[],
    value: "skip" | "both" | "replace" | "merge",
  ) {
    const next = new Set(skip),
      choices = { ...decisions };
    for (const id of ids) {
      if (value === "skip") {
        next.add(id);
        delete choices[id];
      } else {
        next.delete(id);
        choices[id] = value;
      }
    }
    choose(next, choices);
  }
  const [page, setPage] = useState(0);
  const [issues, setIssues] = useState(false);
  const totals = new Map<string, number>();
  for (const row of preview.rows)
    if (!row.error && !skip.has(row.row) && decisions[row.row] !== "merge") {
      totals.set(
        row.accountId,
        (totals.get(row.accountId) ?? 0) +
          row.amount -
          (decisions[row.row] === "replace" ? (row.match?.amount ?? 0) : 0),
      );
    }
  const duplicates = preview.rows.filter((row) => row.duplicate && !row.error);
  const errors = preview.rows.filter((r) => r.error).length;
  const filtered = issues
    ? preview.rows.filter((row) => row.duplicate || row.error)
    : preview.rows;
  const start = page * 25;
  const end = Math.min(start + 25, filtered.length);
  const shown = filtered.slice(start, end);
  const categories = new Map(
    data.categories.map((item) => [item.id, item.name]),
  );
  return (
    <div className="stack">
      <div className="row">
        <strong aria-live="polite">
          {preview.rows.length - skip.size} of {preview.rows.length} selected
        </strong>
        {duplicates.length + errors > 0 && (
          <>
            <span className="muted">
              {duplicates.length} possible{" "}
              {duplicates.length === 1 ? "duplicate" : "duplicates"} · {errors}{" "}
              invalid
            </span>
            <button
              type="button"
              className="quiet"
              aria-pressed={issues}
              onClick={() => {
                setPage(0);
                setIssues(!issues);
              }}
            >
              {issues ? "Show all rows" : "Show issues only"}
            </button>
          </>
        )}
        <button
          type="button"
          className="quiet"
          onClick={() => choose(excludedRows(preview), {})}
        >
          Select new rows
        </button>
        {duplicates.some((r) => r.canReplace && !r.exact) && (
          <button
            type="button"
            className="quiet"
            onClick={() =>
              resolve(
                duplicates
                  .filter((r) => r.canReplace && !r.exact)
                  .map((r) => r.row),
                "merge",
              )
            }
          >
            Merge all eligible
          </button>
        )}
        {duplicates.some((r) => r.canReplace && !r.exact) && (
          <button
            type="button"
            className="quiet"
            onClick={() =>
              resolve(
                duplicates
                  .filter((r) => r.canReplace && !r.exact)
                  .map((r) => r.row),
                "replace",
              )
            }
          >
            Use imported where eligible
          </button>
        )}
        {!!duplicates.length && (
          <button
            className="quiet"
            type="button"
            onClick={() => choose(excludedRows(preview, true), {})}
          >
            Keep both
          </button>
        )}
        <button
          type="button"
          className="quiet"
          onClick={() => update(new Set(preview.rows.map((r) => r.row)))}
        >
          Clear selection
        </button>
      </div>
      {totals.size > 0 && (
        <div className="row" aria-live="polite">
          {[...totals].map(([id, total]) => {
            const account = data.accounts.find((a) => a.id === id);
            return account ? (
              <span key={id}>
                {account.name} ·{" "}
                <strong className={total < 0 ? "csv-out" : "csv-in"}>
                  {money(total, account.currency)}
                </strong>
              </span>
            ) : null;
          })}
        </div>
      )}
      {!!(duplicates.length || errors) && (
        <p className="muted">
          {!!duplicates.length &&
            "Merge keeps the recorded amount and adds missing notes, categories and tags. "}
          {!!errors &&
            "To include invalid rows, correct the file or adjust the columns and preview again."}
        </p>
      )}
      <table className="csv-rows" aria-label="File preview">
        <thead>
          <tr>
            <th>Row</th>
            <th>Transaction</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr
              key={row.row}
              className={skip.has(row.row) ? "csv-skip" : undefined}
            >
              <td>
                <label className="check">
                  <input
                    type="checkbox"
                    aria-label={"Include row " + row.row}
                    checked={!skip.has(row.row)}
                    disabled={!!row.error || row.exact}
                    onChange={(e) => {
                      const next = new Set(skip);
                      if (e.target.checked) next.delete(row.row);
                      else next.add(row.row);
                      update(next);
                    }}
                  />
                  {row.row}
                </label>
              </td>
              <td>
                <strong>{row.payee || "Missing payee"}</strong>
                <small>
                  {row.date ? calendarDate(row.date, true) : "Invalid date"} ·{" "}
                  {data.accounts.find((a) => a.id === row.accountId)?.name} ·{" "}
                  {row.type} ·{" "}
                  {row.categoryId
                    ? categories.get(row.categoryId)
                    : row.amount > 0
                      ? "Income"
                      : "Uncategorized"}
                </small>
                {row.error ? (
                  <span className="error">{row.error}</span>
                ) : (
                  row.duplicate && (
                    <>
                      <span className="csv-warning">{row.reason}</span>
                      {row.match && !row.exact && (
                        <small>
                          Existing · {row.match.date} · {row.match.payee} ·{" "}
                          {money(row.match.amount, row.currency)}
                        </small>
                      )}
                      {!row.exact && (
                        <Select
                          aria-label={"Resolve row " + row.row}
                          value={
                            skip.has(row.row)
                              ? "skip"
                              : (decisions[row.row] ?? "both")
                          }
                          onChange={(choice) =>
                            resolve(
                              [row.row],
                              choice as "skip" | Decisions[number],
                            )
                          }
                          options={[
                            { value: "skip", label: "Keep existing" },
                            { value: "both", label: "Keep both" },
                            ...(row.canReplace
                              ? [
                                  { value: "merge", label: "Merge details" },
                                  { value: "replace", label: "Use imported" },
                                ]
                              : []),
                          ]}
                        />
                      )}
                    </>
                  )
                )}
              </td>
              <td className={row.amount < 0 ? "csv-out" : "csv-in"}>
                {row.amount ? money(row.amount, row.currency || currency) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {filtered.length > 25 && (
        <div className="row">
          <span className="muted" aria-live="polite">
            {start + 1}–{end} of {filtered.length}
          </span>
          <button
            className="secondary"
            type="button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </button>
          <button
            className="secondary"
            type="button"
            disabled={end === filtered.length}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

function CSVForm({
  submitted,
}: {
  submitted: (jobId: string, before?: Data) => void;
}) {
  const { data, demo, replaceDemo, household, notice } = useBudget();
  const api = useRequests();
  const [sheets, setSheets] = useState<
    Awaited<ReturnType<typeof statementFile>>
  >([]);
  const [sheet, setSheet] = useState(0);
  const [profile, setProfile] = useState("");
  const [remember, setRemember] = useState(false);
  async function setSource(source: { read: () => string }) {
    select(undefined);
    setFile(undefined);
    setError("");
    try {
      const parsed = readCSV(source.read());
      if (parsed.text.length > 1_500_000)
        throw Error("Choose up to 1.5 MB of transaction data per import.");
      // Remember column positions only. Never store spreadsheet text or headers.
      const id =
        "phooey-budget-columns-" +
        (await digest(JSON.stringify([household.id, parsed.headers])));
      setProfile(id);
      setRemember(false);
      try {
        const prev = localStorage.getItem(id);
        if (prev) {
          parsed.mapping = JSON.parse(prev);
          setRemember(true);
        }
      } catch {
        /* storage is optional */
      }
      setFile(parsed);
    } catch (e) {
      setError(describeError(e));
    }
  }
  const accounts = active(data.accounts).filter(canTransact);
  const [accountId, setAccount] = useState(accounts[0]?.id ?? "");
  const account = accounts.find((item) => item.id === accountId);
  const [file, setFile] = useState<ReturnType<typeof readCSV>>();
  const [selection, select] = useState<Selection>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const mapping = file?.mapping;
  async function upload(input?: File) {
    setFile(undefined);
    select(undefined);
    setError("");
    setSheets([]);
    setSheet(0);
    if (!input) return;
    setBusy("Reading file…");
    try {
      const options = await statementFile(input);
      if (!options.length)
        throw Error("Select a workbook with at least one sheet.");
      setSheets(options);
      await setSource(options[0]);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy("");
    }
  }
  function configure(changes: Partial<Mapping>) {
    if (file) setFile({ ...file, mapping: { ...file.mapping, ...changes } });
    select(undefined);
    setError("");
  }
  function column(
    field: Exclude<keyof Mapping, "dateFormat" | "invert">,
    label: string,
  ) {
    return (
      <label>
        {label}
        <Select
          required={["date", "payee", "amount"].includes(field)}
          value={mapping?.[field] ?? ""}
          onChange={(choice) =>
            configure({
              [field]: choice === "" ? undefined : Number(choice),
            })
          }
          options={[
            !["date", "payee", "amount"].includes(field) && {
              value: "",
              label: field === "category" ? "Use category rules" : "Ignore",
            },
            ...(file?.headers.map((name, index) => ({
              value: index,
              label: `${index + 1} · ${name || "Unnamed"}`,
            })) ?? []),
          ]}
        />
      </label>
    );
  }
  async function submit() {
    if (!file || !mapping || !account || busy) return;
    setBusy(selection ? "Starting import…" : "Checking rows…");
    setError("");
    try {
      if (selection) {
        if (demo && replaceDemo) {
          const { staged } = await prepareImport(data, {
            text: file.text,
            accountId: account.id,
            mapping,
            skipRows: [...selection.skip],
            decisions: selection.decisions,
            revision: selection.preview.revision,
          });
          const next = structuredClone(data);
          applyImport(next, staged, crypto.randomUUID());
          replaceDemo(next);
          notice("Imported " + staged.length + " sample transactions.");
          submitted("demo", data);
          return;
        }
        const result = await api.submit(
          file.text,
          account.id,
          mapping,
          [...selection.skip],
          selection.decisions,
          selection.preview.revision,
        );
        submitted(result.jobId);
      } else {
        const preview = demo
          ? previewCSV(data, {
              text: file.text,
              accountId: account.id,
              mapping,
            })
          : await api.preview(file.text, account.id, mapping);
        if (!demo)
          try {
            if (remember)
              localStorage.setItem(profile, JSON.stringify(mapping));
            else localStorage.removeItem(profile);
          } catch {
            /* storage is optional */
          }
        select({ preview, skip: excludedRows(preview), decisions: {} });
      }
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy("");
    }
  }
  const count = selection
    ? selection.preview.rows.length - selection.skip.size
    : 0;
  if (!accounts.length)
    return (
      <p className="muted">Add an account before importing transactions.</p>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!selection) void submit();
      }}
    >
      <fieldset className="stack" disabled={!!busy}>
        <div className="pair">
          <label>
            Account
            <AccountPicker
              label="Account"
              value={accountId}
              required
              disabled={!!busy}
              onChange={(id) => {
                setAccount(id);
                select(undefined);
                setError("");
              }}
            />
          </label>
          <label>
            Statement
            <input
              type="file"
              accept=".csv,.xlsx,.ofx,.qfx,.qif,.tsv,text/csv"
              onChange={(e) => void upload(e.target.files?.[0])}
            />
          </label>
        </div>
        {sheets.length > 1 && (
          <label>
            Worksheet
            <Select
              value={sheet}
              onChange={(choice) => {
                const i = Number(choice);
                setSheet(i);
                void setSource(sheets[i]);
              }}
              options={sheets.map((s, i) => ({ value: i, label: s.name }))}
            />
          </label>
        )}
        {!file && (
          <p className="muted">
            CSV, Excel (.xlsx), OFX, QFX, QIF, YNAB Register or Wallet CSV.
            Preview up to 5,000 rows (1.5 MB of data).
          </p>
        )}
        {mapping && !selection && (
          <>
            <div className="csv-columns">
              {column("date", "Date")}
              {column("payee", "Payee")}
              {column("description", "Bank description")}
              {column("amount", "Amount")}
              {column("category", "Category")}
              {column("type", "Type")}
              {column("account", "Account")}
              {column("currency", "Currency")}
              {column("tags", "Tags")}
              {column("notes", "Notes")}
              {column("reference", "Reference")}
              {column("pending", "Pending")}
              <label>
                Date format
                <Select
                  value={mapping.dateFormat}
                  onChange={(choice) =>
                    configure({
                      dateFormat: choice as Mapping["dateFormat"],
                    })
                  }
                  options={[
                    { value: "iso", label: "YYYY-MM-DD" },
                    { value: "mdy", label: "MM/DD/YYYY" },
                    { value: "dmy", label: "DD/MM/YYYY" },
                  ]}
                />
              </label>
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={mapping.invert}
                onChange={(e) => configure({ invert: e.target.checked })}
              />
              Reverse signs if expenses are positive
            </label>
            {!demo && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                Remember these columns on this device
              </label>
            )}
          </>
        )}
        {selection && account && (
          <Review
            selection={selection}
            choose={(skip, decisions) =>
              select({ ...selection, skip, decisions })
            }
            update={(skip) => select({ ...selection, skip })}
            currency={account.currency}
          />
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {file && (
          <div className="row">
            {selection ? (
              <button
                type="button"
                disabled={!count}
                className="primary"
                onClick={() => void submit()}
              >
                {busy ||
                  "Import " +
                    count +
                    " " +
                    (count === 1 ? "transaction" : "transactions")}
              </button>
            ) : (
              <button className="primary" disabled={!account}>
                {busy || "Preview transactions"}
              </button>
            )}
            {selection && (
              <button
                className="secondary"
                type="button"
                onClick={() => select(undefined)}
              >
                Back to columns
              </button>
            )}
          </div>
        )}
      </fieldset>
    </form>
  );
}

export function Imports({ close }: { close: () => void }) {
  const { data, demo, edit, replaceDemo, notice } = useBudget();
  const [undo, record] = useState<Data>();
  const [local, setLocal] = useState(false);
  const [watch, setWatch] = useState("");
  return (
    <section className="budget-import stack" aria-label="Import transactions">
      <div className="row job-heading">
        <h2>Import transactions</h2>
        <button className="quiet" onClick={close}>
          {watch ? "Done" : "Close"}
        </button>
      </div>
      {demo && !local ? (
        <>
          <p className="muted">
            The sample household keeps imports in this tab until you reload it.
            Use example data.
          </p>
          {edit && replaceDemo && (
            <button className="secondary" onClick={() => setLocal(true)}>
              Try a sample file
            </button>
          )}
        </>
      ) : (
        <>
          {!edit ? (
            <p className="muted">Ask an Owner or Editor to import a file.</p>
          ) : (
            !watch && (
              <CSVForm
                submitted={(job, before) => {
                  setWatch(job);
                  record(before);
                }}
              />
            )
          )}
          {!demo && <JobHistory kind="import" watch={watch} />}
          {edit &&
            demo &&
            replaceDemo &&
            undo &&
            undo.revision + 1 === data.revision && (
              <button
                className="quiet"
                onClick={() => {
                  replaceDemo(undo);
                  record(undefined);
                  setWatch("");
                  notice("Sample import undone.");
                }}
              >
                <Undo2 />
                Undo import
              </button>
            )}
          {watch && (
            <div className="row">
              <button className="secondary" onClick={() => setWatch("")}>
                Import another file
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

type LinkRequest = {
  accountIds: string[];
  mapping: Record<string, string>;
  start: string;
  end?: string;
};
function AccountLinks({
  connection,
  busy,
  discover,
  save,
  cancel,
}: {
  connection: Connection;
  busy: boolean;
  discover: () => void;
  save: (request: LinkRequest) => void;
  cancel?: () => void;
}) {
  const { data, today } = useBudget();
  const options = connection.accounts ?? [];
  const previous = connection.selected ?? [];
  const [query, setQuery] = useState("");
  const known = (id: string) => data.accounts.find((a) => a.providerId === id);
  const term = query.trim().toLowerCase();
  const visible = term
    ? options.filter((item) =>
        [item.name, item.institution, item.currency, known(item.id)?.name]
          .join(" ")
          .toLowerCase()
          .includes(term),
      )
    : options;
  const supported = new Set(
    options.filter((a) => bankCurrency(a.currency)).map((a) => a.id),
  );
  const [selected, setSelected] = useState(
    () => new Set(previous.filter((id) => supported.has(id))),
  );
  const [links, setLinks] = useState(
    () =>
      new Map(
        options.map((a) => {
          const current = Object.hasOwn(connection.mappings ?? {}, a.id)
            ? connection.mappings?.[a.id]
            : undefined;
          return [
            a.id,
            known(a.id)?.id ??
              data.accounts.find((item) => item.id === current)?.id ??
              "",
          ];
        }),
      ),
  );
  const [range, setRange] = useState({
    start: connection.firstDay ?? addDays(today, -90),
    end: today,
  });
  const targets = [...selected].map((id) => links.get(id)).filter(Boolean);
  const duplicate = new Set(targets).size !== targets.length;
  const missing = previous.filter((id) => !supported.has(id)).length;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !duplicate)
          save({
            accountIds: [...selected],
            start: selected.size ? range.start : (connection.firstDay ?? today),
            end: selected.size ? range.end : undefined,
            mapping: Object.fromEntries(
              [...selected].map((id) => [id, links.get(id) ?? ""]),
            ),
          });
      }}
    >
      <fieldset
        className="bank-editor"
        disabled={busy}
        aria-label="Choose accounts to share"
      >
        <div className="bank-toolbar">
          {options.length > 6 && (
            <label className="bank-search">
              <Search aria-hidden />
              <input
                type="search"
                aria-label="Search bank accounts"
                placeholder="Search accounts or banks"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
              />
            </label>
          )}
          {!!options.length && (
            <strong role="status">
              {selected.size} of {options.length} selected
            </strong>
          )}
          <button
            className="quiet"
            type="button"
            onClick={discover}
            data-walkthrough={!options.length ? "simplefin" : undefined}
            data-walkthrough-title="Find your bank accounts"
            data-walkthrough-detail="Check that you shared accounts in SimpleFIN Bridge. Then choose Find accounts again to update this list."
          >
            <RefreshCw aria-hidden />
            Find accounts again
          </button>
        </div>
        {!!options.length && (
          <p className="muted">
            Your household can see balances and transactions for selected
            accounts.
          </p>
        )}
        {missing > 0 && (
          <p className="error">
            Some linked accounts are unavailable. Saving stops updates for them.
            Try finding accounts again first.
          </p>
        )}
        {!options.length && (
          <p>
            No accounts found. Check your provider permissions and try again.
          </p>
        )}
        {options.length > 0 && (
          <div
            className="bank-list"
            data-walkthrough={
              !selected.size || duplicate ? "simplefin" : undefined
            }
            data-walkthrough-title="Choose accounts to share"
            data-walkthrough-detail={
              duplicate
                ? "Choose a different Budget account for each bank account before syncing."
                : "Check the accounts to share with your household. Everyone in it can see their balances and transactions."
            }
            role="region"
            aria-label="Bank accounts"
            tabIndex={0}
          >
            <div className="bank-columns" aria-hidden>
              <span>Bank account</span>
              <span>Institution</span>
              <span>Budget account</span>
            </div>
            {!visible.length && (
              <p role="status">
                No matching accounts. Try another name or bank.
              </p>
            )}
            {visible.map((item) => {
              const checked = selected.has(item.id);
              const linked = known(item.id);
              return (
                <div key={item.id} className="bank-link">
                  <label className="bank-source">
                    <input
                      type="checkbox"
                      disabled={!supported.has(item.id)}
                      checked={checked}
                      onChange={(e) => {
                        const next = new Set(selected);
                        if (e.target.checked) next.add(item.id);
                        else next.delete(item.id);
                        setSelected(next);
                      }}
                    />
                    <span>{item.name || "Bank account"}</span>
                    <span className="muted">
                      {[item.institution, item.currency]
                        .filter(Boolean)
                        .join(" · ")}
                      {!supported.has(item.id) && (
                        <span className="negative">
                          {" "}
                          · Unsupported currency
                        </span>
                      )}
                    </span>
                  </label>
                  {checked &&
                    (linked ? (
                      <span className="bank-destination">
                        <Link2 aria-label="Linked to" role="img" />
                        <span>
                          {linked.name}
                          {linked.archived ? " (archived)" : ""}
                        </span>
                      </span>
                    ) : (
                      <label className="bank-mapping">
                        <span>Import into</span>
                        <AccountPicker
                          label={"Import " + item.name + " into"}
                          empty="New account"
                          disabled={busy}
                          value={links.get(item.id) ?? ""}
                          accounts={active(data.accounts)
                            .filter(canTransact)
                            .filter(
                              (a) =>
                                a.currency === item.currency &&
                                supportedCurrency(a.currency, a.precision) &&
                                (!a.providerId || !selected.has(a.providerId)),
                            )}
                          onChange={(id) =>
                            setLinks(new Map(links).set(item.id, id))
                          }
                        />
                      </label>
                    ))}
                </div>
              );
            })}
          </div>
        )}
        {duplicate && (
          <p role="alert" className="error">
            Choose a different destination for each bank account.
          </p>
        )}
        {visible.some((item) => selected.has(item.id) && !known(item.id)) && (
          <small>Choose an existing Budget account to keep its history.</small>
        )}
        <div
          className="bank-footer"
          data-walkthrough={
            selected.size && !duplicate ? "simplefin" : undefined
          }
          data-walkthrough-title="Review and start the sync"
          data-walkthrough-detail="Match each selection above to an existing Budget account or leave New account selected. Check the date range, then choose Save and sync."
        >
          {selected.size > 0 && (
            <SyncDates
              range={range}
              onChange={setRange}
              min="1970-01-03"
              today={today}
              disabled={busy}
            />
          )}
          {(!!selected.size || !!previous.length || cancel) && (
            <div className="row">
              {cancel && (
                <button className="secondary" type="button" onClick={cancel}>
                  Cancel
                </button>
              )}
              {(!!selected.size || !!previous.length) && (
                <button
                  className="primary"
                  disabled={duplicate || !options.length}
                >
                  {busy
                    ? "Updating…"
                    : selected.size
                      ? "Save and sync"
                      : "Pause bank sync"}
                </button>
              )}
            </div>
          )}
        </div>
        {selected.size > 0 && (
          <small>
            Budget imports up to 44 days at a time. If it hits a request limit,
            it resumes automatically.
          </small>
        )}
      </fieldset>
    </form>
  );
}

function BankSchedule({
  hours,
  busy,
  save,
}: {
  hours: number[];
  busy: boolean;
  save: (hours: number[]) => void;
}) {
  const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: "long" })
    .formatToParts()
    .find((part) => part.type === "timeZoneName")?.value;
  const formatter = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
  const options = Array.from({ length: 24 }, (_, hour) => {
    const date = new Date();
    date.setUTCHours(hour, 0, 0, 0);
    return { hour, label: formatter.format(date), order: date.getHours() };
  }).sort((a, b) => a.order - b.order);
  return (
    <div className="bank-schedule" role="group" aria-label="Automatic sync">
      <h3>
        <Clock3 aria-hidden />
        Automatic sync
      </h3>
      <div className="bank-times">
        {hours.map((current, index) => (
          <label key={index}>
            <span>{index ? "Second sync" : "First sync"}</span>
            <Select
              aria-label={index ? "Second sync time" : "First sync time"}
              disabled={busy}
              value={current}
              onChange={(choice) => {
                const hour = Number(choice);
                if (index === 0 && hours[0] === hours[1]) save([hour, hour]);
                else save(hours.map((h, i) => (i === index ? hour : h)));
              }}
              options={[
                index === 1 && { value: hours[0], label: "Once daily" },
                ...options.map(({ hour, label }) =>
                  index === 1 && hour === hours[0]
                    ? null
                    : { value: hour, label },
                ),
              ]}
            />
          </label>
        ))}
      </div>
      <small>{zone}</small>
    </div>
  );
}

const bankLabels: Record<string, string> = {
  selecting: "Choose accounts",
  syncing: "Syncing",
  connected: "Connected",
  attention: "Needs attention",
  paused: "Paused",
};
const syncPresets = {
  week: "Last 7 days",
  month: "Last 30 days",
  current: "This month",
  lastMonth: "Last month",
};

type SyncPeriod = keyof typeof syncPresets | SyncRange;

function syncDates(today: string, period: SyncPeriod): SyncRange {
  if (typeof period !== "string") return period;
  if (period === "lastMonth") return reportDates(today, period);
  return {
    start:
      period === "current"
        ? today.slice(0, 8) + "01"
        : addDays(today, period === "week" ? -6 : -29),
    end: today,
  };
}

function QuickSync({
  disabled,
  submit,
}: {
  disabled: boolean;
  submit: (range: SyncRange) => void;
}) {
  const { today, demo } = useBudget();
  const [period, select] = useState<SyncPeriod>("month");
  const dates = syncDates(today, period);
  return (
    <div className="bank-quick-sync" role="group" aria-label="One-time sync">
      <h3>
        <Landmark aria-hidden />
        One-time sync
        {demo && <small>Simulation</small>}
      </h3>
      <ReportDatePicker
        dates={dates}
        value={period}
        onChange={select}
        presets={syncPresets}
        summary={calendarRange(dates.start, dates.end)}
        Dialog={Dialog}
        min="1970-01-03"
        max={today}
        disabled={disabled}
      />
      <button
        type="button"
        className="secondary"
        disabled={disabled}
        onClick={() => submit(dates)}
      >
        <RefreshCw aria-hidden /> Sync range
      </button>
    </div>
  );
}

function OneTimeSync({
  disabled,
  submit,
}: {
  disabled: boolean;
  submit: (range: SyncRange) => void;
}) {
  const { today } = useBudget();
  return (
    <div className="bank-range" role="group" aria-label="One-time sync">
      <h3>
        <CalendarDays aria-hidden />
        One-time sync
      </h3>
      <SyncRangeForm
        min="1970-01-03"
        today={today}
        disabled={disabled}
        submit={submit}
      >
        <button className="primary" disabled={disabled}>
          Sync range
        </button>
      </SyncRangeForm>
      <small>Includes both dates.</small>
    </div>
  );
}

function BankOverview({
  children,
  range,
}: {
  children: ReactNode;
  range?: ReactNode;
}) {
  return (
    <div className="bank-overview">
      {range}
      <div
        className="bank-activity"
        role="group"
        aria-label="Recent bank syncs"
      >
        {!range && (
          <h3>
            <Landmark aria-hidden />
            Bank sync
          </h3>
        )}
        {children}
      </div>
    </div>
  );
}

function BankPanel({ overview }: { overview: boolean }) {
  const api = useRequests();
  const tour = useWalkthrough();
  const { owner, session, go } = useBudget();
  const tokenFieldId = useId();
  // The guide only tracks which control to highlight. The token stays in
  // the password field until the existing connection form submits it.
  const [tokenStep, setTokenStep] = useState<"bridge" | "token" | "connect">(
    "bridge",
  );
  const [connection, setConnection] = useState<Connection>();
  const [mode, setMode] = useState<"summary" | "manage" | "remove">("summary");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [watch, setWatch] = useState("");
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const ticket = ++sequence.current;
    try {
      const state = await api.connection();
      if (sequence.current === ticket) {
        setConnection(state);
        setLoadError("");
      }
    } catch (e) {
      if (sequence.current === ticket) setLoadError(describeError(e));
    }
  }, [api]);
  useEffect(() => {
    void load();
    return () => {
      sequence.current++;
    };
  }, [load]);
  async function change(
    label: string,
    fn: () => Promise<Connection | { jobId: string }>,
    nextMode: "summary" | "manage" = "summary",
  ) {
    if (busy) return;
    setBusy(label);
    setError("");
    sequence.current++;
    try {
      const result = await fn();
      setMode(nextMode);
      if ("jobId" in result) {
        await load();
        setWatch(result.jobId);
        // A sync was accepted. Import progress remains on this page.
        tour.complete("simplefin");
      } else {
        setConnection(result);
        setLoadError("");
        setWatch("");
      }
    } catch (e) {
      // A setup token can be claimed even if account discovery fails.
      setError(describeError(e));
      await load();
    } finally {
      setBusy("");
    }
  }
  const count = connection?.selected?.length ?? 0;
  const manage = connection?.status === "selecting" || mode === "manage";
  const showControls = owner && !manage && mode === "summary";
  const syncDisabled = !!busy || connection?.status === "syncing";
  const loading = loadError ? (
    <div className="row">
      <p role="alert" className="error">
        {loadError}
      </p>
      <button
        className="quiet"
        data-walkthrough="simplefin"
        data-walkthrough-title="Check your bank connection"
        data-walkthrough-detail="Choose Check again to retry loading your SimpleFIN connection, or skip this step for now."
        onClick={() => void load()}
      >
        Check again
      </button>
    </div>
  ) : (
    !connection && (
      <p className="muted" role="status">
        Checking bank connection…
      </p>
    )
  );
  const Range = overview ? QuickSync : OneTimeSync;
  const range = connection?.connected &&
    owner &&
    count > 0 &&
    connection.status !== "selecting" && (
      <Range
        key={connection.generation}
        disabled={syncDisabled}
        submit={({ start, end }) =>
          void change("Syncing…", () => api.refresh(start, end))
        }
      />
    );
  const history = (
    <>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {connection?.connected && (
        <JobHistory
          key={connection.generation}
          kind="sync"
          watch={watch}
          afterSync={load}
          connectionError={connection.error}
        />
      )}
    </>
  );
  if (overview) {
    return (
      <BankOverview range={range}>
        {loading}
        {connection?.error &&
          connection.error !== error &&
          connection.error !== loadError && (
            <p role="status" className="bank-warning">
              {connection.error}
            </p>
          )}
        {connection && !connection.connected && <p>No bank connected.</p>}
        {connection?.connected && !range && owner && (
          <p>{bankLabels[connection.status] ?? "No accounts selected"}</p>
        )}
        {connection && owner && !range && (
          <button className="quiet" onClick={() => go("connections")}>
            {connection.connected ? "Manage bank sync" : "Connect a bank"}
            <ChevronRight aria-hidden />
          </button>
        )}
        {history}
      </BankOverview>
    );
  }
  const tokenLink = (
    <a
      href="https://bridge.simplefin.org/simplefin/create"
      target="_blank"
      rel="noopener noreferrer"
      data-walkthrough={tokenStep === "bridge" ? "simplefin" : undefined}
      data-walkthrough-title="Open SimpleFIN Bridge"
      data-walkthrough-detail="Open Bridge to link your bank and copy a one-time setup token, then return here. SimpleFIN is billed separately."
      data-walkthrough-action="I have a setup token"
      data-walkthrough-focus={tokenFieldId}
      onClick={() => setTokenStep("token")}
    >
      SimpleFIN Bridge
      <ExternalLink aria-hidden="true" />
    </a>
  );
  return (
    <>
      <div className="connection-heading">
        <h2>
          <Landmark aria-hidden />
          SimpleFIN bank sync
        </h2>
        {connection?.connected && (
          <>
            {(!owner ||
              connection.status !== "selecting" ||
              connection.error) && (
              <div
                className="bank-state"
                data-status={connection.status}
                data-walkthrough={
                  showControls && connection.status === "syncing"
                    ? "simplefin"
                    : undefined
                }
                data-walkthrough-title="Bank sync is running"
                data-walkthrough-detail="Follow the sync history below. You can skip this step while your accounts update."
              >
                <strong>{bankLabels[connection.status] ?? "Connected"}</strong>
                {owner && !manage && count > 0 && (
                  <span>
                    {" "}
                    · {count} {count === 1 ? "account" : "accounts"}
                  </span>
                )}
                {connection.lastSuccess &&
                  connection.status !== "connected" && (
                    <small>
                      Last successful sync{" "}
                      {new Date(connection.lastSuccess).toLocaleString(
                        undefined,
                        {
                          dateStyle: "medium",
                          timeStyle: "short",
                        },
                      )}
                    </small>
                  )}
                {connection.error &&
                  connection.error !== error &&
                  connection.error !== loadError && (
                    <p role="status" className="bank-warning">
                      {connection.error}
                    </p>
                  )}
              </div>
            )}
            {owner && manage && mode !== "remove" && (
              <button
                className="quiet bank-remove"
                disabled={!!busy}
                onClick={() => {
                  setMode("remove");
                  setError("");
                }}
              >
                Disconnect
              </button>
            )}
            {showControls && (
              <div className="row bank-actions">
                {count > 0 && (
                  <button
                    className="secondary bank-refresh"
                    aria-label="Refresh now"
                    title="Refresh now"
                    data-walkthrough={
                      connection.status !== "syncing" ? "simplefin" : undefined
                    }
                    data-walkthrough-title="Your bank is connected"
                    data-walkthrough-detail="Choose Refresh now to import recent activity, or Manage accounts to change which accounts your household can see."
                    disabled={syncDisabled}
                    onClick={() =>
                      void change("Refreshing…", () => api.refresh())
                    }
                  >
                    <RefreshCw aria-hidden="true" />
                    <span>{busy === "Refreshing…" ? busy : "Refresh now"}</span>
                  </button>
                )}
                <button
                  className="secondary"
                  disabled={!!busy}
                  data-walkthrough={
                    !count && connection.status !== "syncing"
                      ? "simplefin"
                      : undefined
                  }
                  data-walkthrough-action="Review account choices"
                  data-walkthrough-title="Choose accounts to sync"
                  data-walkthrough-detail="Your bank is connected. Open Choose accounts to decide what to share with your household."
                  onClick={() => {
                    setMode("manage");
                    setError("");
                  }}
                >
                  {count ? "Manage accounts" : "Choose accounts"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
      {loading}
      {connection &&
        !connection.connected &&
        (owner ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const token = String(
                new FormData(form).get("setup-token") ?? "",
              ).trim();
              form.reset();
              setTokenStep("bridge");
              if (!token) {
                setError("Enter your SimpleFIN setup token.");
                return;
              }
              void change("Connecting…", () => api.connect(token));
            }}
          >
            <p className="muted">
              Create a one-time token in {tokenLink}. SimpleFIN bills you
              separately ($1.50/month). Choose accounts before importing.
            </p>
            {session.hosted && <p className="muted">{managedSyncNotice}</p>}
            <div className="bank-setup">
              <label>
                SimpleFIN setup token
                <input
                  id={tokenFieldId}
                  name="setup-token"
                  type="password"
                  data-walkthrough={
                    tokenStep === "token" ? "simplefin" : undefined
                  }
                  data-walkthrough-title="Paste your setup token"
                  data-walkthrough-detail="Paste the one-time token from SimpleFIN Bridge here. Never enter your bank password in Budget."
                  onFocus={(e) => {
                    if (!e.currentTarget.value.trim()) setTokenStep("token");
                  }}
                  onInput={(e) =>
                    setTokenStep(
                      e.currentTarget.value.trim() ? "connect" : "token",
                    )
                  }
                  autoComplete="off"
                  maxLength={8000}
                  disabled={!!busy}
                  spellCheck={false}
                  required
                />
              </label>
              <button
                className="primary"
                disabled={!!busy}
                data-walkthrough={
                  tokenStep === "connect" ? "simplefin" : undefined
                }
                data-walkthrough-title="Connect SimpleFIN"
                data-walkthrough-detail="Choose Connect SimpleFIN to load your bank accounts. You’ll decide which ones to import next."
              >
                {busy || "Connect SimpleFIN"}
              </button>
            </div>
          </form>
        ) : (
          <p className="muted">
            The household Owner can connect SimpleFIN to import bank
            transactions.
          </p>
        ))}
      {connection?.connected && owner && mode === "remove" && (
        <div className="stack">
          <p>
            Disconnecting stops updates for the whole household. Imported
            records stay here. Revoke access in SimpleFIN to retire the old
            connection.
          </p>
          <div className="row">
            <button
              className="secondary bank-remove"
              disabled={!!busy}
              onClick={() => void change("Disconnecting…", api.disconnect)}
            >
              {busy || "Confirm disconnect"}
            </button>
            <button
              className="quiet"
              disabled={!!busy}
              onClick={() => setMode("summary")}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {connection?.connected && owner && mode !== "remove" && manage && (
        <AccountLinks
          key={JSON.stringify([
            connection.generation,
            connection.accounts?.map((a) => a.id),
          ])}
          connection={connection}
          busy={!!busy}
          save={({ accountIds, start, end, mapping }) =>
            void change("Saving…", () =>
              api.select(
                connection.generation!,
                accountIds,
                mapping,
                start,
                end,
              ),
            )
          }
          discover={() => void change("Searching…", api.discover, "manage")}
          cancel={
            connection.status === "selecting"
              ? undefined
              : () => {
                  setMode("summary");
                  setError("");
                }
          }
        />
      )}
      {connection?.connected && showControls && range && (
        <div className="bank-controls">
          {range}
          {connection.syncHoursUtc && (
            <BankSchedule
              hours={connection.syncHoursUtc}
              busy={!!busy}
              save={(hours) =>
                void change("Saving…", () =>
                  api.schedule(connection.generation!, hours),
                )
              }
            />
          )}
        </div>
      )}
      {history}
    </>
  );
}

// The sample household never issues connection or job requests.
function SampleBank() {
  const { data, today, owner } = useBudget();
  function sampleJob({ start, end }: SyncRange, minutesAgo: number): Job {
    const count = data.transactions.filter(
      (t) => !t.pending && t.date >= start && t.date <= end,
    ).length;
    return {
      id: crypto.randomUUID(),
      kind: "sync",
      status: "complete",
      updated: Math.floor(Date.now() / 1000) - minutesAgo * 60,
      processed: count,
      total: count,
    };
  }
  const [jobs, setJobs] = useState(() => [
    sampleJob({ start: addDays(today, -6), end: today }, 15),
    sampleJob({ start: addDays(today, -7), end: addDays(today, -1) }, 1455),
  ]);
  const [result, setResult] = useState("");
  function simulate(range: SyncRange) {
    const job = sampleJob(range, 0);
    setJobs((previous) => [job, ...previous].slice(0, 50));
    setResult("Simulated sync · " + calendarRange(range.start, range.end));
  }
  return (
    <BankOverview
      range={owner && <QuickSync disabled={false} submit={simulate} />}
    >
      <JobRows jobs={jobs} kind="sync" />
      {result && (
        <small role="status" className="sync-receipt">
          {result}
        </small>
      )}
    </BankOverview>
  );
}

export function Bank({ view }: { view?: "overview" | "accounts" }) {
  const { demo } = useBudget();
  if (demo && !view) return null;
  return (
    <section
      aria-label="Bank sync"
      className="preferences connection-section budget-import"
    >
      <div className="bank-panel">
        {demo ? <SampleBank /> : <BankPanel overview={view === "overview"} />}
      </div>
    </section>
  );
}
