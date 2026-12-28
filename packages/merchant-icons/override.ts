import type { MerchantBindings } from "./catalog";
import { normalize, publicDomain } from "./source";

export class OverrideError extends Error {}

async function prepare(file: File, images: ImagesBinding) {
  if (
    !file.size ||
    file.size > 1024 * 1024 ||
    !/^image\/(png|jpeg|webp)$/.test(file.type)
  )
    throw new OverrideError("Choose a PNG, JPEG or WebP up to 1 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const signature = new DataView(bytes.buffer);
  const raster =
    bytes.length >= 12 &&
    (signature.getUint32(0) === 0x89504e47 ||
      signature.getUint16(0) === 0xffd8 ||
      (signature.getUint32(0) === 0x52494646 &&
        signature.getUint32(8) === 0x57454250));
  const icon = raster && (await normalize(bytes, images).catch(() => null));
  if (!icon)
    throw new OverrideError(
      "Try a clearer PNG, JPEG or WebP. A square image from 16 to 2048 pixels works best.",
    );
  return icon;
}

// The admin edits a published domain, never a customer's private payee.
// Pin the previous asset as well as the row revision across the R2 write.
export async function setOverride(
  env: MerchantBindings,
  id: string,
  revision: number,
  domain: string,
  file: File | null,
): Promise<boolean> {
  const { MERCHANT_DB: db, MERCHANT_ICONS: bucket, IMAGES: images } = env;
  if (!db || !bucket || !images || !publicDomain(domain)) return false;
  const approved =
    "SELECT 1 FROM merchants WHERE id=? AND revision=? AND domain=? AND state IN ('auto','verified')";
  const expected = [id, revision, domain];
  const current = await db
    .prepare(
      `SELECT asset,source FROM merchant_images WHERE domain=? AND EXISTS(${approved})`,
    )
    .bind(domain, ...expected)
    .first<{ asset: string | null; source: string | null }>();
  if (!current || (!file && current.source !== "Manual")) return false;

  const asset = file ? crypto.randomUUID() : null;
  if (file) {
    const icon = await prepare(file, images);
    await bucket.put("icons/" + asset, icon, {
      httpMetadata: { contentType: "image/webp" },
    });
  }
  // Cancel any collector lease. All aliases of this domain must observe the
  // same revision change, including edits from another open admin tab.
  const [write] = await db.batch([
    db
      .prepare(
        `UPDATE merchant_images SET asset=?,source=?,due=?,reason='',lease=''
      WHERE domain=? AND asset IS ? AND EXISTS(${approved}) RETURNING domain`,
      )
      .bind(
        asset,
        file ? "Manual" : null,
        file ? null : 0,
        domain,
        current.asset,
        ...expected,
      ),
    db
      .prepare(
        `UPDATE merchants SET revision=revision+1
      WHERE domain=? AND state IN ('auto','verified') AND EXISTS(${approved})
      AND EXISTS(SELECT 1 FROM merchant_images WHERE domain=? AND asset IS ?)`,
      )
      .bind(domain, ...expected, domain, asset),
  ]);
  const saved = write.results.length === 1;
  const obsolete = saved ? current.asset : asset;
  if (obsolete) await bucket.delete("icons/" + obsolete);
  return saved;
}
