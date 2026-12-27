// Private scheduled runner. No customer request or HTTP listener. The runner
// needs a protected checkout pinned to the approved release and its built assets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  rmdirSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import {
  products,
  D1Overloaded,
  pacedDatabase,
  provision,
  token,
  growth,
  digest,
  type Inventory,
  type Room,
  type Query,
} from "./shard-provision.mts";
import type { Product } from "../packages/shards/namespace.ts";

export function threshold(r: Room) {
  return r.available === 0
    ? "closed"
    : r.available < 50
      ? "urgent"
      : r.available < 200
        ? "low"
        : "ok";
}
type Approval = {
  account: string;
  control: string;
  revision: string;
  from: string;
  to: string;
  products: Record<
    Product,
    { size: number; worker: string; version: string; configHash: string }
  >;
};
const idPattern = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;
// A delayed trigger can recover on the next tick, but a missing, stale
// or incomplete destination remains closed even after an operator restart.
export async function finishAfterProbe(control: Query, pending: Inventory) {
  const [ready] = await control(
    `UPDATE storage_shards SET status='ready'
     WHERE id=? AND product=? AND capacity=? AND status='building'
       AND capacity=(SELECT count(*) FROM shard_cells WHERE shard=storage_shards.id AND workspace IS NULL)
       AND EXISTS(SELECT 1 FROM shard_probes WHERE shard=storage_shards.id
                  AND checked BETWEEN unixepoch()-300 AND unixepoch())
     RETURNING id`,
    [pending.id, pending.product, pending.capacity],
  );
  assert(ready?.id === pending.id, "Destination probe missing or incomplete");
}

export async function tick(path: string, target = 500) {
  const dir = dirname(resolve(path));
  const load = (p: string) => readFileSync(p, "utf8");
  const job: Approval = JSON.parse(load(path));
  assert(/^[a-f0-9]{32}$/.test(job.account) && idPattern.test(job.control));
  assert(
    process.env.CLOUDFLARE_ACCOUNT_ID === job.account &&
      process.env.CLOUDFLARE_API_TOKEN,
  );
  assert(process.env.RESEND_API_KEY && job.from && job.to);
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const pinned = () =>
    assert(
      git("rev-parse", "HEAD") === job.revision &&
        !git("status", "--porcelain", "--untracked-files=normal"),
      "Deployment revision changed",
    );
  pinned();
  const write = (p: string, v: unknown) => {
    writeFileSync(p + ".pending", JSON.stringify(v, null, 2), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(p + ".pending", p);
  };
  async function api(route: string, payload?: unknown) {
    // Budget the private runner below the provider API rate limit.
    await new Promise((resolve) => setTimeout(resolve, 350));
    const res = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/" + job.account + route,
      {
        method: payload ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(60000),
        headers: {
          Authorization: "Bearer " + process.env.CLOUDFLARE_API_TOKEN,
          "Content-Type": "application/json",
        },
        body: payload ? JSON.stringify(payload) : undefined,
      },
    );
    const body = (await res.json()) as {
      success: boolean;
      result: any;
      errors?: { message?: string }[];
    };
    if (
      route.endsWith("/query") &&
      (!res.ok || !body.success) &&
      body.errors?.some((e) => /D1 DB is overloaded/i.test(e.message ?? ""))
    )
      throw new D1Overloaded("D1 resource window exceeded");
    if (!res.ok) throw Error("Provider status " + res.status);
    if (!body.success) throw Error("Provider request failed");
    return body.result;
  }
  const database =
    (id: string): Query =>
    async (sql, params) => {
      assert(idPattern.test(id));
      const batch = await api("/d1/database/" + id + "/query", { sql, params });
      assert(
        batch.length && batch.every((r: { success: boolean }) => r.success),
      );
      return batch[batch.length - 1].results;
    };
  const control = pacedDatabase(database(job.control));
  const alert = alertSender(control, job, async (payload, key) => {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: "Bearer " + process.env.RESEND_API_KEY,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw Error("Capacity email failed");
  });
  let failed = false;
  const notify = async (p: Product, kind: string, state: string) => {
    try {
      await alert(p, kind, state);
    } catch {
      failed = true;
      console.error("Alert pending", p, kind);
    }
  };
  for (const p of products) {
    try {
      const [row] = await control(
        "SELECT * FROM shard_headroom WHERE product=?",
        [p],
      );
      const room = row as Room;
      await notify(p, "capacity", threshold(room));
      await notify(p, "reserve", room.assigned >= 4500 ? "ceiling" : "ok");
      const cfg = job.products[p];
      assert(cfg.size <= 250, "Shard size exceeds reviewed maximum");
      const limit = growth(room, cfg.size, target);
      const [building] = await control(
        "SELECT id, capacity FROM storage_shards WHERE product=? AND status='building'",
        [p],
      );
      if (!building && !limit) {
        await notify(p, "provisioning", "ok");
        continue;
      }
      assert(
        cfg.worker ===
          (p === "budget"
            ? "phooey-hosted-budget"
            : "phooey-group-" + p + "-shards"),
      );
      const configFile = resolve(dir, p + ".json");
      const check = async () => {
        pinned();
        assert(digest(load(configFile)) === cfg.configHash);
        const live = await api(
          "/workers/scripts/" + cfg.worker + "/deployments",
        );
        const versions = live.deployments[0].versions;
        assert(versions.length === 1 && versions[0].percentage === 100);
        return versions[0].version_id;
      };
      const config = JSON.parse(load(configFile));
      assert(
        config.name === cfg.worker &&
          config.vars.SHARDED === "true" &&
          config.workers_dev === false &&
          !config.routes?.length,
      );
      assert(
        config.d1_databases.find(
          (d: { binding: string }) => d.binding === "CONTROL",
        )?.database_id === job.control,
      );
      assert((await check()) === cfg.version);
      if (building) {
        // A verified deployment can precede the first scheduled check. Never
        // repeat creation, schema installation or deployment in this branch.
        const id = String(building.id);
        assert(/^[0-9a-f]{16}$/.test(id));
        const pending = JSON.parse(load(resolve(dir, id + ".job.json")));
        assert(
          pending.id === id &&
            pending.product === p &&
            pending.capacity === building.capacity &&
            pending.name === "phooey-" + p + "-" + id &&
            idPattern.test(pending.uuid) &&
            idPattern.test(pending.version) &&
            pending.version !== cfg.version,
          "Reconcile interrupted job",
        );
        // The pinned config and runner state are persisted only after
        // validating the previous bindings and the newly deployed version.
        assert(
          config.d1_databases.some(
            (d: {
              binding: string;
              database_id: string;
              database_name: string;
            }) =>
              d.binding === "SHARD_" + id &&
              d.database_id === pending.uuid &&
              d.database_name === pending.name,
          ),
          "Reconcile interrupted deployment",
        );
        const destination = await api("/d1/database/" + pending.uuid);
        assert(
          destination.name === pending.name &&
            destination.uuid === pending.uuid,
        );
        const [stamp] = await database(pending.uuid)(
          "SELECT * FROM shard_identity WHERE version=1",
        );
        assert(stamp?.shard === id && stamp.product === p);
        assert((await check()) === cfg.version);
        await finishAfterProbe(control, pending);
        await notify(p, "provisioning", "ok");
        continue;
      }
      const master =
        p === "finance"
          ? process.env.LEDGER_WRAP_KEY
          : process.env.INVOICE_WRAP_KEY;
      if (p !== "budget")
        assert(master && Buffer.from(master, "base64").length === 32);
      const s = { id: token(), product: p, capacity: limit };
      const name = "phooey-" + p + "-" + s.id;
      let uuid = "";
      await provision(
        {
          control,
          async create() {
            const db = await api("/d1/database", { name });
            assert(db.name === name && idPattern.test(db.uuid));
            uuid = db.uuid;
            write(resolve(dir, s.id + ".job.json"), {
              ...s,
              name,
              uuid,
              version: cfg.version,
            });
            const run = pacedDatabase(database(uuid));
            // Finance has the largest schema. Space out DDL so creating a
            // namespace cannot consume a full D1 resource window in a burst.
            return async (sql, params) => {
              if (sql.startsWith("CREATE ") && p === "finance")
                await new Promise((resolve) => setTimeout(resolve, 300));
              return run(sql, params);
            };
          },
          async bindAndVerify() {
            assert((await check()) === cfg.version);
            config.d1_databases.push({
              binding: "SHARD_" + s.id,
              database_name: name,
              database_id: uuid,
            });
            const staged = resolve(dir, s.id + ".config.json");
            write(staged, config);
            const { CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, PATH, HOME } =
              process.env;
            execFileSync(
              "node_modules/.bin/wrangler",
              [
                "deploy",
                "--config",
                staged,
                "--keep-vars",
                "--message",
                "Add verified " + p + " shard " + s.id,
              ],
              {
                env: {
                  PATH,
                  HOME,
                  CLOUDFLARE_API_TOKEN,
                  CLOUDFLARE_ACCOUNT_ID,
                  WRANGLER_SEND_METRICS: "false",
                  CI: "1",
                } as unknown as NodeJS.ProcessEnv,
                stdio: "pipe",
                timeout: 240000,
              },
            );
            const next = await check();
            assert(idPattern.test(next) && next !== cfg.version);
            const version = await api(
              "/workers/scripts/" + cfg.worker + "/versions/" + next,
            );
            const bindings = version.resources.bindings;
            for (const d of config.d1_databases)
              assert(
                bindings.some(
                  (b: { name: string; id: string }) =>
                    b.name === d.binding && b.id === d.database_id,
                ),
              );
            const old = await api(
              "/workers/scripts/" + cfg.worker + "/versions/" + cfg.version,
            );
            for (const b of old.resources.bindings)
              assert.deepEqual(
                bindings.find((x: { name: string }) => x.name === b.name),
                b,
              );
            assert.equal(bindings.length, old.resources.bindings.length + 1);
            renameSync(staged, configFile);
            cfg.configHash = digest(load(configFile));
            cfg.version = next;
            write(path, job);
            for (let retry = 0; retry < 30; retry++) {
              if (
                (
                  await control(
                    "SELECT 1 FROM shard_probes WHERE shard=? AND checked BETWEEN unixepoch()-300 AND unixepoch()",
                    [s.id],
                  )
                ).length
              ) {
                assert((await check()) === cfg.version);
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, 10000));
            }
            throw Error("Destination probe timed out");
          },
        },
        s,
        master,
      );
      await notify(p, "provisioning", "ok");
    } catch {
      failed = true;
      console.error("Review private shard job", p);
      await notify(p, "provisioning", "failed");
    }
  }
  if (failed) throw Error("Shard operator needs attention");
}
if (import.meta.main) {
  process.umask(0o077);
  const [mode, state, n] = process.argv.slice(2);
  assert(
    mode === "--apply" &&
      state &&
      process.env.PHOOEY_SHARD_OPERATOR === "enabled",
    "Use only from an authorized private deployment runner",
  );
  const lock = resolve(dirname(state), "release.lock");
  mkdirSync(lock);
  try {
    await tick(state, n ? Number(n) : 500);
  } finally {
    rmdirSync(lock);
  }
}

// Keep a pending notification durable across issuer outages and restarts.
// Replaying the same message with the same ID is safe if acknowledgement failed.
export function alertSender(
  control: Query,
  job: { from: string; to: string },
  send: (payload: unknown, key: string) => Promise<void>,
) {
  return async (p: Product, kind: string, level: string) => {
    await control(
      `INSERT INTO shard_notifications(id,product,kind,level)
   SELECT ?1,?2,?3,?4 WHERE ?4<>coalesce((SELECT level FROM shard_alerts WHERE product=?2 AND kind=?3),'ok')`,
      [token(), p, kind, level],
    );
    const pending = await control(
      "SELECT id,level FROM shard_notifications WHERE product=? AND kind=? ORDER BY rowid",
      [p, kind],
    );
    for (const item of pending) {
      const title = item.level === "ok" ? "recovered" : String(item.level);
      await send(
        {
          from: job.from,
          to: [job.to],
          subject: "Phooey " + p + " " + kind + " " + title,
          text:
            "Check the private deployment inventory and available capacity for " +
            p +
            ". Current state is " +
            title +
            ".",
        },
        String(item.id),
      );
      await control("DELETE FROM shard_notifications WHERE id=?", [
        String(item.id),
      ]);
    }
  };
}
