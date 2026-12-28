import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { app, gatewayFixture, sqlite } from "./fixtures/hosted";
import { issueSession } from "../apps/account/src/control";
import { initialize } from "../packages/merchant-icons/catalog";

const url = app + "/admin?merchants&q=oakleaf&page=1";
const domain = "oakleafcoffee.com";
const webp = new TextEncoder().encode("RIFF0000WEBP");
const upload = () => new File([webp], "logo.webp", { type: "image/webp" });
const put = vi.fn(),
  drop = vi.fn();
let db: ReturnType<typeof sqlite>,
  gateway: ReturnType<typeof gatewayFixture>,
  Cookie: string;

beforeEach(async () => {
  db = sqlite("packages/merchant-icons");
  gateway = gatewayFixture();
  const pixels = new Uint8Array(1024);
  pixels.fill(255, 0, 256);
  Object.assign(gateway.env, {
    MERCHANT_DB: db,
    MERCHANT_ICONS: { put: put.mockReset(), delete: drop.mockReset() },
    IMAGES: {
      info: async () => ({ width: 96, height: 96 }),
      input: () => ({
        transform: () => ({
          output: async ({ format }: { format: string }) => ({
            response: () => new Response(format === "rgba" ? pixels : webp),
          }),
        }),
      }),
    },
  });
  await initialize(db as unknown as D1Database);
  db.raw.exec(`INSERT INTO merchants(id,name,domain,state) VALUES
    ('oakleaf','Oakleaf Coffee','${domain}','verified'),
    ('oakleafbakery','Oakleaf Bakery','${domain}','auto'),
    ('oakleafmarket','Oakleaf Market',NULL,'review');
    INSERT INTO merchant_images(domain,reason,due,custom) VALUES
    ('${domain}','Unexpected <file> format',unixepoch()+400,0),
    ('oakleafprivate.com','Private image',NULL,1)`);
  gateway.db.raw.exec(
    "INSERT INTO customers(id,subject,email) VALUES('admin','admin','admin@example.test'); INSERT INTO account_admins VALUES('admin')",
  );
  Cookie = (await issueSession(gateway.env, "admin", app)).split(";")[0];
});
afterEach(() => {
  db.raw.close();
  gateway.db.raw.close();
});
const page = async () =>
  (await gateway.request(url, { headers: { Cookie } })).text();
const image = () =>
  db.raw
    .prepare("SELECT asset,source,due FROM merchant_images WHERE domain=?")
    .get(domain);
function post(
  action: string,
  revision: number,
  file?: File,
  id = "oakleaf",
  origin = app,
  cookie = Cookie,
  website = domain,
) {
  const fields = new FormData();
  fields.set("id", id);
  fields.set("revision", String(revision));
  fields.set("domain", website);
  fields.set("action", action);
  if (file) fields.set("file", file);
  return gateway.request(url, {
    method: "POST",
    body: fields,
    headers: { Cookie: cookie, Origin: origin },
  });
}
it("offers controls for public matches and safely replaces and removes a shared upload", async () => {
  const directory = await page();
  expect(directory).toContain("Unexpected &lt;file&gt; format");
  expect(directory).toContain("Next check");
  expect(directory).toContain("Private payee uploads still take priority");
  expect(directory).not.toContain("oakleafprivate.com");
  expect(directory).not.toContain("Private image");
  expect(directory.match(/value="upload-icon"/g)).toHaveLength(2);
  const save = await post("upload-icon", 1, upload());
  expect(save.status).toBe(303);
  expect(save.headers.get("Location")).toContain("q=oakleaf&page=1&saved=icon");
  const first = image();
  expect(first).toMatchObject({
    source: "Manual",
    asset: expect.any(String),
    due: null,
  });
  const managed = await page();
  expect(managed).toContain("Replace icon");
  expect(managed).toContain("Remove upload");
  expect(managed).not.toContain("Refresh icon");
  expect(
    (await post("remove-icon", 1, undefined, "oakleafbakery")).status,
  ).toBe(409);
  expect(image()).toEqual(first);
  expect((await post("upload-icon", 2, upload(), "oakleafbakery")).status).toBe(
    303,
  );
  expect(image()?.asset).not.toBe(first?.asset);
  expect((await post("remove-icon", 3)).status).toBe(303);
  expect(image()).toMatchObject({ asset: null, source: null });
  expect(await page()).toContain("Refresh icon");
});
it("rejects unauthorized, forged, stale, malformed and oversized icon edits", async () => {
  const owner = (await issueSession(gateway.env, "owner", app)).split(";")[0];
  expect(
    (await post("upload-icon", 1, upload(), "oakleaf", app, owner)).status,
  ).toBe(403);
  expect(
    (
      await post(
        "upload-icon",
        1,
        upload(),
        "oakleaf",
        "https://other.example.org",
      )
    ).status,
  ).toBe(403);
  expect((await post("upload-icon", 1, upload(), "oakleafmarket")).status).toBe(
    409,
  );
  expect(
    (
      await post(
        "upload-icon",
        1,
        upload(),
        "oakleaf",
        app,
        Cookie,
        "oakleafprivate.com",
      )
    ).status,
  ).toBe(409);
  expect((await post("upload-icon", 1)).status).toBe(400);
  expect(
    (
      await post(
        "upload-icon",
        1,
        new File(["not an icon"], "test.svg", { type: "image/svg+xml" }),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await post(
        "upload-icon",
        1,
        new File([new Uint8Array(1100000)], "large.png", { type: "image/png" }),
      )
    ).status,
  ).toBe(413);
  expect(image()?.asset).toBeNull();
  expect(drop).not.toHaveBeenCalled();
});
