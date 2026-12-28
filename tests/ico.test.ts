import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { iconBitmap } from "../packages/merchant-icons/ico";

// Odd width forces padding on both the pixel and transparency planes.
const size = 17;
function frame(depth: number, count = 0, rgb565 = false) {
  const colors = depth <= 8 ? count || 1 << depth : 0;
  const offset = 40 + 4 * colors + (rgb565 ? 12 : 0);
  const stride = Math.ceil((size * depth) / 32) * 4;
  const mask = offset + size * stride;
  const bytes = Buffer.alloc(mask + 4 * size);
  bytes.writeUInt32LE(40);
  bytes.writeUInt32LE(size, 4);
  bytes.writeUInt32LE(size * 2, 8);
  bytes.writeUInt16LE(1, 12);
  bytes.writeUInt16LE(depth, 14);
  bytes.writeUInt32LE(count, 32);
  if (rgb565) {
    bytes.writeUInt32LE(3, 16);
    bytes.writeUInt32LE(0xf800, 40);
    bytes.writeUInt32LE(0x07e0, 44);
    bytes.writeUInt32LE(0x001f, 48);
  }
  return { bytes, offset, top: offset + (size - 1) * stride, mask };
}

function decode(bytes: Buffer) {
  const png = iconBitmap(bytes, size)!;
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect(png.readUInt32BE(16)).toBe(size);
  const rgba = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  return (x: number, y: number) => {
    const pos = (size * 4 + 1) * y + 1 + 4 * x;
    return [...rgba.subarray(pos, pos + 4)];
  };
}

it.each([1, 4, 8])(
  "unpacks %i-bit indices and applies the bottom-up transparency mask",
  (depth) => {
    const { bytes, top, mask } = frame(depth, depth === 8 ? 2 : 0);
    bytes.set([3, 2, 1, 0, 60, 50, 40, 0], 40);
    bytes[top] = 1 << (8 - depth);
    bytes[top + 2 * depth] = 1 << (8 - depth);
    bytes[mask + (size - 1) * 4 + 2] = 0x80;
    const pixel = decode(bytes);
    expect(pixel(0, 0)).toEqual([40, 50, 60, 255]);
    expect(pixel(1, 0)).toEqual([1, 2, 3, 255]);
    expect(pixel(16, 0)).toEqual([40, 50, 60, 0]);
    expect(pixel(16, 16)).toEqual([1, 2, 3, 255]);
  },
);

it.each([false, true])(
  "converts 16-bit BGR channels (RGB565 = %s)",
  (rgb565) => {
    const { bytes, top } = frame(16, 0, rgb565);
    bytes.writeUInt16LE(rgb565 ? 0xf800 : 0x7c00, top);
    bytes.writeUInt16LE(rgb565 ? 0x07e0 : 0x03e0, top + 2);
    bytes.writeUInt16LE(31, top + 4);
    const pixel = decode(bytes);
    expect(pixel(0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(1, 0)).toEqual([0, 255, 0, 255]);
    expect(pixel(2, 0)).toEqual([0, 0, 255, 255]);
  },
);

it.each([24, 32])(
  "respects padding and the mask in %i-bit BGR frames without alpha",
  (depth) => {
    const { bytes, offset, top, mask } = frame(depth);
    bytes.set([255, 15, 0], offset);
    bytes.set([0, 10, 255], top);
    bytes[mask] = 0x80;
    const pixel = decode(bytes);
    expect(pixel(0, 0)).toEqual([255, 10, 0, 255]);
    expect(pixel(0, 16)).toEqual([0, 15, 255, 0]);
  },
);

it("prefers defined BGRA alpha with or without a legacy mask", () => {
  const { bytes, top, mask } = frame(32);
  bytes.set([3, 2, 1, 128], top);
  bytes.fill(255, mask);
  for (const data of [bytes, bytes.subarray(0, mask)]) {
    const pixel = decode(data);
    expect(pixel(0, 0)).toEqual([1, 2, 3, 128]);
    expect(pixel(1, 0)).toEqual([0, 0, 0, 0]);
  }
});

it("rejects truncated rows, invalid palettes, unsupported encodings and unsafe dimensions", () => {
  const { bytes, offset } = frame(4, 2);
  expect(iconBitmap(bytes.subarray(0, -1), size)).toBeNull();
  bytes[offset] = 0x20;
  expect(iconBitmap(bytes, size)).toBeNull();
  bytes.writeUInt32LE(17, 32);
  expect(iconBitmap(bytes, size)).toBeNull();
  const rgb = frame(24).bytes;
  for (const n of [0, 16, 17.5, 257, NaN])
    expect(iconBitmap(rgb, n)).toBeNull();
  rgb.writeUInt32LE(1, 16);
  expect(iconBitmap(rgb, size)).toBeNull();
  const bits = frame(16, 0, true).bytes;
  bits.writeUInt32LE(0, 44);
  expect(iconBitmap(bits, size)).toBeNull();
});
