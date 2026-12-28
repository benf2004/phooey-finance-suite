import { iconBitmap } from "./ico";
import { thumbnail } from "./thumbnail";
// No session headers, cookies or referrers enter discovery. Ordinary Workers
// fetch uses the public Internet, never a private-network or service binding.
import { publicDomain } from "./domain";
export { publicDomain };
function safe(url: URL) {
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !publicDomain(url.hostname)
  )
    throw Error("Invalid public website");
  return url;
}
type FileData = { url: URL; bytes: Uint8Array; type: string };
async function read(
  url: URL,
  limit: number,
  headers?: HeadersInit,
): Promise<FileData> {
  for (let i = 0; i < 4; i++) {
    const response = await fetch(safe(url), {
      redirect: "manual",
      signal: AbortSignal.timeout(4500),
      headers,
    });
    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.has("location") &&
      !headers
    ) {
      await response.body?.cancel();
      url = new URL(response.headers.get("location")!, url);
      continue;
    }
    if (headers && response.status === 202) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const payload = await bounded(response, limit);
      let delay = retryAfter;
      try {
        delay ||= Number(
          JSON.parse(new TextDecoder().decode(payload)).metadata?.pending
            ?.retry_after_seconds,
        );
      } catch {
        /* empty response */
      }
      throw new ProviderError(202, delay);
    }
    if (headers && response.status !== 200) {
      await response.body?.cancel();
      throw new ProviderError(
        response.status,
        Number(response.headers.get("retry-after")),
      );
    }
    if (
      !response.ok ||
      !response.body ||
      Number(response.headers.get("content-length")) > limit
    ) {
      await response.body?.cancel();
      throw Error("Unavailable");
    }
    return {
      url,
      bytes: await bounded(response, limit),
      type: response.headers.get("content-type")?.split(";")[0] || "",
    };
  }
  throw Error("Redirect limit");
}
async function bounded(response: Response, limit: number) {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader(),
    buffer = new Uint8Array(limit);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      await reader.cancel();
      throw Error("Too large");
    }
    buffer.set(value, size);
    size += value.length;
  }
  return buffer.slice(0, size);
}
export class ProviderError extends Error {
  constructor(
    public status: number,
    public retryAfter = 0,
  ) {
    super("Logo.dev unavailable");
  }
}
async function api(path: string, secret: string) {
  const file = await read(new URL("https://api.logo.dev/v2/" + path), 64000, {
    Authorization: "Bearer " + secret,
  });
  return JSON.parse(new TextDecoder().decode(file.bytes)).data;
}
export const keyOf = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[.\s'’\-]+/g, "");
export async function discover(name: string, secret: string) {
  const rows: unknown = await api(
    "search?method=match&q=" + encodeURIComponent(name),
    secret,
  );
  if (!Array.isArray(rows)) throw Error("Invalid results");
  const domains = new Set<string>(),
    choices = new Set<string>();
  for (const row of rows) {
    if (publicDomain(row?.domain)) choices.add(row.domain);
    if (
      typeof row?.name === "string" &&
      keyOf(row.name) === keyOf(name) &&
      publicDomain(row.domain)
    )
      domains.add(row.domain);
  }
  // A search ranking alone is insufficient. Require a matching site label.
  const domain = [...domains][0];
  const match =
    domains.size === 1 &&
    domain.split(".").length === 2 &&
    keyOf(domain.split(".")[0]) === keyOf(name).replace(/&/g, "and")
      ? domain
      : null;
  return {
    match,
    choices: match ? [] : [...new Set([...domains, ...choices])].slice(0, 3),
  };
}
export async function download(
  domain: string,
  secret: string,
  images: ImagesBinding,
) {
  const data = await api(
    "brands/logo?domain=" + encodeURIComponent(domain),
    secret,
  );
  if (typeof data?.url !== "string") return null;
  const url = new URL(data.url);
  url.searchParams.set("format", "webp");
  url.searchParams.set("size", "96");
  return normalize((await read(url, 512000)).bytes, images);
}
export async function normalize(bytes: Uint8Array, images: ImagesBinding) {
  const input = () => new Response(bytes.slice()).body!;
  const info = await images.info(input());
  if (
    !("width" in info) ||
    info.width !== info.height ||
    info.width < 16 ||
    info.width > 2048
  )
    return null;
  const render = async (
    width: number,
    format: "rgba" | "image/png" | "image/webp",
  ) => {
    const output = await images
      .input(input())
      .transform({ width, height: width, fit: "scale-down" })
      .output({ format, anim: false });
    return new Uint8Array(await output.response().arrayBuffer());
  };
  // Ignore hidden RGB in transparent pixels. A flat swatch is not a mark.
  const sample = await render(16, "rgba").catch(async (err) => {
    if (!String(err).includes("9520") && !String(err).includes("local mode"))
      throw err;
    return thumbnail(await render(16, "image/png"));
  });
  if (sample.length !== 1024) return null;
  let visible = 0,
    min = 255,
    max = 0;
  for (let i = 0; i < sample.length; i += 4) {
    if (sample[i + 3] < 32) continue;
    visible++;
    const y = (sample[i] * 3 + sample[i + 1] * 6 + sample[i + 2]) / 10;
    min = Math.min(min, y);
    max = Math.max(max, y);
  }
  if (visible < 8 || (visible >= 252 && max - min < 10)) return null;
  const result = await render(Math.min(info.width, 96), "image/webp");
  const tag = new TextDecoder().decode(result.slice(0, 12));
  return tag.startsWith("RIFF") && tag.endsWith("WEBP") && result.length < 65536
    ? result
    : null;
}
// Modern ICO files often carry several PNG representations. Prefer the
// largest square entry and still verify the real dimensions in Images.
function embeddedPng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22 || view.getUint32(0) !== 256) return bytes;
  let best = 0,
    bitmapSize = 0,
    bitmap: Uint8Array | undefined,
    result = bytes;
  for (let j = 0; j < Math.min(view.getUint16(4, true), 64); j++) {
    const offset = 6 + j * 16;
    if (offset + 16 > bytes.length) break;
    const width = bytes[offset] || 256;
    const start = view.getUint32(offset + 12, true),
      size = view.getUint32(offset + 8, true);
    if (
      width > bitmapSize &&
      width === (bytes[offset + 1] || 256) &&
      size >= 40 &&
      start + size <= bytes.length &&
      view.getUint32(start, true) === 40
    ) {
      bitmapSize = width;
      bitmap = bytes.subarray(start, start + size);
    }
    if (
      width > best &&
      width === (bytes[offset + 1] || 256) &&
      size >= 8 &&
      start + size <= bytes.length &&
      view.getUint32(start) === 0x89504e47
    ) {
      best = width;
      result = bytes.subarray(start, start + size);
    }
  }
  if (!best && bitmap) return iconBitmap(bitmap, bitmapSize) ?? result;
  return result;
}
export async function favicon(domain: string, images: ImagesBinding) {
  if (!publicDomain(domain)) return null;
  const bare = domain.replace(/^www\./, "");
  // Try the supplied host first. Only probe its counterpart after a miss.
  const alternate = domain === bare ? "www." + bare : bare;
  const visited = new Set<string>();
  for (const host of [domain, alternate]) {
    if (!publicDomain(host)) continue;
    const icon = await fromHost(host, images, visited).catch(() => null);
    if (icon) return icon;
  }
  return null;
}

async function fromHost(
  domain: string,
  images: ImagesBinding,
  visited: Set<string>,
) {
  const root = safe(new URL("https://" + domain + "/"));
  const choices = new Map<string, number>();
  function add(href: unknown, base: URL, rank: number) {
    if (
      typeof href !== "string" ||
      !href ||
      href.length > 2048 ||
      choices.size > 40
    )
      return;
    try {
      const url = safe(new URL(href, base));
      if (
        /(?:placeholder|default[-_]favicon|blank\.|\/favicon\.ico\.png$)/i.test(
          url.pathname,
        )
      )
        return;
      choices.set(url.href, Math.max(rank, choices.get(url.href) ?? 0));
    } catch {
      /* skip malformed URLs */
    }
  }
  add("/apple-touch-icon.png", root, 10);
  add("/favicon.ico", root, 1);
  const page = await read(root, 1024000).catch(() => null);
  if (page) {
    let manifest = "";
    await new HTMLRewriter()
      .on("link[rel][href]", {
        element(el) {
          const rel = (el.getAttribute("rel") || "").toLowerCase(),
            href = el.getAttribute("href")!;
          if (rel === "manifest") {
            manifest = href;
            return;
          }
          if (
            !/(?:^|\s)(?:apple-touch-icon(?:-precomposed)?|icon)(?:\s|$)/.test(
              rel,
            )
          )
            return;
          const size = parseInt(el.getAttribute("sizes") || "", 10);
          add(
            href,
            page.url,
            size >= 96 ? 100 : rel.includes("apple") ? 90 : size < 64 ? 2 : 40,
          );
        },
      })
      .transform(new Response(page.bytes.slice()))
      .arrayBuffer();
    if (manifest)
      try {
        const file = await read(new URL(manifest, page.url), 64000);
        const icons = JSON.parse(new TextDecoder().decode(file.bytes)).icons;
        if (Array.isArray(icons))
          for (const i of icons.slice(0, 10))
            add(i?.src, file.url, parseInt(i?.sizes) >= 96 ? 95 : 35);
      } catch {
        /* manifest optional */
      }
  }
  for (const [href] of [...choices].sort((a, b) => b[1] - a[1]).slice(0, 5)) {
    if (visited.has(href)) continue;
    visited.add(href);
    try {
      const file = await read(new URL(href), 512000);
      if (
        file.type.toLowerCase() === "image/svg+xml" ||
        (/\.svg$/i.test(file.url.pathname) &&
          /^(?:application\/octet-stream|text\/plain)$/.test(file.type))
      ) {
        const { rasterize } = await import("./svg");
        const png = await rasterize(file.bytes);
        const icon = png && (await normalize(png, images));
        if (icon) return icon;
        continue;
      }
      if (
        !/^image\/(png|jpeg|webp|gif|ico|x-icon|vnd.microsoft\.icon)$/i.test(
          file.type,
        ) &&
        !(
          file.type === "application/octet-stream" &&
          /\.ico$/i.test(file.url.pathname)
        )
      )
        continue;
      const icon = await normalize(embeddedPng(file.bytes), images);
      if (icon) return icon;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}
