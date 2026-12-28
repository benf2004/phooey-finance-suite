import { readdirSync, readFileSync } from "node:fs";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import sharp from "sharp";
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

it.each(["svg", "ico", "wide", "tall", "wordmark"])(
  "rasterizes %s from www and stores only a square WebP",
  async (kind) => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: [
          { type: "ESModule", path: "dist/phooey_finance/index.js" },
          ...readdirSync("dist/phooey_finance/assets")
            .filter((f) => /\.(js|wasm)$/.test(f))
            .map((f) => ({
              type: f.endsWith(".wasm")
                ? ("CompiledWasm" as const)
                : ("ESModule" as const),
              path: "dist/phooey_finance/assets/" + f,
            })),
        ],
        compatibilityDate: "2026-11-12",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: { MERCHANT_DB: "svg" },
        r2Buckets: ["MERCHANT_ICONS"],
        images: { binding: "IMAGES" },
        outboundService(req) {
          const url = new URL(req.url);
          if (
            url.hostname.startsWith("www.") &&
            kind === "ico" &&
            url.pathname === "/favicon.ico"
          ) {
            const file = new Uint8Array(22 + 40 + 16 * 16 * 4);
            file.set([
              0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 40, 4, 0, 0, 22, 0,
              0, 0,
            ]);
            file.set([40, 0, 0, 0, 16, 0, 0, 0, 32, 0, 0, 0, 1, 0, 32, 0], 22);
            for (let i = 62; i < 62 + 16 * 8 * 4; i += 4)
              file.set([0, 120, 220, 255], i);
            return new Response(file, {
              headers: { "content-type": "image/x-icon" },
            });
          }
          if (url.hostname.startsWith("www.") && kind !== "ico") {
            if (url.pathname === "/")
              return new Response('<link rel="icon" href="/logo.svg">');
            if (url.pathname === "/logo.svg")
              return new Response(
                kind === "svg"
                  ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="blue"/></svg>'
                  : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${kind === "wide" ? "117 48" : kind === "wordmark" ? "96 14" : "26 28"}"><rect width="100%" height="100%" fill="blue"/></svg>`,
                { headers: { "content-type": "image/svg+xml" } },
              );
          }
          return new Response(null, { status: 404 });
        },
      }),
    );
    try {
      const worker = await mf.getWorker();
      if (!("scheduled" in worker) || typeof worker.scheduled !== "function")
        throw Error("Missing scheduled handler");
      await worker.scheduled({
        scheduledTime: Date.now(),
        cron: "*/5 * * * *",
      });
      const row = await (
        await mf.getD1Database("MERCHANT_DB")
      )
        .prepare(
          "SELECT source,asset,reason FROM merchant_images WHERE due IS NULL OR reason!=''",
        )
        .first<{ source: string; asset: string; reason: string }>();
      expect(row?.source, row?.reason).toBe("Favicon");
      const object = await (
        (await mf.getR2Bucket("MERCHANT_ICONS")) as unknown as R2Bucket
      ).get("icons/" + row?.asset);
      expect(object?.httpMetadata?.contentType).toBe("image/webp");
      const image = sharp(await object!.arrayBuffer());
      const { width, height, format } = await image.metadata();
      expect(format).toBe("webp");
      expect(width).toBe(height);
      if (kind === "wide" || kind === "tall" || kind === "wordmark") {
        const pixels = await image.ensureAlpha().raw().toBuffer();
        const alpha = (x: number, y: number) => pixels[(y * width + x) * 4 + 3];
        expect(alpha(0, 0)).toBe(0);
        expect(alpha(width / 2, height / 2)).toBe(255);
        expect(alpha(width - 1, height - 1)).toBe(0);
      }
    } finally {
      await mf.dispose();
    }
  },
);
