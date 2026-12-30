import { expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { stripTypeScriptTypes } from "node:module";

// Node's fetch accepts redirect modes that the hosted Worker may reject.
// Run the real sender under the deployed compatibility date, with no egress.
it("constructs an APNs request in workerd and never follows a provider redirect", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const hosts: string[] = [];
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      compatibilityDate: "2026-11-17",
      compatibilityFlags: ["nodejs_compat"],
      modules: [
        {
          type: "ESModule",
          path: "index.js",
          contents: `
          import {sendPush} from "./apns";
          export default {async fetch(req,env){
            const status = await sendPush(env, {environment:"development",token:"ab".repeat(32)}, crypto.randomUUID(), "budget");
            return new Response(status);
          }}`,
        },
        {
          type: "ESModule",
          path: "apns",
          contents: stripTypeScriptTypes(
            readFileSync("apps/budget/src/server/apns.ts", "utf8"),
          ),
        },
        {
          type: "ESModule",
          path: "helpers",
          contents: "export const now = () => Math.floor(Date.now()/1000)",
        },
      ],
      bindings: {
        CONTROL: "fixture",
        BUDGET_APNS_TEAM_ID: "TEAM123456",
        BUDGET_APNS_SANDBOX_KEY_ID: "TEST123456",
        BUDGET_APNS_SANDBOX_PRIVATE_KEY: privateKey
          .export({ type: "pkcs8", format: "pem" })
          .toString(),
      },
      outboundService: (req) => {
        hosts.push(new URL(req.url).hostname);
        return hosts.length === 1
          ? Response.redirect("https://unexpected.example.test", 307)
          : new Response(null, { status: 200 });
      },
    }),
  );
  try {
    const send = async () =>
      (await worker.dispatchFetch("https://budget.example.test")).text();
    expect(await send()).toBe("retry");
    expect(await send()).toBe("accepted");
    expect(hosts).toEqual([
      "api.sandbox.push.apple.com",
      "api.sandbox.push.apple.com",
    ]);
  } finally {
    await worker.dispose();
  }
}, 20000);
