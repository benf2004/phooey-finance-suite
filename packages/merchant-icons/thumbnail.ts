// The local Images emulator doesn't support raw RGBA. Read only a tiny
// non-interlaced, truecolor PNG made by the binding, never the remote file.
export async function thumbnail(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const channels = png[25] === 6 ? 4 : png[25] === 2 ? 3 : 0;
  if (
    !channels ||
    png.length > 8192 ||
    view.getUint32(0) !== 0x89504e47 ||
    view.getUint32(16) !== 16 ||
    view.getUint32(20) !== 16 ||
    png[24] !== 8 ||
    png[28] !== 0
  )
    throw Error("Unexpected thumbnail");
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let i = 8; i + 12 <= png.length;) {
    const len = view.getUint32(i);
    if (view.getUint32(i + 4) === 0x49444154)
      parts.push(png.slice(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const stream = new Blob(parts)
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  const stride = 16 * channels;
  if (raw.length !== (stride + 1) * 16) throw Error("Invalid thumbnail");
  const rgba = new Uint8Array(1024).fill(255);
  for (let y = 0; y < 16; y++) {
    const line = y * (stride + 1);
    const filter = raw[line];
    if (filter > 4) throw Error("Invalid PNG filter");
    for (let x = 0; x < stride; x++) {
      const pos = line + 1 + x;
      const a = x >= channels ? raw[pos - channels] : 0;
      const b = y ? raw[pos - stride - 1] : 0;
      const c = y && x >= channels ? raw[pos - stride - 1 - channels] : 0;
      // Reverse the five PNG row filters, including the Paeth predictor.
      const da = Math.abs(b - c),
        db = Math.abs(a - c),
        dc = Math.abs(a + b - 2 * c);
      const predictor = da <= db && da <= dc ? a : db <= dc ? b : c;
      raw[pos] += [0, a, b, (a + b) >> 1, predictor][filter];
      rgba[y * 64 + Math.floor(x / channels) * 4 + (x % channels)] = raw[pos];
    }
  }
  return rgba;
}
