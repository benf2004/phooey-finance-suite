import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const name = "phooey-hosted-budget";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sorted = (values) => [...values].sort();

export function checkConfig(config, live) {
  assert.equal(config.name, name);
  assert.equal(config.vars.SHARDED, "true");
  const databases = live.bindings.filter((b) => b.type === "d1");
  const names = databases.map((b) => b.name);
  assert(names.includes("CONTROL") && names.includes("MERCHANT_DB"));
  assert(names.some((n) => /^SHARD_[a-f0-9]{16}$/.test(n)));
  assert(!names.some((n) => n.startsWith("BUDGET_DB_")));
  assert(live.bindings.some((b) => b.name === "SHARDED" && b.text === "true"));
  assert.equal(
    config.d1_databases.length,
    databases.length,
    "Database count changed",
  );
  for (const b of databases) {
    assert(
      b.database_id &&
        config.d1_databases.some(
          (d) => d.binding === b.name && d.database_id === b.database_id,
        ),
      "Missing or changed database " + b.name,
    );
  }
}

export function checkVersion(live, staged) {
  // Compare provider metadata without printing environment values on failure.
  assert.equal(
    staged.bindings.length,
    live.bindings.length,
    "Binding count changed",
  );
  for (const b of live.bindings)
    assert(
      staged.bindings.some((other) => equal(b, other)),
      "Missing or changed binding " + b.name,
    );
  assert(
    equal(live.script_runtime, staged.script_runtime),
    "Worker runtime changed",
  );
  assert(
    equal(sorted(live.script.handlers), sorted(staged.script.handlers)),
    "Handlers changed",
  );
  assert(
    equal(live.script.named_handlers, staged.script.named_handlers),
    "Named handlers changed",
  );
}

if (import.meta.main) {
  const [action, path, previous, sha, candidate] = process.argv.slice(2);
  assert(
    ["stage", "activate"].includes(action) &&
      uuid.test(previous) &&
      /^[a-f0-9]{40}$/.test(sha),
    "Expected stage|activate config live-version revision [candidate-version]",
  );
  const config = JSON.parse(readFileSync(path, "utf8"));
  const run = (...args) =>
    execFileSync(
      resolve("node_modules/.bin/wrangler"),
      [...args, "--config", resolve(path), "--name", name],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    );
  const current = (id) =>
    assert.deepEqual(
      JSON.parse(run("deployments", "status", "--json")).versions,
      [{ version_id: id, percentage: 100 }],
      "Deployment changed",
    );
  const view = (id) => JSON.parse(run("versions", "view", id, "--json"));
  current(previous);
  const live = view(previous);
  checkConfig(config, live.resources);
  const message = "Budget web " + sha;
  let id = candidate;
  if (action === "stage") {
    const args = ["versions", "upload", "--message", message];
    run(...args, "--dry-run");
    id = run(...args).match(/Version ID:\s*([a-f0-9-]{36})/i)?.[1];
    console.log("Staged", id);
  }
  assert(uuid.test(id) && id !== previous);
  // A newly uploaded version can take a few seconds to become readable.
  // Retry only the metadata lookup, never an upload or activation.
  let staged;
  for (let attempt = 0; ; attempt++) {
    try {
      staged = view(id);
      break;
    } catch (error) {
      if (action !== "stage" || attempt >= 2) throw error;
      await delay(2000);
    }
  }
  assert.equal(staged.annotations["workers/message"], message);
  checkVersion(live.resources, staged.resources);
  console.log(
    "Verified runtime and",
    live.resources.bindings.length,
    "bindings",
  );
  if (action === "activate") {
    const args = [
      "versions",
      "deploy",
      id + "@100%",
      "--yes",
      "--message",
      message,
    ];
    run(...args, "--dry-run");
    current(previous);
    run(...args);
    current(id);
    console.log("Active", id);
  }
}
