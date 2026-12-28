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
  resources: {
    controlDatabaseId: string;
    slots: { id: string; origin?: string; databaseId: string }[];
  },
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
  const merchant = gateway.d1_databases.find(
    (d: { binding: string }) => d.binding === "MERCHANT_DB",
  );
  if (merchant) seen.add(merchant.database_id);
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
  // Move historical public origins to the same authenticated gateway. Never
  // leave an old dedicated Worker serving an obsolete customer database.
  assert.equal(resources.controlDatabaseId, control.database_id);
  const services = gateway.services.filter((s: { binding: string }) =>
    s.binding.startsWith("WORKSPACE_SERVICE_"),
  );
  const remaining = new Set(
    services.map((s: { service: string }) => s.service),
  );
  for (const { id, origin, databaseId } of resources.slots) {
    assert(/^[a-z][a-z0-9-]{0,23}$/.test(id));
    const name = "phooey-hosted-" + id;
    const dedicated = remaining.delete(name);
    if (!origin) continue;
    const { hostname, protocol, origin: exact } = new URL(origin);
    assert(protocol === "https:" && exact === origin);
    const descriptor = read(id);
    assert(
      descriptor.d1_databases.some(
        (d: { database_id: string }) => d.database_id === databaseId,
      ),
    );
    if (hostname.endsWith(".workers.dev")) {
      assert(hostname.startsWith(name + "."));
      files["alias." + id] = {
        name,
        main: resolve("apps/account/src/workspace-alias.ts"),
        compatibility_date: gateway.compatibility_date,
        workers_dev: true,
        preview_urls: false,
        vars: { ORIGIN: origin },
        services: [{ binding: "GATEWAY", service: gateway.name }],
      };
    } else if (dedicated) {
      (gateway.routes ??= []).push({ pattern: hostname, custom_domain: true });
    } else {
      assert(
        gateway.routes?.some(
          (r: { pattern: string; custom_domain: boolean }) =>
            r.pattern === hostname && r.custom_domain,
        ),
        "Missing legacy custom domain",
      );
    }
  }
  assert(!remaining.size, "Missing dedicated workspace in resource manifest");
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
    if (merchant && product !== "invoicer") {
      config.d1_databases.push(merchant);
      if (product === "finance")
        config.r2_buckets.push(
          gateway.r2_buckets.find(
            (b: { binding: string }) => b.binding === "MERCHANT_ICONS",
          ),
        );
      config.images = gateway.images;
    }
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
  const [source, out, path, group, manifest] = process.argv.slice(2);
  assert(
    source && out && path && group && manifest,
    "Pass generated configs, fresh directory, verified shard inventory JSON group name and original resources manifest",
  );
  configure(
    source,
    out,
    JSON.parse(readFileSync(path, "utf8")),
    group,
    JSON.parse(readFileSync(manifest, "utf8")),
  );
}
