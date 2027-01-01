// Local workerd check for Budget's actual compatibility date, D1 namespace,
// renderer and email transport. Only the local Miniflare email binding can send.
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
  external: ["node:buffer"],
  write: false,
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    import { Buffer } from "node:buffer";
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
        data.settings.name="Juniper household";
        data.tags=[{id:"t",name:"Private tag",reminder:"2026-12-21"}];
        data.accounts=[{id:"a",name:"Private account",currency:"USD",kind:"cash"}];
        data.categories=["Groceries","Home","Restaurants","Entertainment","Transportation"].map((name,i)=>({name,id:"c"+i}));
        data.targets=[85000,15000,7500,10000].map((amount,i)=>({categoryId:"c"+i,from:"2026-12-01",amount,rollover:false}));
        const post=(day,amount,index=0)=>data.transactions.push({
          id:"t"+data.transactions.length,accountId:"a",date:"2026-12-"+day,
          type:amount<0?"expense":"income",amount,payee:"Private payee",
          categoryId:amount<0?"c"+index:undefined
        });
        post(17,-57815);
        post(23,180225);
        [-8490,-3260,-13835,-1975,-9250,-4895,-6310].forEach((n,i)=>post(21+i,n,[0,4,1,2,0,3,2][i]));
        const messages=[];
        const local={...env,BUDGET_EMAIL:{async send(message){
          const result=await env.BUDGET_EMAIL.send(message);
          if(result.messageId)messages.push({...message,attachments:message.attachments.map(image=>{
            if (!(image.content instanceof Uint8Array)) throw Error("Expected PNG bytes");
            return {...image,content:Buffer.from(image.content).toString("base64")};
          })});
          return result;
        }}};
        await dispatch(local,ctx,data,new Date("2026-12-28T08:10:00Z"));
        return Response.json(messages);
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
    compatibilityDate: "2026-11-17",
    compatibilityFlags: config.compatibility_flags,
    d1Databases: { CONTROL: "control", SHARD: "shard" },
    email: {
      send_email: [
        {
          name: "BUDGET_EMAIL",
          allowed_sender_addresses: ["sender@example.test"],
        },
      ],
    },
    bindings: {
      BUDGET_ORIGIN: "https://budget.example.test",
      BUDGET_SENDER_ADDRESS: "sender@example.test",
      BUDGET_MAIL_ADDRESS:
        "AI Prompt Genius LLC, 788 N 700 E Apt 2, Provo, UT 84606, United States",
    },
    outboundService: async () => {
      throw Error("Unexpected external HTTP request");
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
    messages.push(...(await (await mf.dispatchFetch(origin)).json()));
  for (const body of messages) {
    assert.deepEqual(body.to, ["owner@example.test"]);
    assert.deepEqual(body.from, {
      name: "phooey!",
      email: "sender@example.test",
    });
  }
  assert.equal(messages.length, 2);
  for (const part of [messages[0].text, messages[0].html]) {
    assert.match(part, /Review tag “Private tag”/);
    assert.match(part, /Dec 21, 2026/);
  }
  assert.match(messages[1].html, /Daily spending/);
  const digest = messages[1];
  const [logo] = messages[0].attachments;
  assert.equal(logo.content, digest.attachments[0].content);
  assert.ok(messages[0].html.includes(`src="cid:${logo.contentId}"`));
  assert.equal(new Set([logo, ...digest.attachments].map(a => a.contentId)).size, 3);
  for (const image of digest.attachments) {
    assert.equal(image.disposition, "inline");
    assert.equal(image.type, "image/png");
    assert.match(image.content, /^iVBORw0KGgo/);
    assert.ok(
      !image.path && digest.html.includes('src="cid:' + image.contentId + '"'),
    );
  }
  assert.doesNotMatch(
    digest.html,
    /<svg|conic-gradient|@font-face|src="(?!cid:)/i,
  );
  for (const amount of [
    "$480.15",
    "$1,802.25",
    "+$1,322.10",
    "$177.40",
    "$138.35",
    "$82.85",
    "$48.95",
    "$32.60",
  ]) {
    assert.ok(digest.html.includes(amount) && digest.text.includes(amount));
  }
  assert.match(digest.text, /Wed  \$138\.35/);
  assert.match(digest.html, /\$98 less than last week/);
  assert.match(digest.html, /#reports\?household=one&amp;week=2026-12-21/);
  for (const part of [digest.html, digest.text]) {
    assert.ok(part.includes("Current spending limits"));
    assert.ok(part.includes("$7.85 over"));
    assert.ok(part.includes("#plan?household=one"));
  }
  if (process.argv[2] === "--preview") {
    const { preview } = await import("./budget-mail-preview.mjs");
    await preview(digest, process.argv[3]);
  }
  assert.doesNotMatch(JSON.stringify(messages[0]), /Private account|Private payee/);
  assert(!JSON.stringify(digest).includes("Private"));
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
    "Budget mail passed in local workerd with a synthetic D1 shard and simulated Cloudflare delivery.",
  );
} finally {
  await mf.dispose();
}
