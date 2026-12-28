import known from "../shared/known-brands.json";
import { brandQuery } from "../shared/brands";
import { merchantName } from "../shared/merchants";
import {
  discover,
  download,
  favicon,
  keyOf,
  ProviderError,
  publicDomain,
} from "./source";

export type MerchantBindings = {
  MERCHANT_DB?: D1Database;
  MERCHANT_ICONS?: R2Bucket;
  IMAGES?: ImagesBinding;
  LOGO_DEV_SECRET_KEY?: string;
};
export function enabled(env: MerchantBindings) {
  return Boolean(env.MERCHANT_DB && env.MERCHANT_ICONS && env.IMAGES);
}
const clock = () => Math.floor(Date.now() / 1000);
const seed = new Map(
  Object.entries(known).map(([name, domain]) => [
    keyOf(name),
    { name, domain },
  ]),
);
// Reject by default. A clean-looking person name is not evidence of a business.
export function candidate(raw: string) {
  if (
    typeof raw !== "string" ||
    raw.length > 200 ||
    /[@/:]|\b(?:ach|transfer|zelle|venmo|payroll|deposit|wire|withdrawal|payment|reversal|invoice|ref|account|cardholder|personal|benefit|debt|tuition|mortgage|pharmacy|cancer|shelter|recovery|addiction|rehab|psychi\w*|fertility|worship|mosque|synagogue|charity|union|association|funeral|bail|taxes)\b/i.test(
      raw,
    )
  )
    return null;
  const clean = merchantName(raw)
    .replace(/\s+(?:#\s*)?\d{3,}$/, "")
    .trim();
  if (seed.has(keyOf(clean))) return null;
  const name = brandQuery(clean)?.name;
  if (!name || name.length < 4 || /\d|(?:https?|www)\b/i.test(name))
    return null;
  if (
    /\b(?:doctor|dr|medical|health\w*|hosp\w*|clinic|pharma\w*|dental|dentist|therapy|therapist|mental|care|counse\w*|surgery|church|religious|legal|law|attorney|political|campaign|donation|venmo|paypal|cash|p2p|bank|rent|loan|fee|tax|check|from|to|for|refund|child\w*|school|university|insurance|adult|vape|casino)\b/i.test(
      name,
    )
  )
    return null;
  if (
    !/\s(?:coffee(?: roasters)?|roasters|cafe|bakery|pizza|pizzeria|grill|restaurant|diner|kitchen|bistro|tacos|books|bookstore|market|markets|supermarket|grocery|grocers|mart|foods|store|hardware|motors|auto parts|gas|fuel|hotels?|airlines|airways|cinemas?|theatres?|software|technologies|telecom|wireless|supply|outfitters|brewing|sports|fitness|llc|ltd|inc|corp|company)\.?$/i.test(
      name,
    )
  )
    return null;
  return name;
}
export type Merchant = {
  id: string;
  name: string;
  domain: string | null;
  suggestions: string;
  state: "auto" | "verified" | "review" | "rejected" | "search";
  revision: number;
  reason: string;
  due: number;
  lease: string;
};
type Asset = {
  domain: string;
  asset: string | null;
  source: string | null;
  due: number;
  reason: string;
  lease: string;
};
const schema = [
  "CREATE TABLE IF NOT EXISTS merchants(id TEXT PRIMARY KEY,name TEXT NOT NULL,domain TEXT,suggestions TEXT NOT NULL DEFAULT '',state TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,reason TEXT NOT NULL DEFAULT '',due INTEGER DEFAULT 0,lease TEXT DEFAULT '')",
  "CREATE INDEX IF NOT EXISTS merchant_tasks ON merchants(state,due)",
  "CREATE INDEX IF NOT EXISTS merchant_sites ON merchants(domain)",
  "CREATE TABLE IF NOT EXISTS merchant_images(domain TEXT PRIMARY KEY,custom INTEGER DEFAULT 0,asset TEXT UNIQUE,source TEXT,due INTEGER,reason TEXT NOT NULL DEFAULT '',lease TEXT DEFAULT '')",
  "CREATE INDEX IF NOT EXISTS image_tasks ON merchant_images(due)",
  "CREATE TABLE IF NOT EXISTS merchant_meta(k TEXT PRIMARY KEY,v INTEGER NOT NULL)",
];
export async function initialize(db: D1Database) {
  // Safe on concurrent first starts. Never overwrite an operator's decisions.
  try {
    if (await db.prepare("SELECT 1 FROM merchant_meta WHERE k='seed1'").first())
      return;
  } catch {
    for (const sql of schema) await db.prepare(sql).run();
  }
  const data = JSON.stringify(
    [...seed].map(([id, { name, domain }]) => [id, name, domain]),
  );
  await db.batch([
    db
      .prepare(
        "INSERT OR IGNORE INTO merchants(id,name,domain,state) SELECT value->>0,value->>1,value->>2,'verified' FROM json_each(?)",
      )
      .bind(data),
    db.prepare(
      "INSERT OR IGNORE INTO merchant_images(domain,due) SELECT DISTINCT domain,unixepoch() FROM merchants WHERE domain IS NOT NULL AND state IN ('auto','verified')",
    ),
    db.prepare("INSERT OR IGNORE INTO merchant_meta VALUES('seed1',1)"),
  ]);
}
export function submission(db: D1Database, labels: string[]) {
  const rows = new Map<string, string>();
  for (const label of labels) {
    const name = candidate(label);
    if (name) rows.set(keyOf(name), name);
  }
  return db
    .prepare(
      "INSERT OR IGNORE INTO merchants(id,name,state) SELECT value->>0,value->>1,'search' FROM json_each(?)",
    )
    .bind(JSON.stringify([...rows]));
}
export async function review(
  db: D1Database,
  id: string,
  revision: number,
  action: string,
  domain: string,
) {
  if (!["approve", "reject", "refresh"].includes(action)) return false;
  if (action !== "reject" && !publicDomain(domain)) return false;
  // Use the exact row revision shown in the form. Invalidate in-flight jobs.
  const jobs = [
    db
      .prepare(
        "UPDATE merchants SET state=?,domain=?,suggestions='',reason='',revision=revision+1,lease='' WHERE id=? AND revision=? AND (?!='refresh' OR (domain=? AND state IN ('verified','auto'))) RETURNING id",
      )
      .bind(
        action === "reject" ? "rejected" : "verified",
        action === "reject" ? null : domain,
        id,
        revision,
        action,
        domain,
      ),
  ];
  // Schedule only if this batch will update the reviewed row. No race with search.
  if (action !== "reject")
    jobs.unshift(
      db
        .prepare(
          "INSERT INTO merchant_images(domain,due) SELECT ?,0 FROM merchants WHERE id=? AND revision=? AND (?!='refresh' OR (domain=? AND state IN ('verified','auto'))) ON CONFLICT(domain) DO UPDATE SET due=0,reason='',lease='' WHERE merchant_images.source IS NOT 'Manual'",
        )
        .bind(domain, id, revision, action, domain),
    );
  const result = await db.batch(jobs);
  return result.at(-1)!.results.length === 1;
}
async function defer(db: D1Database, err: unknown) {
  const time = clock();
  if (!(err instanceof ProviderError))
    return { reason: "Temporary failure", due: time + 1800 };
  const { status, retryAfter } = err;
  if ([400, 404, 422].includes(status))
    return { reason: "No result", due: null };
  const due =
    time +
    (status === 402
      ? 86400
      : status === 202 || status === 429
        ? Math.max(30, retryAfter || 60)
        : 3600);
  if ([401, 402, 403, 429].includes(status))
    await db
      .prepare(
        "INSERT INTO merchant_meta VALUES('resume',?) ON CONFLICT(k) DO UPDATE SET v=max(v,excluded.v)",
      )
      .bind(due)
      .run();
  return {
    reason:
      status === 402
        ? "Out of API credits"
        : status === 429
          ? "Rate limited"
          : status === 202
            ? "Indexing"
            : "Logo.dev " + status,
    due,
  };
}
async function search(db: D1Database, secret: string) {
  const lease = crypto.randomUUID();
  const row = await db
    .prepare(
      "UPDATE merchants SET lease=?,due=unixepoch()+120 WHERE id=(SELECT id FROM merchants WHERE state='search' AND due<=unixepoch() ORDER BY due LIMIT 1) RETURNING *",
    )
    .bind(lease)
    .first<Merchant>();
  if (!row) return false;
  let domain = null,
    reason = "Check website",
    due: number | null = null;
  let suggestions = "";
  try {
    const { match, choices } = await discover(row.name, secret);
    domain = match;
    suggestions = choices.join(", ");
    reason = domain
      ? ""
      : suggestions
        ? "Check website"
        : "No matching website";
  } catch (e) {
    ({ reason, due } = await defer(db, e));
  }
  await db.batch([
    db
      .prepare(
        "UPDATE merchants SET state=?,reason=?,domain=?,suggestions=?,due=?,lease='',revision=revision+1 WHERE id=? AND lease=?",
      )
      .bind(
        domain ? "auto" : due ? "search" : "review",
        reason,
        domain,
        suggestions,
        due,
        row.id,
        lease,
      ),
    db
      .prepare(
        "INSERT OR IGNORE INTO merchant_images(domain,due) SELECT domain,0 FROM merchants WHERE id=? AND domain IS NOT NULL",
      )
      .bind(row.id),
  ]);
  return true;
}
async function collect(
  db: D1Database,
  env: MerchantBindings,
  pause: () => Promise<number>,
) {
  const lease = crypto.randomUUID();
  const row = await db
    .prepare(
      "UPDATE merchant_images SET due=unixepoch()+120,lease=? WHERE domain=(SELECT domain FROM merchant_images WHERE source IS NOT 'Manual' AND due<=unixepoch() AND (custom=1 OR EXISTS(SELECT 1 FROM merchants m WHERE m.domain=merchant_images.domain AND state IN ('auto','verified'))) ORDER BY due,custom DESC LIMIT 1) RETURNING *",
    )
    .bind(lease)
    .first<Asset>();
  if (!row) return false;
  let source = "Favicon",
    asset = null,
    reason = "",
    due: number | null = null;
  const issues = new Set<string>();
  let provider = "";
  try {
    let bytes = await favicon(row.domain, env.IMAGES!, (detail) =>
      issues.add(detail),
    );
    // Another download may have hit a provider limit while we fetched the favicon.
    const resume = !bytes && env.LOGO_DEV_SECRET_KEY ? await pause() : 0;
    const secret = resume ? undefined : env.LOGO_DEV_SECRET_KEY;
    if (!bytes && secret) {
      bytes = await download(row.domain, secret, env.IMAGES!, (detail) => {
        provider = "Logo.dev " + detail;
      });
      source = "Logo.dev";
    }
    if (bytes) {
      asset = crypto.randomUUID();
      await env.MERCHANT_ICONS!.put("icons/" + asset, bytes, {
        httpMetadata: { contentType: "image/webp" },
      });
    } else {
      reason = secret
        ? "No suitable icon"
        : env.LOGO_DEV_SECRET_KEY
          ? "Waiting for Logo.dev"
          : "No suitable favicon";
      due = resume || clock() + 604800;
    }
  } catch (e) {
    asset = null;
    ({ reason, due } = await defer(db, e));
  }
  if (!asset) {
    // Keep useful image rejections ahead of routine missing fallback paths.
    const details = [...issues]
      .sort(
        (a, b) =>
          Number(/HTTP 404|non-image/.test(a)) -
          Number(/HTTP 404|non-image/.test(b)),
      )
      .slice(0, 3);
    reason = [
      reason,
      details.length ? "Website: " + details.join(", ") : "",
      provider,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const saved = await db
    .prepare(
      "UPDATE merchant_images SET asset=coalesce(?,asset),source=coalesce(?,source),due=?,reason=?,lease='' WHERE domain=? AND lease=?",
    )
    .bind(asset, asset ? source : null, due, reason, row.domain, lease)
    .run();
  if (asset) {
    const old = saved.meta.changes ? row.asset : asset;
    if (old) await env.MERCHANT_ICONS!.delete("icons/" + old);
  }
  return true;
}
export async function work(
  env: MerchantBindings,
  mode: "single" | "hosted" = "single",
) {
  if (!enabled(env)) return;
  const hosted = mode === "hosted";
  const started = clock();
  const db = env.MERCHANT_DB!;
  await initialize(db);
  const pause = async () =>
    (await db
      .prepare("SELECT v FROM merchant_meta WHERE k='resume' AND v>unixepoch()")
      .first<number>("v")) || 0;
  if (!env.LOGO_DEV_SECRET_KEY) {
    await db
      .prepare(
        "UPDATE merchants SET state='review',reason='Search disabled',revision=revision+1 WHERE state='search' AND lease=''",
      )
      .run();
  } else if (!(await pause())) {
    await db
      .prepare(
        "UPDATE merchants SET state='search',reason='',revision=revision+1 WHERE state='review' AND reason='Search disabled'",
      )
      .run();
    // Serialize provider searches so a rate limit stops the next lookup.
    for (let i = 0; i < (hosted ? 8 : 1); i++) {
      if (i && (clock() - started >= 10 || (await pause()))) break;
      if (!(await search(db, env.LOGO_DEV_SECRET_KEY))) break;
    }
  }
  // Keep standalone installations within the original per-run request budget.
  // Each lane claims one domain at a time via the atomic lease in collect().
  let remaining = hosted ? 20 : 1;
  async function drain() {
    while (remaining > 0 && clock() - started < 40) {
      remaining--;
      if (!(await collect(db, env, pause))) {
        remaining = 0;
        return;
      }
    }
  }
  await Promise.all(Array.from({ length: hosted ? 3 : 1 }, drain));
}
export async function matches(db: D1Database, names: string[]) {
  const ids = names.map((n) => {
    const id = keyOf(
      merchantName(n)
        .replace(/\s+(?:#\s*)?\d{3,}$/, "")
        .trim(),
    );
    return seed.has(id) || candidate(n) ? id : "";
  });
  const rows = await db
    .prepare(
      "SELECT m.id,i.asset FROM merchants m JOIN merchant_images i ON i.domain=m.domain WHERE m.id IN (SELECT value FROM json_each(?)) AND m.state IN ('auto','verified') AND i.asset IS NOT NULL",
    )
    .bind(JSON.stringify(ids))
    .all<{ id: string; asset: string }>();
  const map = new Map(rows.results.map((r) => [r.id, r.asset]));
  return ids.map((id) => map.get(id) ?? null);
}
export async function serve(
  env: MerchantBindings,
  id: string,
  json = false,
  authorizeDomain?: (domain: string) => Promise<boolean>,
) {
  if (enabled(env) && /^[a-f0-9-]{36}$/.test(id)) {
    const published = await env
      .MERCHANT_DB!.prepare(
        "SELECT 1 FROM merchant_images i JOIN merchants m ON m.domain=i.domain WHERE asset=? AND state IN ('auto','verified') LIMIT 1",
      )
      .bind(id)
      .first();
    let authorized = !!published;
    if (!authorized && authorizeDomain) {
      const domain = await env
        .MERCHANT_DB!.prepare(
          "SELECT domain FROM merchant_images WHERE asset=? AND custom=1",
        )
        .bind(id)
        .first<string>("domain");
      if (domain) authorized = await authorizeDomain(domain);
    }
    const file = authorized && (await env.MERCHANT_ICONS!.get("icons/" + id));
    if (file && file.size < 65536) {
      if (json)
        return Response.json({
          data: btoa(
            String.fromCharCode(...new Uint8Array(await file.arrayBuffer())),
          ),
        });
      return new Response(file.body, {
        headers: {
          "Content-Type": "image/webp",
          "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
  }
  return new Response(null, { status: 404 });
}
