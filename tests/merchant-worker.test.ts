import { readFileSync } from "node:fs";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { expect, it } from "vitest";

it("collects a manifest icon with the local Worker, Images, D1 and R2, without a provider", async () => {
  const requests: string[] = [];
  const icon = readFileSync(
    "apps/budget/ios/PhooeyBudget/Assets.xcassets/AppIcon.appiconset/AppIcon.png",
  );
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: "dist/phooey_finance/index.js",
      compatibilityDate: "2026-11-12",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: { MERCHANT_DB: "catalog" },
      r2Buckets: ["MERCHANT_ICONS"],
      images: { binding: "IMAGES" },
      outboundService(req) {
        const url = new URL(req.url);
        requests.push(url.pathname);
        if (url.pathname === "/")
          return new Response(
            '<link rel="manifest" href="/site.webmanifest"><link rel="icon" href="http://localhost/image">',
            { headers: { "Content-Type": "text/html" } },
          );
        if (url.pathname === "/site.webmanifest")
          return Response.json({
            icons: [{ sizes: "256x256", src: "/square.png" }],
          });
        if (url.pathname === "/square.png")
          return new Response(icon, {
            headers: { "Content-Type": "image/png" },
          });
        return new Response(null, { status: 404 });
      },
    }),
  );
  try {
    const worker = await mf.getWorker();
    if (!("scheduled" in worker) || typeof worker.scheduled !== "function")
      throw Error("Missing scheduled handler");
    await worker.scheduled({ scheduledTime: Date.now(), cron: "*/5 * * * *" });
    const db = await mf.getD1Database("MERCHANT_DB");
    const row = await db
      .prepare(
        "SELECT source,asset,reason FROM merchant_images WHERE due IS NULL OR reason!=''",
      )
      .first<{ source: string; asset: string; reason: string }>();
    expect(requests).toEqual(["/", "/site.webmanifest", "/square.png"]);
    expect(row?.source, row?.reason).toBe("Favicon");
    const bucket = (await mf.getR2Bucket(
      "MERCHANT_ICONS",
    )) as unknown as R2Bucket;
    const object = await bucket.get("icons/" + row?.asset);
    expect(object?.httpMetadata?.contentType).toBe("image/webp");
    expect(object?.size).toBeLessThan(65536);
  } finally {
    await mf.dispose();
  }
});
