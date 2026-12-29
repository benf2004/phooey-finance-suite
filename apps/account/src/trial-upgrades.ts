import type { HostedEnv } from "./control";
import { prepareAccess } from "./trials";

// Dedicated to the one-time rollout. The merchant collector uses */5.
export const trialUpgradeCron = "2-59/5 * * * *";

type Job = { customer: string; attempts: number; deadline: number };
type Candidate = {
  workspace: string;
  security_version: number;
  billing_revision: number;
  busy: number;
};

// An attempt number fences out older workers if a readiness probe stalls
// long enough for a second invocation to reclaim the job.
const candidate = `SELECT e.workspace,e.security_version,e.billing_revision,e.busy
 FROM eligible_bundle_trials e JOIN bundle_trial_upgrades q
 USING(customer,workspace,plan,started,deadline)
 WHERE q.customer=?1 AND q.attempts=?2 AND q.status='pending'`;

async function upgrade(env: HostedEnv, job: Job) {
  const db = env.CONTROL;
  const trial = await db
    .prepare(candidate)
    .bind(job.customer, job.attempts)
    .first<Candidate>();
  if (!trial) {
    const skipped = await db
      .prepare(
        `UPDATE bundle_trial_upgrades
       SET status=CASE WHEN deadline<=unixepoch() THEN 'expired' ELSE 'skipped' END
       WHERE customer=? AND attempts=? AND status='pending' RETURNING status`,
      )
      .bind(job.customer, job.attempts)
      .first<{ status: "skipped" | "expired" }>();
    return skipped?.status;
  }
  if (trial.busy) return "retry";

  // The trial already owns its workspace. Prepare missing products and
  // probe readiness, but never claim a replacement workspace on a race.
  const slot = await prepareAccess(env, job.customer, "bundle", true);
  if (slot.id !== trial.workspace) return "retry";
  const upgraded = await db
    .prepare(
      `UPDATE product_trials SET plan='bundle'
     WHERE customer=?1 AND EXISTS (${candidate}
       AND e.busy=0 AND e.security_version=?3 AND e.billing_revision=?4)
     RETURNING customer`,
    )
    .bind(
      job.customer,
      job.attempts,
      trial.security_version,
      trial.billing_revision,
    )
    .first();
  return upgraded ? "upgraded" : "retry";
}

export async function runTrialUpgrades(env: HostedEnv) {
  if (!env.BUDGET_ORIGIN || !env.BUDGET) return;
  // Rotate failed probes behind untried accounts so a full shard cannot
  // block unrelated upgrades. A failed worker releases its claims by timeout.
  const { results } = await env.CONTROL.prepare(
    `UPDATE bundle_trial_upgrades SET attempts=attempts+1,retry_after=unixepoch()+240
     WHERE customer IN (
       SELECT customer FROM bundle_trial_upgrades
       WHERE status='pending' AND retry_after<=unixepoch()
       ORDER BY attempts,deadline LIMIT 10
     ) RETURNING customer,attempts,deadline`,
  ).all<Job>();
  if (!results.length) return;
  const counts = { upgraded: 0, skipped: 0, expired: 0, retry: 0 };
  for (const job of results.sort((a, b) => a.deadline - b.deadline)) {
    try {
      const outcome = await upgrade(env, job);
      if (outcome) counts[outcome]++;
    } catch {
      // Leave existing access untouched and retry without logging identities.
      counts.retry++;
    }
  }
  console.info(JSON.stringify({ event: "bundle_trial_upgrades", ...counts }));
  return counts;
}
