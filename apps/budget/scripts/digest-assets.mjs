// Run from the repository root after updating the Budget logo or DM Sans.
// Only these fixed assets are pre-rendered. No real figures enter this build.
import { chromium } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import sharp from "sharp";

const assets = "apps/budget/src/client/assets/";
const logo = await sharp(assets + "phooey.svg", { density: 216 })
  .resize(291)
  .png()
  .toBuffer();
const generatedBy = "node apps/budget/scripts/digest-assets.mjs";
await writeFile(
  "packages/shared/phooey-wordmark.json",
  JSON.stringify({
    generatedBy,
    svg: (await readFile(assets + "phooey.svg", "utf8")).trim(),
    png: logo.toString("base64"),
  }, null, 2) + "\n",
);
const font = await readFile(assets + "dm-sans-latin.woff2", "base64");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const glyphs = await page.evaluate(async (font) => {
    const face = new FontFace(
      "DM Sans",
      "url(data:font/woff2;base64," + font + ")",
      { weight: "100 1000" },
    );
    document.fonts.add(await face.load());
    const canvas = document.createElement("canvas");
    const alphabet = "0123456789.,$£€¥ ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const cell = 52;
    canvas.width = alphabet.length * cell;
    canvas.height = cell;
    const ctx = canvas.getContext("2d");
    ctx.font = "650 44px 'DM Sans'";
    const widths = Array.from(alphabet, (ch, i) => {
      ctx.fillText(ch, cell * i + 2, 41);
      return Math.round(ctx.measureText(ch).width);
    });
    const alpha = ctx
      .getImageData(0, 0, canvas.width, cell)
      .data.filter((_, i) => i % 4 === 3);
    return { alphabet, widths, cell, alpha: Array.from(alpha) };
  }, font);
  await writeFile(
    "apps/budget/src/server/digest-assets.json",
    JSON.stringify(
      {
        generatedBy,
        ...glyphs,
        alpha: deflateSync(Buffer.from(glyphs.alpha), { level: 9 }).toString(
          "base64",
        ),
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  await browser.close();
}
