import type { WalkthroughState } from "./walkthrough-state";

const steps = {
  finance: ["account", "simplefin", "transaction", "payees", "reports"],
  budget: [
    "account",
    "simplefin",
    "transaction",
    "payees",
    "limits",
    "reports",
  ],
  invoicer: ["business", "customer", "draft", "preview", "payments"],
};
type Row = {
  status: "manual" | "new" | "active" | "completed" | "skipped";
  step: string | null;
  revision: number;
  reminded: number;
};

// The caller authenticates the web session and supplies the principal. Never
// accept a user, product, account ID, or form contents from the browser.
export async function walkthrough(
  db: D1Database,
  person: string,
  product: keyof typeof steps,
  input: unknown,
): Promise<Response> {
  const reply = (state: WalkthroughState) =>
    Response.json(state, { headers: { "Cache-Control": "private, no-store" } });
  const invalid = () =>
    Response.json({ error: "Invalid walkthrough action." }, { status: 400 });
  if (!input || typeof input !== "object") return invalid();
  const { action, step, revision } = input as Record<string, unknown>;
  if (
    typeof action !== "string" ||
    (action !== "visit" &&
      (typeof revision !== "number" ||
        !Number.isSafeInteger(revision) ||
        revision < 0))
  )
    return invalid();
  if (
    (action === "start" || action === "progress") &&
    (typeof step !== "string" || !steps[product].includes(step))
  )
    return invalid();

  const key = [person, product];
  const read = () =>
    db
      .prepare(
        "SELECT status,step,revision,reminded FROM web_walkthroughs WHERE person=? AND product=?",
      )
      .bind(...key)
      .first<Row>();
  const active = (row: Row, status: WalkthroughState["status"] = "active") =>
    reply({ status, step: row.step, revision: row.revision });
  // A passive visit should never re-open a skipped or finished guide, even
  // when a stale tab submits an earlier progress update.
  const passive = (row: Row | null) =>
    !row || row.status === "new"
      ? reply({ status: "manual", step: null, revision: 0 })
      : active(row, row.status === "active" ? "paused" : row.status);

  let changed: Row | null;
  switch (action) {
    case "visit": {
      const row = await read();
      if (row?.status === "new") {
        changed = await db
          .prepare(
            "UPDATE web_walkthroughs SET status='active',step=?,revision=revision+1 WHERE person=? AND product=? AND status='new' RETURNING *",
          )
          .bind(steps[product][0], ...key)
          .first<Row>();
        if (changed) return active(changed);
      } else if (row?.status === "active" && !row.reminded) {
        // Claim the single invitation before rendering, even if two browsers
        // return together. Showing it does not invalidate the original tab.
        changed = await db
          .prepare(
            "UPDATE web_walkthroughs SET reminded=1 WHERE person=? AND product=? AND status='active' AND reminded=0 AND revision=? RETURNING *",
          )
          .bind(...key, row.revision)
          .first<Row>();
        if (changed) return active(changed, "resume");
      } else return passive(row);
      break;
    }
    case "start":
      changed = await db
        .prepare(
          `INSERT INTO web_walkthroughs(person,product,status,step,revision,reminded)
        VALUES(?,?,'active',?,1,0)
        ON CONFLICT(person,product) DO UPDATE SET status='active',step=excluded.step,
          revision=web_walkthroughs.revision+1,reminded=0 WHERE web_walkthroughs.revision=? RETURNING *`,
        )
        .bind(...key, step, revision)
        .first<Row>();
      if (changed) return active(changed);
      break;
    case "dismiss":
    case "resume": {
      const row = await read();
      return action === "resume" && row?.status === "active"
        ? active(row)
        : passive(row);
    }
    case "progress":
    case "finish":
    case "skip": {
      const status =
        action === "finish"
          ? "completed"
          : action === "skip"
            ? "skipped"
            : "active";
      changed = await db
        .prepare(
          `UPDATE web_walkthroughs SET status=?,step=?,revision=revision+1
        WHERE person=? AND product=? AND revision=? AND status='active' RETURNING *`,
        )
        .bind(status, action === "progress" ? step : null, ...key, revision)
        .first<Row>();
      if (changed) return active(changed, status);
      break;
    }
    default:
      return invalid();
  }
  return passive(await read());
}
