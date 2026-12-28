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

// ICO stores two bottom-up DIBs in each bitmap entry. The packed color
// rows and the one-bit transparency rows are independently DWORD aligned.
export function iconBitmap(frame: Uint8Array, size: number) {
  if (!Number.isInteger(size) || size < 16 || size > 256 || frame.length < 40)
    return null;
  const info = new DataView(frame.buffer, frame.byteOffset, frame.length);
  const depth = info.getUint16(14, true);
  const compression = info.getUint32(16, true);
  const colors = info.getUint32(32, true);
  if (
    info.getUint32(0, true) !== 40 ||
    info.getUint32(4, true) !== size ||
    info.getUint32(8, true) !== size * 2 ||
    info.getUint16(12, true) !== 1 ||
    ![1, 4, 8, 16, 24, 32].includes(depth) ||
    colors > (depth <= 8 ? 1 << depth : 0)
  )
    return null;

  // BI_RGB uses RGB555 at 16 bits. Also accept the two common explicit
  // 16-bit mask layouts. Reject RLE and arbitrary channel masks.
  let rgb565 = false;
  if (compression !== 0) {
    if (compression !== 3 || depth !== 16 || frame.length < 52) return null;
    const red = info.getUint32(40, true),
      green = info.getUint32(44, true);
    rgb565 = red === 0xf800 && green === 0x07e0;
    if (
      (!rgb565 && !(red === 0x7c00 && green === 0x03e0)) ||
      info.getUint32(48, true) !== 0x001f
    )
      return null;
  }

  const palette = depth <= 8 ? colors || 1 << depth : 0;
  const offset = 40 + palette * 4 + (compression === 3 ? 12 : 0);
  const stride = Math.ceil((size * depth) / 32) * 4;
  const mask = offset + stride * size;
  const maskStride = Math.ceil(size / 32) * 4;
  // Modern BGRA icons may omit the legacy AND mask entirely.
  const hasMask = frame.length >= mask + maskStride * size;
  if (!hasMask && !(depth === 32 && frame.length === mask)) return null;
  let hasAlpha = false;
  if (depth === 32)
    for (let i = offset + 3; i < mask; i += 4)
      if (frame[i]) {
        hasAlpha = true;
        break;
      }

  const pixels = new Uint8Array((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const source = size - 1 - y;
    const row = offset + source * stride;
    for (let x = 0; x < size; x++) {
      const out = y * (size * 4 + 1) + 1 + x * 4;
      const bit = x * depth;
      let pos = row + (bit >> 3);
      if (depth <= 8) {
        // Indices start at the most significant bit in each byte. RGBQUAD's
        // final byte is reserved, so only the AND mask controls opacity.
        const index =
          (frame[pos] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        if (index >= palette) return null;
        pos = 40 + index * 4;
      }
      if (depth === 16) {
        const value = info.getUint16(pos, true);
        pixels[out] = Math.round(
          (((value >> (rgb565 ? 11 : 10)) & 31) * 255) / 31,
        );
        const green = rgb565 ? 63 : 31;
        pixels[out + 1] = Math.round((((value >> 5) & green) * 255) / green);
        pixels[out + 2] = Math.round(((value & 31) * 255) / 31);
      } else {
        pixels[out] = frame[pos + 2];
        pixels[out + 1] = frame[pos + 1];
        pixels[out + 2] = frame[pos];
      }
      pixels[out + 3] = hasAlpha
        ? frame[pos + 3]
        : hasMask &&
            frame[mask + source * maskStride + (x >> 3)] & (128 >> (x & 7))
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
