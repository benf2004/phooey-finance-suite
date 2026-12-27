// Offline overlay. Never modify the source deployment or its private manifest.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { products } from "./shard-provision.mts";

export function configure(
  source: string,
  out: string,
  inventory: {
    id: string;
    product: string;
    databaseId: string;
    name: string;
  }[],
  group: string,
) {
  const read = (file: string) =>
    JSON.parse(readFileSync(resolve(source, file + ".json"), "utf8"));
  assert(/^[a-z][a-z0-9-]{0,15}$/.test(group) && group !== "shards");
  assert(resolve(source) !== resolve(out));
  const gateway = read("portal");
  const budget = read("budget");
  const control = gateway.d1_databases.find(
    (d: { binding: string }) => d.binding === "CONTROL",
  );
  assert(
    control?.database_id &&
      gateway.vars.PRODUCT_ROUTES &&
      gateway.vars.BUDGET_ORIGIN,
  );
  const seen = new Set([control.database_id]);
  const names = new Set<string>();
  for (const item of inventory) {
    assert(
      products.some((p) => p === item.product) &&
        /^[0-9a-f]{16}$/.test(item.id),
    );
    assert(
      /^[a-z0-9-]{1,63}$/.test(item.name) &&
        /^[0-9a-f-]{36}$/.test(item.databaseId),
    );
    assert(!seen.has(item.databaseId) && !names.has(item.id));
    seen.add(item.databaseId);
    names.add(item.id);
  }
  const files: Record<string, typeof gateway> = { portal: gateway };
  const invoice = "phooey-group-invoicer-shards",
    finance = "phooey-group-finance-shards";
  gateway.vars.SHARDED = "true";
  gateway.services = gateway.services.filter(
    (s: { binding: string }) =>
      !/^WORKSPACE_CAPACITY$|^FINANCE_GROUP_|^WORKSPACE_SERVICE_/.test(
        s.binding,
      ),
  );
  gateway.services.push({ binding: "FINANCE_GROUP_shards", service: finance });
  const assets = gateway.services.find(
    (s: { binding: string }) => s.binding === "INVOICER_ASSETS",
  );
  if (assets) assets.service = invoice;
  for (const product of products) {
    const config =
      product === "budget"
        ? budget
        : read("product.phooey-group-" + product + "-" + group);
    assert(
      config.workers_dev === false &&
        !config.routes?.length &&
        config.d1_databases.some(
          (d: { database_id: string }) => d.database_id === control.database_id,
        ),
    );
    config.vars.SHARDED = "true";
    config.triggers = { crons: ["* * * * *"] };
    if (product !== "budget") {
      config.name = product === "finance" ? finance : invoice;
      config.vars.PRODUCT_MODE = "shared";
      config.vars.PRODUCT_TARGET = config.name;
      config.vars.MEMBERS = {};
      if (product === "finance") {
        const queue = "phooey-shared-finance-jobs";
        config.vars.SHARED_QUEUE_NAME = queue;
        config.services = [{ binding: "INVOICER", service: invoice }];
        config.r2_buckets = [
          {
            binding: "SHARED_FILES",
            bucket_name: "phooey-shared-finance-files",
          },
        ];
        config.queues = {
          producers: [{ binding: "SHARED_JOBS", queue }],
          consumers: [{ queue, max_batch_size: 5, max_retries: 5 }],
        };
        config.triggers = { crons: ["* * * * *"] };
      }
    }
    config.d1_databases = [
      control,
      ...inventory
        .filter((item) => item.product === product)
        .map((item) => ({
          binding: "SHARD_" + item.id,
          database_id: item.databaseId,
          database_name: item.name,
        })),
    ];
    files[product] = config;
  }
  mkdirSync(out, { mode: 0o700 });
  for (const [k, v] of Object.entries(files))
    writeFileSync(resolve(out, k + ".json"), JSON.stringify(v, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
}
if (import.meta.main) {
  const [source, out, path, group] = process.argv.slice(2);
  assert(
    source && out && path && group,
    "Pass generated configs, fresh directory, verified shard inventory JSON and group name",
  );
  configure(source, out, JSON.parse(readFileSync(path, "utf8")), group);
}
