import { Buffer } from "node:buffer";
import { crc32, deflateSync } from "node:zlib";

function chunk(type: string, data: Uint8Array) {
  const buf = Buffer.alloc(data.length + 12);
  buf.writeUInt32BE(data.length);
  buf.write(type, 4, 4, "ascii");
  buf.set(data, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
  return buf;
}

// Small Windows icons often have uncompressed BGRA frames instead of PNGs.
// Only decode an exact, bounded 32-bit BITMAPINFOHEADER with no palette.
export function iconBitmap(frame: Uint8Array, size: number) {
  if (size < 16 || size > 256 || frame.length < 40 + size * size * 4)
    return null;
  const info = new DataView(frame.buffer, frame.byteOffset, frame.length);
  if (
    info.getUint32(0, true) !== 40 ||
    info.getUint32(4, true) !== size ||
    info.getUint32(8, true) !== size * 2 ||
    info.getUint16(12, true) !== 1 ||
    info.getUint16(14, true) !== 32 ||
    info.getUint32(16, true) !== 0 ||
    info.getUint32(32, true) !== 0
  )
    return null;
  const pixels = new Uint8Array((size * 4 + 1) * size);
  const mask = 40 + size * size * 4,
    stride = Math.ceil(size / 32) * 4;
  let hasAlpha = false;
  for (let i = 43; i < mask; i += 4)
    if (frame[i]) {
      hasAlpha = true;
      break;
    }
  for (let y = 0; y < size; y++) {
    const source = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const pos = 40 + (source * size + x) * 4;
      const out = y * (size * 4 + 1) + 1 + x * 4;
      pixels[out] = frame[pos + 2];
      pixels[out + 1] = frame[pos + 1];
      pixels[out + 2] = frame[pos];
      pixels[out + 3] = hasAlpha
        ? frame[pos + 3]
        : frame[mask + source * stride + (x >> 3)] & (128 >> (x % 8))
          ? 0
          : 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", new Uint8Array()),
  ]);
}
