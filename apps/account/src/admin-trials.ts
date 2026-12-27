import { capacityError, isSharded, placement, placementId } from "./shards";
import { AppError, assert, id, now } from "../../finance/src/server/util";
import {
  budgetSlotReady,
  withReserveRefill,
  type Customer,
  type HostedEnv,
} from "./control";
import type { Plan } from "./pricing";

export const maxTrialDays = 3650;
export const trialProducts = {
  budget: "Budget",
  finance: "Finance and Invoicer",
  bundle: "Budget, Finance and Invoicer",
};

type Terms = Pick<Customer, "budget_trial_until" | "finance_trial_until">;

export const termDate = (until: number) =>
  new Date(until * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";

export function trialSummary(c: Terms) {
  const budget = c.budget_trial_until;
  const finance = c.finance_trial_until;
  const terms: string[] = [];
  const time = now();
  if (budget > time && budget === finance)
    terms.push(`${trialProducts.bundle} trial ends ${termDate(budget)}`);
  else {
    if (budget > time) terms.push(`Budget trial ends ${termDate(budget)}`);
    if (finance > time)
      terms.push(`${trialProducts.finance} trial ends ${termDate(finance)}`);
  }
  return terms;
}

export async function grantTrial(
  env: HostedEnv,
  admin: Customer,
  email: string,
  plan: Plan,
  days: number,
) {
  const db = env.CONTROL;
  const budget = plan !== "finance";
  assert(!budget || env.BUDGET_ORIGIN, 409, "Budget is unavailable.");
  const { results } = await db
    .prepare(
      `SELECT c.id,c.is_admin,c.free_plan,w.id AS workspace
     FROM hosted_accounts c LEFT JOIN workspaces w ON w.owner=c.id
     WHERE c.email=? COLLATE NOCASE LIMIT 2`,
    )
    .bind(email)
    .all<
      Pick<Customer, "id" | "is_admin" | "free_plan"> & {
        workspace: string | null;
      }
    >();
  assert(
    results.length < 2,
    409,
    "Several accounts use this email. Use a unique account email.",
  );
  const target = results[0];
  assert(
    !target?.is_admin && !target?.free_plan,
    409,
    "This account already has complimentary or administrator access.",
  );
  const customer = target?.id ?? id();
  const slot = isSharded(env) ? await placementId(db,customer) :
    target?.workspace ??
    (await withReserveRefill(env, () =>
      db
        .prepare(
          `SELECT COALESCE((SELECT workspace FROM checkout_holds WHERE customer=?),
        (SELECT w.id FROM available_workspaces w WHERE ?=0 OR EXISTS(
         SELECT 1 FROM budget_households h WHERE h.id=w.id AND h.state='ready'
         AND h.owner IS NULL AND h.binding='BUDGET_DB_'||replace(w.id,'-','_'))
         ORDER BY w.id LIMIT 1)) AS id`,
        )
        .bind(customer, Number(budget))
        .first<string>("id"),
    ));
  assert(
    slot,
    409,
    "No available workspace for the selected apps. Add capacity and try again.",
  );
  if (budget && !isSharded(env))
    assert(
      await budgetSlotReady(env, slot, customer),
      409,
      "Budget is unavailable for this workspace. No trial was granted.",
    );

  // A new address uses the existing verified-signup claim. Recheck both the
  // selected ID and the unique address after the asynchronous capacity probe.
  const statements = [];
  if (!target)
    statements.push(
      db
        .prepare(
          "INSERT INTO customers(id,subject,email,pending_free) VALUES(?,?,?,1)",
        )
        .bind(customer, "free-invite:" + customer, email),
    );
  if (isSharded(env)) statements.push(placement(db,customer,slot,plan,false));
  statements.push(
    db
      .prepare(
        `INSERT INTO admin_trial_grants(customer,granted_by,workspace,plan,days)
     VALUES ((SELECT id FROM customers WHERE id=? AND email=? COLLATE NOCASE
       AND (SELECT count(*) FROM customers WHERE email=? COLLATE NOCASE)=1
       AND NOT EXISTS(SELECT 1 FROM login_identity_emails e JOIN login_identities i ON i.subject=e.subject
         WHERE e.email=? AND i.customer<>customers.id)),?,?,?,?) RETURNING id`,
      )
      .bind(customer, email, email, email, admin.id, slot, plan, days),
  );
  try {
    const results = await db.batch<{ id: number }>(statements);
    return results[results.length - 1].results[0].id;
  } catch (error) {
    if (String(error).includes("Trial account unavailable"))
      throw new AppError(
        409,
        "Check the account email and any separate Budget sign-in or pending invitation. Use the primary account for trials.",
      );
    if (
      /Trial workspace unavailable|Workspace held for checkout/.test(
        String(error),
      )
    )
      throw new AppError(409, "Workspace availability changed. Try again.");
    capacityError(error);
  }
}
