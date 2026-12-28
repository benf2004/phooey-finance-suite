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

async function prepareGrant(
  env: HostedEnv,
  email: string,
  plan: Plan,
  permanent: boolean,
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
  if (permanent && !target?.is_admin && target?.free_plan === plan) return null;
  assert(
    !target?.is_admin && !target?.free_plan,
    409,
    "This account already has complimentary or administrator access. Use Manage plan to change complimentary access.",
  );
  const customer = target?.id ?? id();
  const slot = isSharded(env)
    ? await placementId(db, customer)
    : (target?.workspace ??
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
      )));
  assert(
    slot,
    409,
    "No available workspace for the selected apps. Add capacity and try again.",
  );
  if (budget && !isSharded(env))
    assert(
      await budgetSlotReady(env, slot, customer),
      409,
      "Budget is unavailable for this workspace. No access was granted.",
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
  if (isSharded(env))
    statements.push(placement(db, customer, slot, plan, false));
  return { customer, slot, statements };
}

export async function grantFreeAccount(
  env: HostedEnv,
  admin: Customer,
  email: string,
  plan: Plan,
) {
  const grant = await prepareGrant(env, email, plan, true);
  if (!grant) return;
  const { customer, slot, statements } = grant;
  const db = env.CONTROL;
  if (!isSharded(env))
    statements.push(
      db
        .prepare(
          "UPDATE workspaces SET owner=? WHERE id=? AND owner IS NULL AND NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=?)",
        )
        .bind(customer, slot, customer),
    );
  // The required grantor is selected only if the exact probed slot, account
  // and admin still agree. A failed check rolls back signup and allocation.
  statements.push(
    db
      .prepare(
        `INSERT INTO free_accounts(customer,plan,granted_by)
    VALUES(?1,?2,(SELECT ?3 FROM hosted_accounts c
      JOIN workspaces w ON w.owner=c.id JOIN routable_workspaces r ON r.workspace=w.id
      WHERE c.id=?1 AND w.id=?4 AND c.email=?5 COLLATE NOCASE
      AND (SELECT count(*) FROM customers WHERE email=?5 COLLATE NOCASE)=1
      AND NOT EXISTS(SELECT 1 FROM login_identity_emails e JOIN login_identities i ON i.subject=e.subject
         WHERE e.email=?5 AND i.customer<>c.id)
      AND EXISTS(SELECT 1 FROM account_admins WHERE customer=?3)
      AND EXISTS(SELECT 1 FROM admin_provider_access WHERE id=c.id AND NOT protected)
      AND NOT c.is_admin AND c.free_plan IS NULL AND c.paid_until<=unixepoch()
      AND c.subscription IS NULL AND c.checkout_id IS NULL AND c.checkout_attempt IS NULL
      AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=c.id)
      AND (?2='finance' OR EXISTS(SELECT 1 FROM budget_households h JOIN budget_entitlements e ON e.household=h.id
        WHERE h.id=w.id AND h.binding='BUDGET_DB_'||replace(h.id,'-','_')
        AND ((h.state='ready' AND h.owner IS NULL) OR (h.state='active' AND h.owner=e.storage_owner))))))`,
      )
      .bind(customer, plan, admin.id, slot, email),
  );
  try {
    await db.batch(statements);
  } catch (error) {
    if (
      /constraint failed|Budget sign-in|Budget invitation|held for checkout|deletion in progress|closure in progress|Invalid shard claim/i.test(
        String(error),
      )
    )
      throw new AppError(
        409,
        "Check the email, workspace and billing status. Use Manage plan for existing access.",
      );
    capacityError(error);
  }
}

export async function grantTrial(
  env: HostedEnv,
  admin: Customer,
  email: string,
  plan: Plan,
  days: number,
) {
  const { customer, slot, statements } = (await prepareGrant(
    env,
    email,
    plan,
    false,
  ))!;
  const db = env.CONTROL;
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
