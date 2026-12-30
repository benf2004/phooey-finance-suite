import { unzlibSync, zlibSync } from "fflate";
import assets from "./digest-assets.json";

// A Worker has neither Canvas nor system fonts. Keep the renderer bounded to
// one 2x RGB image per household, with only the total and up to five amounts.
// No network, filesystem, recipient or category strings enter the renderer.
const size = 360;
const stride = 1 + size * 3; // PNG filter byte (0), then RGB triplets
const { alphabet, cell, widths } = assets;
let mask: Uint8Array | undefined;
function drawTotal(pixels: Uint8Array, total: string, currency: string) {
  const normalized = total.replace(/\s/g, " ");
  const label = Array.from(normalized).every((c) => alphabet.includes(c))
    ? normalized
    : currency + " " + normalized.replace(/[^0-9.,]/g, "");
  const glyphs = Array.from(label, (c) => alphabet.indexOf(c));
  const width = glyphs.reduce((sum, i) => sum + widths[i] - 1, 0);
  const scale = Math.min(1, 184 / width);
  const alpha = (mask ??= unzlibSync(
    Uint8Array.from(atob(assets.alpha), (c) => c.charCodeAt(0)),
  ));
  let left = (size - width * scale) / 2;
  for (const glyph of glyphs) {
    const advance = widths[glyph] - 1;
    for (let y = 0; y < cell * scale; y++) {
      const row = Math.floor(y / scale) * cell * alphabet.length + glyph * cell;
      for (let x = 0; x < widths[glyph] * scale; x++) {
        const a = alpha[row + 2 + Math.floor(x / scale)] / 255;
        if (!a) continue;
        const index =
          (Math.round((size - cell * scale) / 2) + y) * stride +
          1 +
          3 * (Math.round(left) + x);
        pixels[index] = 255 - 234 * a;
        pixels[index + 1] = 255 - 221 * a;
        pixels[index + 2] = 255 - 199 * a;
      }
    }
    left += advance * scale;
  }
}

// PNG chunks have a big-endian length and CRC-32 over the type and payload.
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(data.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  let crc = -1;
  for (const byte of out.subarray(4, 8 + data.length)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(8 + data.length, ~crc);
  return out;
}

function png(pixels: Uint8Array) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header.set([8, 2], 8); // 8-bit truecolor
  const chunks = [
    chunk("IHDR", header),
    chunk("IDAT", zlibSync(pixels, { level: 4 })),
    chunk("IEND", new Uint8Array()),
  ];
  let binary = "\x89PNG\r\n\x1a\n";
  for (const bytes of chunks)
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export const wordmark = {
  filename: "phooey.png",
  type: "image/png",
  disposition: "inline" as const,
  contentId: "phooey-logo",
  content: assets.logo,
};

export function categoryDonut(
  rows: { amount: number; color: string }[],
  total: string,
  currency: string,
) {
  const sum = rows.reduce((n, row) => n + row.amount, 0);
  const turn = 2 * Math.PI;
  let angle = 0;
  const slices = rows.map(({ amount, color }) => {
    const start = angle;
    const span = (turn * amount) / sum;
    angle += span;
    // Limit the separator on tiny slices and avoid a seam for one category.
    const gap = rows.length === 1 ? 0 : Math.min(span / 5, 1 / 66);
    return { start, end: angle, gap, rgb: parseInt(color.slice(1), 16) };
  });
  const pixels = new Uint8Array(stride * size).fill(255);
  for (let y = 0; y < size; y++) {
    pixels[y * stride] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - size / 2,
        dy = y + 0.5 - size / 2;
      const r = Math.sqrt(dx * dx + dy * dy);
      if (r < 106.5 || r > 157.5) continue;
      const theta = (Math.atan2(dx, -dy) + turn) % turn;
      const slice = slices.find((s) => theta < s.end)!;
      const edge = slice.gap
        ? (Math.min(theta - slice.start, slice.end - theta) - slice.gap) * r
        : 1;
      // One pixel of antialiasing around the two circles and each separator.
      const a = Math.max(0, Math.min(1, r - 106.5, 157.5 - r, edge + 0.5));
      const i = y * stride + 1 + x * 3;
      for (let channel = 0; channel < 3; channel++) {
        const value = (slice.rgb >>> (16 - 8 * channel)) & 255;
        pixels[i + channel] = 255 - (255 - value) * a;
      }
    }
  }
  drawTotal(pixels, total, currency);
  return {
    filename: "categories.png",
    type: "image/png",
    disposition: "inline" as const,
    contentId: "budget-categories",
    content: png(pixels),
  };
}
