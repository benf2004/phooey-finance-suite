import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import "./build.mjs";

const dist = new URL("./dist/", import.meta.url);
const files = await readdir(dist, { recursive: true });
test("the public site excludes review notes and source files", () => {
  assert.ok(files.every((path) => !/\.(md|mjs|jsonc)$/.test(path)));
});

for (const file of [
  "index.html",
  "privacy/index.html",
  "terms/index.html",
  "contact/index.html",
  "404.html",
]) {
  test(file + " has valid navigation and public contact details", async () => {
    const html = await readFile(new URL(file, dist), "utf8");
    assert.equal(html.match(/<h1>/g)?.length, 1);
    const brand = html.match(
      /<header>\s*<div class="brand"[^>]*>([\s\S]*?)<\/div>/,
    )?.[1];
    assert.ok(brand);
    const links = [...brand.matchAll(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g)];
    assert.deepEqual(
      links.map(
        ([, href]) => new URL(href, "https://legal.phooey.foo/" + file).href,
      ),
      ["https://phooey.foo/", "https://legal.phooey.foo/"],
    );
    assert.match(links[0][2], /alt="phooey!"/);
    assert.equal(links[1][2], "legal");
    const footer = html.match(/<footer>[\s\S]*?<\/footer>/)?.[0];
    for (const slug of ["contact", "privacy", "terms"])
      assert.ok(footer?.includes('href="/' + slug + '/"'));
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (url.startsWith("#"))
        assert.ok(html.includes('id="' + url.slice(1) + '"'), url);
      if (url.startsWith("/")) {
        const [path, anchor] = url.slice(1).split("#");
        const target = !path || path.endsWith("/") ? path + "index.html" : path;
        assert.ok(files.includes(target), url);
        if (anchor) {
          const linked = await readFile(new URL(target, dist), "utf8");
          assert.ok(linked.includes('id="' + anchor + '"'), url);
        }
      }
    }
    if (file === "privacy/index.html" || file === "terms/index.html") {
      assert.ok(
        html.includes(
          'Last revised <time datetime="2027-01-01">January 1, 2027',
        ),
      );
      assert.doesNotMatch(html, /Draft for review|Not yet in effect/i);
    }
    if (file.includes("/")) {
      assert.match(html, /mailto:support@phooey\.foo/);
      assert.match(
        html,
        /AI Prompt Genius LLC<br>788 N 700 E Apt 2<br>Provo, UT 84606<br>United States/,
      );
    }
  });
}

test("Auth is listed and has a linked section in both policies", async () => {
  for (const path of [
    "index.html",
    "contact/index.html",
    "privacy/index.html",
    "terms/index.html",
  ]) {
    const html = await readFile(new URL(path, dist), "utf8");
    assert.match(html, /Phooey Auth/);
    if (!/^(privacy|terms)\//.test(path)) continue;
    assert.match(html, /<section id="auth">\s*<h2>Phooey Auth<\/h2>/);
    assert.match(html, /href="#auth">Phooey Auth<\/a>/);
    assert.match(html, /request deletion.*href="\/contact\/"/);
    assert.match(html, /Never send Auth setup keys/);
  }
});

test("Auth distinguishes local storage, sync and financial account benefits", async () => {
  const privacy = await readFile(new URL("privacy/index.html", dist), "utf8");
  assert.match(privacy, /without creating an account or sending the vault/);
  assert.match(privacy, /encrypts the vault before uploading/);
  assert.match(privacy, /AutoFill suggestions/);
  assert.match(privacy, /Chrome and Firefox extensions/);
  assert.match(privacy, /Brandfetch/);
  const terms = await readFile(new URL("terms/index.html", dist), "utf8");
  assert.match(terms, /save and activate an Auth recovery code/);
  assert.match(terms, /does not start a trial or subscription/);
  assert.match(terms, /href="\/privacy\/#auth"/);
});

test("the Terms direct readers to checkout without quoting fixed prices", async () => {
  const html = await readFile(new URL("terms/index.html", dist), "utf8");
  assert.doesNotMatch(html, /(?:[$€£]|\bUSD)\s*\d|\d\s*(?:USD|dollars?)\b/i);
  assert.match(html, /vary by platform/);
  assert.match(html, /at checkout/i);
});

test("the Terms explain the limits of legal advice and tax estimates", async () => {
  const html = await readFile(new URL("terms/index.html", dist), "utf8");
  assert.match(html, /href="#advice"/);
  assert.match(html, /<h2>No legal or tax advice<\/h2>/);
  assert.match(html, /does not file returns or send tax payments/);
});

test("the Terms distinguish the trial from paid Apple and Stripe renewals", async () => {
  const terms = await readFile(new URL("terms/index.html", dist), "utf8");
  assert.match(terms, /30 days .* without a payment method/);
  assert.match(terms, /trial ends without a charge/);
  assert.match(terms, /billing starts immediately/);
  assert.match(terms, /Apple charges your Apple Account/);
  assert.match(terms, /renews automatically each year/);
  assert.match(terms, /Manage Subscription/);
  assert.match(terms, /Manage billing/);
  assert.match(terms, /https:\/\/support\.apple\.com\/en-us\/118428/);
  const contact = await readFile(new URL("contact/index.html", dist), "utf8");
  for (const page of [terms, contact])
    assert.ok(page.includes('href="https://reportaproblem.apple.com/"'));
});

test("the Privacy Policy explains Apple purchase data and why it is used", async () => {
  const privacy = await readFile(new URL("privacy/index.html", dist), "utf8");
  assert.match(privacy, /random identifier linked to your Phooey account/);
  assert.match(privacy, /original transaction ID/);
  assert.match(privacy, /restore access to the right account/);
  assert.match(privacy, /renewal status/);
});

test("both policies separate account deletion from canceling Apple billing", async () => {
  for (const slug of ["terms", "privacy"]) {
    const html = await readFile(new URL(slug + "/index.html", dist), "utf8");
    assert.match(html, /Profile and Security → Delete account/);
    assert.match(html, /does not cancel an Apple subscription/);
    assert.match(html, /without closing the account that pays for it/);
    assert.doesNotMatch(
      html,
      /cancels your hosted subscription|Separate Budget sign-ins require support review/,
    );
  }
});
