import test from "node:test";
import assert from "node:assert/strict";
import { checkConfig, checkVersion } from "../scripts/release-budget.mjs";

const d1 = ["CONTROL", "MERCHANT_DB", "SHARD_0123456789abcdef"].map(
  (name, i) => ({ name, type: "d1", database_id: String(i) }),
);
const live = {
  bindings: [
    ...d1,
    { name: "SHARDED", text: "true" },
    { name: "JOBS", type: "queue", queue_name: "jobs" },
  ],
  script_runtime: { compatibility_date: "2026-11-17" },
  script: { handlers: ["fetch", "queue"] },
};
const config = {
  name: "phooey-hosted-budget",
  vars: { SHARDED: "true" },
  d1_databases: d1.map(({ name, database_id }) => ({
    binding: name,
    database_id,
  })),
};

test("allows reordered bindings and new code", () => {
  checkConfig(config, live);
  checkVersion(live, {
    ...live,
    bindings: [...live.bindings].reverse(),
    script: { handlers: ["queue", "fetch"], etag: "new" },
  });
});
test("blocks legacy household configs and changed database targets before upload", () => {
  for (const binding of ["BUDGET_DB_beta01", "SHARD_0123456789abcdef"]) {
    const copy = structuredClone(config);
    copy.d1_databases[2] = { binding, database_id: "other" };
    assert.throws(() => checkConfig(copy, live), /database SHARD_/);
  }
  assert.throws(() => checkConfig({ ...config, vars: {} }, live));
});
test("rejects missing or extra bindings, queue changes and runtime drift before activation", () => {
  for (const change of [
    (v) => v.bindings.splice(2, 1),
    (v) => v.bindings.push({ name: "EXTRA" }),
    (v) => (v.bindings[4].queue_name = "other"),
    (v) => (v.script_runtime.compatibility_date = "other"),
    (v) => v.script.handlers.pop(),
  ]) {
    const candidate = structuredClone(live);
    change(candidate);
    assert.throws(() => checkVersion(live, candidate));
  }
});
