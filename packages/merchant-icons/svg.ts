import { initWasm, Resvg } from "@resvg/resvg-wasm";
// Wrangler and the Cloudflare Vite plugin provide a precompiled Worker module.
import wasm from "@resvg/resvg-wasm/index_bg.wasm";

let initialized: Promise<void> | undefined;

// Render a small, static mark only. Never serve SVG markup to a browser or
// resolve embedded resources. Bound both parser input and the render surface.
export async function rasterize(bytes: Uint8Array) {
  if (bytes.length > 128_000) return null;
  const svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (
    !/<svg[\s>]/i.test(svg) ||
    /<!DOCTYPE|<!ENTITY|<(?:[\w.-]+:)?(?:script|image|foreignObject|filter|animate\w*|set|pattern)\b|\son\w+\s*=|@import|(?:href\s*=|url\()\s*["']?\s*(?!["'#\s])/i.test(
      svg,
    )
  )
    return null;
  await (initialized ??= initWasm(wasm));
  const tree = new Resvg(svg, {
    fitTo: { mode: "width", value: 96 },
    font: { loadSystemFonts: false },
  });
  try {
    if (
      !tree.width ||
      !tree.height ||
      Math.max(tree.width, tree.height) >
        8 * Math.min(tree.width, tree.height) ||
      tree.imagesToResolve().length
    )
      return null;
    const rendered = tree.render();
    try {
      return rendered.asPng();
    } finally {
      rendered.free();
    }
  } finally {
    tree.free();
  }
}
