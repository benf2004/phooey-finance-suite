import { enabled, initialize, type MerchantBindings } from "./catalog";
import { publicDomain } from "./source";

export type IconStatus = {
  state: "pending" | "ready" | "missing" | "failed" | "unavailable";
  asset?: string;
  source?: string;
};

// Only call with domains from a committed payee. Never submit the user's name,
// aliases, custom image or URL path to the shared directory. A pending job
// covers repeated saves, including while a collector holds a live lease.
export async function refreshIcons(env: MerchantBindings, domains: string[]) {
  if (!enabled(env)) return;
  const sites = [...new Set(domains.filter(publicDomain))];
  if (!sites.length) return;
  const db = env.MERCHANT_DB!;
  await initialize(db);
  await db
    .prepare(
      `INSERT INTO merchant_images(domain,due,custom)
     SELECT value,0,1 FROM json_each(?) WHERE true
     ON CONFLICT(domain) DO UPDATE SET custom=1,
       due=CASE WHEN source='Manual' THEN NULL ELSE 0 END,reason='',lease=''
     WHERE merchant_images.lease='' OR merchant_images.due<=unixepoch()`,
    )
    .bind(JSON.stringify(sites))
    .run();
}

// Check ownership in the local ledger before consulting the shared catalog.
export async function savedIconStatus(
  env: MerchantBindings,
  domain: string,
  retry: boolean,
  owns: (domain: string) => Promise<boolean>,
): Promise<IconStatus> {
  if (!enabled(env) || !publicDomain(domain) || !(await owns(domain)))
    return { state: "unavailable" };
  if (retry) await refreshIcons(env, [domain]);
  const db = env.MERCHANT_DB!;
  if (!retry) await initialize(db);
  const row = await db
    .prepare(
      "SELECT asset,source,reason,due,lease FROM merchant_images WHERE domain=?",
    )
    .bind(domain)
    .first<{
      asset: string | null;
      source: string | null;
      reason: string;
      due: number | null;
      lease: string;
    }>();
  if (!row) return { state: "missing" };
  const image = row.asset
    ? { asset: row.asset, source: row.source ?? undefined }
    : {};
  if (
    row.lease ||
    (row.due !== null && (!row.reason || row.due <= Date.now() / 1000))
  )
    return { ...image, state: "pending" };
  if (row.reason)
    return {
      ...image,
      state: ["No suitable favicon", "No suitable icon", "No result"].includes(
        row.reason.split(" · ")[0],
      )
        ? "missing"
        : "failed",
    };
  return { ...image, state: row.asset ? "ready" : "missing" };
}
