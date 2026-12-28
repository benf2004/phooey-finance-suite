// Build-time only. Use the same IDs, ordering, search terms and Lucide components
// as the web picker. No React or image processing code ships in the app.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { avatarColors } from "../../../../packages/shared/avatar-color";
import {
  fluentGlyph,
  iconCatalog,
} from "../../../../packages/shared/icons/catalog";
import { colors, known, symbols } from "../../src/categorySymbols";

async function build(resources: string) {
  const options = iconCatalog("budget", Object.keys(symbols)).map((option) => ({
    ...option,
    symbol: fluentGlyph(option.id) ?? "lucide:" + option.id,
  }));
  const images: Record<string, string> = {};
  for (const [id, Icon] of Object.entries(symbols)) {
    // A transparent template at 3x a 44 pt target. SwiftUI supplies the tint.
    const svg = renderToStaticMarkup(
      createElement(Icon, { size: 132, strokeWidth: 2.25, color: "black" }),
    );
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    images["lucide:" + id] = png.toString("base64");
  }
  writeFileSync(
    join(resources, "CategoryIcons.json"),
    JSON.stringify({ options, images, known, colors, avatarColors }),
  );
  const lucide = dirname(require.resolve("lucide-react/package.json"));
  writeFileSync(
    join(resources, "CategoryIconLicenses.txt"),
    [
      readFileSync(join(lucide, "LICENSE"), "utf8"),
      readFileSync("../../../packages/shared/icons/LICENSE.txt", "utf8"),
    ].join("\n\n"),
  );
}

build(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
