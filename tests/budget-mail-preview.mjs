// Run only on the synthetic, simulated Cloudflare message in budget-mail-worker.
// Browsers lack MIME parts, so resolve the actual CID bytes locally for review.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function preview(mail, directory) {
  await mkdir(directory, { recursive: true });
  const font = await readFile(
    "apps/budget/src/client/assets/dm-sans-latin.woff2",
    "base64",
  );
  const browser = await chromium.launch({
    channel: "chrome",
    args: ["--disable-gpu"],
  });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 2 });
    const requests = [];
    await page.route("**/*", (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    await writeFile(join(directory, "digest.txt"), mail.text);
    for (const mode of ["default", "dm-sans", "images-off", "no-styles"]) {
      let html = mail.html;
      for (const image of mail.attachments) {
        html = html.replace(
          "cid:" + image.contentId,
          mode === "images-off"
            ? "data:,"
            : "data:image/png;base64," + image.content,
        );
      }
      if (mode === "no-styles")
        html = html.replace(/<style>[\s\S]+?<\/style>/, "");
      assert.ok(!html.includes('src="cid:'));
      if (mode === "default")
        await writeFile(join(directory, "digest.html"), html);
      for (const width of [750, 570, 501, 390, 320]) {
        await page.setViewportSize({ width, height: 500 });
        await page.goto("about:blank");
        await page.setContent(html);
        // Simulate a client with DM Sans installed. No font ships in the email.
        if (mode === "dm-sans")
          await page.evaluate(async (source) => {
            const face = new FontFace(
              "DM Sans",
              "url(data:font/woff2;base64," + source + ")",
              { weight: "100 1000" },
            );
            document.fonts.add(await face.load());
            await document.fonts.ready;
          }, font);
        const stats = await page.evaluate(() => ({
          height: document.body.scrollHeight,
          width: document.documentElement.scrollWidth,
          images: [...document.images].map((i) => i.naturalWidth),
          text: document.body.innerText,
          wrapped: [...document.querySelectorAll(".other")]
            .filter((n) => n.offsetHeight > 40)
            .map((n) => n.textContent),
        }));
        assert.equal(stats.width, width, mode + " overflow at " + width);
        assert.deepEqual(
          stats.images,
          mode === "images-off" ? [0, 0] : [291, 360],
        );
        assert.deepEqual(stats.wrapped, [], mode + " split number at " + width);
        for (const value of [
          "$480.15",
          "Groceries",
          "$177.40",
          "$32.60",
          "Current spending limits",
          "$7.85 over",
          "Unsubscribe",
        ])
          assert.ok(stats.text.includes(value));
        if (width !== 750 && width !== 390) continue;
        await page.setViewportSize({ width, height: stats.height });
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        await page.screenshot({
          path: join(
            directory,
            "digest-" +
              (width === 750 ? "desktop" : "mobile") +
              "-" +
              mode +
              ".png",
          ),
        });
      }
    }
    assert.deepEqual(requests, []);
  } finally {
    await browser.close();
  }
}
