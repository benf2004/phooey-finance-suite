import type { HostedEnv, Slot } from "./control";
import { AppError, assert } from "../../finance/src/server/util";
import type { Plan } from "./pricing";

export const isSharded = (env: HostedEnv) => env.SHARDED === "true";
export const newWorkspace = () =>
  "w" + crypto.randomUUID().replaceAll("-", "").slice(0, 23);
export async function placementId(db: D1Database, customer: string) {
  return (
    (await db
      .prepare(
        `SELECT id FROM workspaces WHERE owner=?1
 UNION ALL SELECT workspace FROM checkout_holds WHERE customer=?1 LIMIT 1`,
      )
      .bind(customer)
      .first<string>("id")) ?? newWorkspace()
  );
}
export function placement(
  db: D1Database,
  customer: string,
  workspace: string,
  plan: Plan,
  hold: boolean,
) {
  return db
    .prepare(
      "INSERT INTO shard_claim(customer,workspace,plan,hold) VALUES(?,?,?,?)",
    )
    .bind(customer, workspace, plan, Number(hold));
}
export function capacityError(error: unknown): never {
  if (String(error).includes("Plan capacity unavailable"))
    throw new AppError(
      503,
      "New signups for this plan are temporarily paused. Your existing access is unchanged. Please try again later.",
    );
  throw error;
}
export function resolvePlacement(
  db: D1Database,
  customer: string,
  plan: Plan,
  hold: boolean,
  revision: number | null = null,
) {
  // Resolve again inside the INSERT. Two tabs may race to claim the same trial.
  return db
    .prepare(
      `INSERT INTO shard_claim(customer,workspace,plan,hold)
 SELECT ?1,coalesce((SELECT id FROM workspaces WHERE owner=?1),
 (SELECT workspace FROM checkout_holds WHERE customer=?1),?2),?3,?4
 WHERE ?5 IS NULL OR EXISTS(SELECT 1 FROM customers WHERE id=?1 AND billing_revision=?5)`,
    )
    .bind(customer, newWorkspace(), plan, Number(hold), revision);
}
export async function claimShards(
  env: HostedEnv,
  customer: string,
  plan: Plan,
  hold: boolean,
) {
  const db = env.CONTROL;
  try {
    await resolvePlacement(db, customer, plan, hold).run();
  } catch (e) {
    capacityError(e);
  }
  const slot = await db
    .prepare(
      `SELECT * FROM workspaces WHERE owner=?1 OR
 (owner IS NULL AND id=(SELECT workspace FROM checkout_holds WHERE customer=?1))`,
    )
    .bind(customer)
    .first<Slot>();
  assert(slot, 409, "Please retry signup.");
  return slot;
}
export async function headroom(db: D1Database) {
  const { results } = await db
    .prepare("SELECT product,available FROM shard_headroom")
    .all<{ product: string; available: number }>();
  const count = (p: string) =>
    results.find((r) => r.product === p)?.available ?? 0;
  const finance = Math.min(count("finance"), count("invoicer")),
    budget = count("budget");
  return { budget, finance, bundle: Math.min(finance, budget) };
}

export async function canPlace(env: HostedEnv, customer: string, plan: Plan) {
  if (!isSharded(env)) return true;
  return !(await env.CONTROL.prepare(
    `SELECT 1 FROM shard_headroom r WHERE r.available=0
  AND (?1='bundle' OR (r.product='budget')=(?1='budget'))
  AND NOT EXISTS (SELECT 1 FROM shard_cells c JOIN workspaces w ON w.id=c.workspace
    WHERE c.product=r.product AND (w.owner=?2 OR w.id=(SELECT workspace FROM checkout_holds WHERE customer=?2)))`,
  )
    .bind(plan, customer)
    .first());
}
