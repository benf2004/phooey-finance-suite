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
// Never store raw exceptions, API responses, URLs or credentials.
type Report = (reason: string) => void;
class ReadError extends Error {}
function failure(error: unknown) {
  if (error instanceof ReadError) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  return "request failed";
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
      throw new ReadError(
        !response.ok
          ? "HTTP " + response.status
          : response.body
            ? "too large"
            : "empty response",
      );
    }
    return {
      url,
      bytes: await bounded(response, limit),
      type: response.headers.get("content-type")?.split(";")[0] || "",
    };
  }
  throw new ReadError("redirect limit");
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
      throw new ReadError("too large");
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
  report?: Report,
) {
  let stage = "API";
  try {
    const data = await api(
      "brands/logo?domain=" + encodeURIComponent(domain),
      secret,
    );
    if (typeof data?.url !== "string" || !data.url) {
      report?.("API returned no image URL");
      return null;
    }
    stage = "download";
    const url = new URL(data.url);
    url.searchParams.set("format", "webp");
    url.searchParams.set("size", "96");
    const file = await read(url, 512000);
    return await normalize(file.bytes, images, report);
  } catch (error) {
    report?.(
      stage +
        " " +
        (error instanceof ProviderError
          ? "HTTP " + error.status
          : failure(error)),
    );
    throw error;
  }
}
export async function normalize(
  bytes: Uint8Array,
  images: ImagesBinding,
  report?: Report,
) {
  const reject = (reason: string) => {
    report?.(reason);
    return null;
  };
  const input = () => new Response(bytes.slice()).body!;
  const info = await images.info(input()).catch(() => null);
  if (!info || !("width" in info)) return reject("unreadable image");
  const side = Math.max(info.width, info.height);
  const short = Math.min(info.width, info.height);
  // Full-resolution wordmarks may have only 12–15 rows of content
  // before padding. Keep a 16px floor for low-resolution icons.
  if (short < (side >= 96 ? 12 : 16) || side > 2048 || side > 8 * short)
    return reject("unsupported dimensions " + info.width + "×" + info.height);
  const render = async (
    width: number,
    format: "rgba" | "image/png" | "image/webp",
  ) => {
    const output = await images
      .input(input())
      .transform({
        width,
        height: width,
        fit: "pad",
        background: "rgba(0,0,0,0)",
      })
      .output({ format, anim: false });
    return new Uint8Array(await output.response().arrayBuffer());
  };
  // Ignore hidden RGB in transparent pixels. A flat swatch is not a mark.
  // Some Images runtimes reject raw output or return an encoded image.
  // Sample a binding-generated PNG in either case, never remote PNG bytes.
  let sample = await render(16, "rgba").catch(() => null);
  if (sample?.length !== 1024)
    sample = await render(16, "image/png")
      .then(thumbnail)
      .catch(() => null);
  if (!sample) return reject("thumbnail failed");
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
  if (visible < 8 || (visible >= 252 && max - min < 10))
    return reject("blank or flat image");
  const result = await render(Math.min(side, 96), "image/webp").catch(
    () => null,
  );
  if (!result) return reject("WebP conversion failed");
  const tag = new TextDecoder().decode(result.slice(0, 12));
  return tag.startsWith("RIFF") && tag.endsWith("WEBP") && result.length < 65536
    ? result
    : reject("invalid WebP output");
}
// Try the best three usable ICO frames. A corrupt large frame must not
// prevent a smaller PNG or a lower-depth bitmap from being considered.
function* frames(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22 || view.getUint32(0) !== 256) {
    yield bytes;
    return;
  }
  const entries = [];
  for (let j = 0; j < Math.min(view.getUint16(4, true), 64); j++) {
    const offset = 6 + j * 16;
    if (offset + 16 > bytes.length) break;
    const width = bytes[offset] || 256;
    const start = view.getUint32(offset + 12, true),
      size = view.getUint32(offset + 8, true);
    if (
      width < 16 ||
      width !== (bytes[offset + 1] || 256) ||
      size < 8 ||
      start + size > bytes.length
    )
      continue;
    const png = view.getUint32(start) === 0x89504e47;
    if (!png && (size < 40 || view.getUint32(start, true) !== 40)) continue;
    const depth = png ? 33 : view.getUint16(start + 14, true);
    entries.push({
      width,
      depth,
      png,
      data: bytes.subarray(start, start + size),
    });
  }
  let count = 0;
  for (const entry of entries.sort(
    (a, b) => b.width - a.width || b.depth - a.depth,
  )) {
    const frame = entry.png ? entry.data : iconBitmap(entry.data, entry.width);
    if (frame) {
      yield frame;
      if (++count === 3) break;
    }
  }
}
export async function favicon(
  domain: string,
  images: ImagesBinding,
  report?: Report,
) {
  if (!publicDomain(domain)) return null;
  const bare = domain.replace(/^www\./, "");
  // Try the supplied host first. Only probe its counterpart after a miss.
  const alternate = domain === bare ? "www." + bare : bare;
  const visited = new Set<string>();
  for (const host of [domain, alternate]) {
    if (!publicDomain(host)) continue;
    const icon = await fromHost(host, images, visited, report).catch(() => {
      report?.("page parsing failed");
      return null;
    });
    if (icon) return icon;
  }
  return null;
}

async function fromHost(
  domain: string,
  images: ImagesBinding,
  visited: Set<string>,
  report?: Report,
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
  const page = await read(root, 1024000).catch((error) => {
    report?.("page " + failure(error));
    return null;
  });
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
        /default[-_]favicon|placeholder|\/favicon\.ico\.png$/i.test(
          file.url.pathname,
        )
      ) {
        report?.("placeholder image");
        continue;
      }
      if (
        file.type.toLowerCase() === "image/svg+xml" ||
        (/\.svg$/i.test(file.url.pathname) &&
          /^(?:application\/octet-stream|text\/plain)$/.test(file.type))
      ) {
        const { rasterize } = await import("./svg");
        const png = await rasterize(file.bytes).catch(() => null);
        if (!png) {
          report?.("unsupported SVG");
          continue;
        }
        const icon = await normalize(png, images, report);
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
      ) {
        report?.("non-image response");
        continue;
      }
      let decoded = false;
      for (const frame of frames(file.bytes)) {
        decoded = true;
        const icon = await normalize(frame, images, report);
        if (icon) return icon;
      }
      if (!decoded) report?.("unsupported ICO");
    } catch (error) {
      report?.("icon " + failure(error));
    }
  }
  return null;
}
