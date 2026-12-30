// Local workerd check for Budget's actual compatibility date, D1 namespace,
// renderer and email transport. All outbound requests terminate in this test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { template } from "../scripts/shard-schema.mts";

const config = JSON.parse(readFileSync("apps/budget/wrangler.jsonc", "utf8"));
const cell = "1234567890abcdef";
const bundle = await build({
  bundle: true,
  format: "esm",
  write: false,
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    import { preferences, dispatch } from "./apps/budget/src/server/notify";
    import { unsubscribe } from "./apps/budget/src/server/unsubscribe";
    import { scopedDatabase } from "./packages/shards/namespace";
    import { initial } from "./apps/budget/src/initial";
    export default {
      async fetch(req,env){
        const db=scopedDatabase(env.SHARD, "${cell}", "budget");
        const ctx={db,householdId:"one",actorId:"owner"};
        if (new URL(req.url).pathname==="/api/unsubscribe") return unsubscribe(req,env.CONTROL);
        if (new URL(req.url).pathname==="/prefs") return preferences(req,env,ctx,"owner@example.test");
        if (req.method==="POST") return preferences(req,env,ctx,"owner@example.test");
        const data=initial("2026-12-21");
        data.tags=[{id:"t",name:"Private tag",reminder:"2026-12-21"}];
        data.accounts=[{id:"a",name:"Private account",currency:"USD",kind:"cash"}];
        data.transactions=[{id:"tx",type:"expense",amount:-1250,payee:"Private payee",accountId:"a",date:"2026-12-25"}];
        await dispatch(env,ctx,data,new Date("2026-12-28T08:10:00Z"));
        return new Response("ok");
      }
    }
  `,
  },
});
const messages = [];
const mf = new Miniflare(
  convertV4MiniflareOptions({
    cf: false,
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    d1Databases: { CONTROL: "control", SHARD: "shard" },
    bindings: {
      BUDGET_ORIGIN: "https://budget.example.test",
      RESEND_SENDER_ADDRESS: "sender@example.test",
      RESEND_API_KEY: "synthetic",
      BUDGET_MAIL_ADDRESS: "Example Operator, 1 Test Road, Fiction, UT 00000",
    },
    outboundService: async (req) => {
      assert.equal(req.url, "https://api.resend.com/emails");
      assert.equal(req.headers.get("Authorization"), "Bearer synthetic");
      const body = await req.json();
      assert.deepEqual(body.to, ["owner@example.test"]);
      messages.push(body);
      return Response.json({ id: "accepted" });
    },
  }),
);
try {
  const control = await mf.getD1Database("CONTROL");
  await control.exec(`CREATE TABLE hosted_accounts(id TEXT,email TEXT);
INSERT INTO hosted_accounts VALUES('owner','owner@example.test');
CREATE TABLE suite_budget_logins(personal TEXT,state TEXT);
CREATE TABLE budget_households(id TEXT,owner TEXT,binding TEXT,label TEXT,state TEXT);
INSERT INTO budget_households VALUES('one','owner','BUDGET_DB_one','Test','active');
CREATE TABLE budget_members(household TEXT,person TEXT,role TEXT);
CREATE TABLE budget_entitlements(household TEXT,principal TEXT,paid_until INTEGER,complimentary INTEGER,is_admin INTEGER);
INSERT INTO budget_entitlements VALUES('one','owner',0,1,0);`);
  await control
    .prepare(
      readFileSync(
        "apps/account/hosted/migrations/0038_budget_email_recipients.sql",
        "utf8",
      ),
    )
    .run();
  const shard = await mf.getD1Database("SHARD");
  const schema = template("budget").namespace(cell);
  await shard.batch(schema.map((sql) => shard.prepare(sql)));
  const origin = "https://budget.example.test/";
  for (const body of [{ topics: ["tags"] }, { weeklyDigest: true }]) {
    const response = await mf.dispatchFetch(origin, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const preferences = await response.json();
    assert.deepEqual(preferences.topics, ["tags"]);
    assert.equal(preferences.weeklyDigest, !!body.weeklyDigest);
  }
  for (let i = 0; i < 2; i++)
    assert.equal(await (await mf.dispatchFetch(origin)).text(), "ok");
  assert.equal(messages.length, 2);
  assert.match(messages[0].text, /1 new reminder/);
  assert.match(messages[1].html, /Daily spending/);
  assert.match(messages[1].text, /\$12\.50/);
  assert(!JSON.stringify(messages).includes("Private"));
  const url = messages[1].headers["List-Unsubscribe"].slice(1, -1);
  assert.equal((await mf.dispatchFetch(url)).status, 200);
  const response = await mf.dispatchFetch(url, {
    method: "POST",
    body: new URLSearchParams({ "List-Unsubscribe": "One-Click" }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const blocked = await (await mf.dispatchFetch(origin + "prefs")).json();
  assert.equal(blocked.weeklyDigest, false);
  assert.deepEqual(blocked.topics, []);
  const optedIn = await mf.dispatchFetch(origin + "prefs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      emailRevision: blocked.emailRevision,
      weeklyDigest: true,
    }),
  });
  assert.equal(optedIn.status, 200, await optedIn.clone().text());
  const updated = await optedIn.json();
  assert.equal(updated.weeklyDigest, true);
  assert.deepEqual(updated.topics, []);
  console.log(
    "Budget mail passed in local workerd with a synthetic D1 shard and intercepted delivery.",
  );
} finally {
  await mf.dispose();
}
