import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { type AppEnv, type Principal, requireScope } from "./auth";
import {
  readPayees,
  payeeNames,
  changeSchema,
  savePayee,
  previewPayee,
} from "./payees";
import { undoHistory } from "./payee-history";
import { Ledger } from "./ledger";
import { checkTransfers } from "./transfer-scan";
import {
  filterSchema,
  transactionSchema,
  categorySchema,
  ruleSchema,
  paymentSchema,
  dateSchema,
  type Scope,
} from "../shared/models";
import { tillerFeed } from "./tiller-feed";
import { taxSchema } from "../shared/tax";
import { taxState, saveTax, addPayment } from "./taxes";
import { requestSync } from "./sync";
import { queueExport } from "./files";
import { errorMessage } from "./util";
export function handleMcp(
  request: Request,
  env: AppEnv,
  ctx: ExecutionContext,
  principal: Principal,
) {
  const ledger = new Ledger(env.DB, principal.actor);
  const serverFactory = () => {
    const server = new McpServer({ name: "phooey-finance", version: "0.1.0" });
    function tool<S extends z.ZodRawShape>(
      name: string,
      description: string,
      schema: z.ZodObject<S>,
      scope: Scope,
      fn: (args: z.output<z.ZodObject<S>>) => Promise<unknown>,
    ) {
      server.registerTool(
        name,
        {
          description,
          inputSchema: schema,
          annotations: {
            readOnlyHint: scope === "finance:read",
            destructiveHint: scope !== "finance:read",
            openWorldHint: scope === "sync:write",
          },
        },
        async (args) => {
          try {
            requireScope(principal, scope);
            const value = await fn(args as z.output<z.ZodObject<S>>);
            if (scope === "transactions:write")
              ctx.waitUntil(checkTransfers(env));
            return {
              content: [{ type: "text" as const, text: JSON.stringify(value) }],
            };
          } catch (e) {
            return {
              isError: true,
              content: [{ type: "text" as const, text: errorMessage(e) }],
            };
          }
        },
      );
    }
    tool(
      "get_tiller_feed",
      "Read posted ledger allocations, categories and balance snapshots for a Tiller workbook from the selected starting date.",
      z.object({ from: dateSchema }),
      "finance:read",
      (a) => tillerFeed(ledger, a.from),
    );
    tool(
      "list_accounts",
      "List accounts with currency, balances and freshness timestamps.",
      z.object({}),
      "finance:read",
      () => ledger.accounts(),
    );
    tool(
      "search_transactions",
      "Search the ledger with combined filters. Amount filters are integer minor units. Results are paginated.",
      filterSchema,
      "finance:read",
      (a) => ledger.transactions(a),
    );
    tool(
      "get_transaction",
      "Inspect a transaction, its splits and edit history.",
      z.object({ id: z.string() }),
      "finance:read",
      (a) => ledger.transaction(a.id),
    );
    tool(
      "list_categories",
      "Read all categories with their IDs, names, types, tax treatment, colors and icons. Use the ID for save_category or delete_category.",
      z.object({}),
      "finance:read",
      () => ledger.categories(),
    );
    tool(
      "list_payees",
      "List saved, ignored or unrecognized payees. Aliases are bank names for a preferred payee. Unrecognized names are ordered by use count.",
      z.object({
        view: z.enum(["saved", "unrecognized", "ignored"]).default("saved"),
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(200).default(100),
      }),
      "finance:read",
      async ({ view, offset, limit }) => {
        const rows =
          view === "unrecognized"
            ? (await payeeNames(ledger.db)).filter((n) => !n.payeeId)
            : (await readPayees(ledger.db)).rows.filter(
                (p) => !!p.ignored === (view === "ignored"),
              );
        return {
          items: rows.slice(offset, offset + limit),
          total: rows.length,
        };
      },
    );
    tool(
      "preview_payee",
      "Preview a payee or merge without saving. Use a UUID and revision 0 for new entries. Preserve existing aliases and aliasModes. For example use aliasModes {'ROBINHOOD CCB':'contains'} with aliases ['ROBINHOOD CCB'] to show Robinhood.",
      changeSchema.omit({ items: true, correction: true }),
      "finance:read",
      (a) => previewPayee(ledger, a),
    );
    tool(
      "save_payee",
      "Create, edit, ignore or merge payees. Set value null to remove. Supply all fields and aliasModes for new aliases. Use merge for source payee IDs/revisions. Only selected preview items are renamed. Omit items for future only. Historical changes also require transactions:write.",
      changeSchema
        .omit({ correction: true })
        .extend({ request_key: z.string().min(8).max(200) }),
      "rules:write",
      (a) => {
        if (a.items?.length) requireScope(principal,"transactions:write");
        return savePayee(ledger, { ...a, items: a.items ?? [] }, a.request_key);
      },
    );
    tool(
      "undo_payee_changes",
      "Undo the selected transaction edits from save_payee or apply_rule. The payee directory and rule definitions stay saved.",
      z.object({ undoId: z.string().uuid() }),
      "rules:write",
      (a) => {
        requireScope(principal,"transactions:write");
        return undoHistory(ledger, a.undoId);
      },
    );
    tool(
      "delete_rule",
      "Delete an automatic rule by ID. Keep existing names, categories and tags.",
      z.object({
        id: z.string().min(1),
        request_key: z.string().min(8).max(200),
      }),
      "rules:write",
      (a) => ledger.deleteRule(a.id, a.request_key),
    );
    tool(
      "list_rules",
      "List ordered rules. The first enabled match wins, lowest priority number first.",
      z.object({}),
      "finance:read",
      () => ledger.rules(),
    );
    tool(
      "list_tags",
      "List available transaction tags. New transactions default to Business; send an empty tags array to leave a transaction untagged.",
      z.object({}),
      "finance:read",
      () => ledger.tags(),
    );
    tool(
      "get_report",
      "Summarize posted transactions for an inclusive date range. Currencies are never combined; transfers are excluded.",
      z.object({ from: dateSchema, to: dateSchema }),
      "finance:read",
      (a) => ledger.report(a.from, a.to),
    );
    tool(
      "create_transaction",
      "Create a manual transaction. Supply a unique request_key and reuse it for retries. Amounts are integer minor units.",
      z.object({
        transaction: transactionSchema,
        request_key: z.string().min(8).max(200),
      }),
      "transactions:write",
      (a) =>
        ledger.saveTransaction(a.transaction, { requestKey: a.request_key }),
    );
    tool(
      "update_transaction",
      "Replace editable transaction fields and splits. Requires current revision and a unique request_key.",
      z.object({
        id: z.string(),
        revision: z.number().int(),
        transaction: transactionSchema,
        request_key: z.string().min(8).max(200),
      }),
      "transactions:write",
      (a) =>
        ledger.saveTransaction(a.transaction, {
          id: a.id,
          revision: a.revision,
          requestKey: a.request_key,
        }),
    );
    tool(
      "categorize_transactions",
      "Categorize up to 100 unsplit, unlinked transactions with revision checks.",
      z.object({
        items: z
          .array(z.object({ id: z.string(), revision: z.number().int() }))
          .min(1)
          .max(100),
        category_id: z.string().nullable(),
      }),
      "transactions:write",
      (a) => ledger.bulkCategory(a.items, a.category_id),
    );
    tool(
      "link_transfer",
      "Link two posted transactions with equal and opposite amounts in the same currency, including within one account.",
      z.object({ first: z.string(), second: z.string() }),
      "transactions:write",
      (a) => ledger.linkTransfer(a.first, a.second),
    );
    tool(
      "save_category",
      "Create a category or replace its fields by ID. Read list_categories first and preserve unchanged fields, including color and tax treatment.",
      z.object({
        id: z.string().min(1).optional(),
        category: categorySchema,
        request_key: z.string().min(8).max(200),
      }),
      "rules:write",
      (a) => ledger.saveCategory(a.category, a.id, a.request_key),
    );
    tool(
      "delete_category",
      "Permanently delete an unused category by ID from list_categories. References must be moved first. Reuse the request_key only for retries.",
      z.strictObject({
        id: z.string().min(1),
        request_key: z.string().min(8).max(200),
      }),
      "rules:write",
      (a) => ledger.deleteCategory(a.id, a.request_key),
    );
    tool(
      "preview_rule",
      "Preview matches without changing records. Manual overrides are excluded.",
      z.object({ rule: ruleSchema }),
      "finance:read",
      (a) => ledger.previewRule(a.rule),
    );
    tool(
      "save_rule",
      "Create or replace a rule for future transactions. Supply the existing ID and preserve all other fields when changing priority or enabled. Match payee after alias recognition, or match original description or merchant. Set a payee name, category or tags. Set create_payee to save a new payee in the directory.",
      z.object({
        id: z.string().optional(),
        rule: ruleSchema,
        request_key: z.string().min(8).max(200),
      }),
      "rules:write",
      (a) => ledger.saveRule(a.rule, a.id, a.request_key),
    );
    tool(
      "apply_rule",
      "Apply a saved rule to explicitly selected preview matches using their revisions.",
      z.object({
        id: z.string(),
        items: z
          .array(z.object({ id: z.string(), revision: z.number().int() }))
          .max(500),
      }),
      "rules:write",
      (a) => ledger.applyRule(a.id, a.items),
    );
    tool(
      "get_tax_estimate",
      "Get saved assumptions, calculation bands, payment schedule, limitations and data freshness for a tax year.",
      z.object({ year: z.number().int().min(2000).max(2100) }),
      "finance:read",
      (a) => taxState(ledger, a.year),
    );
    tool(
      "simulate_taxes",
      "Calculate a hypothetical tax profile without saving it. Use get_tax_estimate to obtain the base profile.",
      z.object({ profile: taxSchema }),
      "finance:read",
      (a) => taxState(ledger, a.profile.year, a.profile),
    );
    tool(
      "save_tax_profile",
      "Persist tax assumptions and rate tables with a revision check.",
      z.object({ profile: taxSchema, revision: z.number().int().min(0) }),
      "tax:write",
      (a) => saveTax(ledger, a.profile, a.revision),
    );
    tool(
      "record_tax_payment",
      "Record an estimated tax payment in integer USD cents.",
      z.object({
        payment: paymentSchema,
        request_key: z.string().min(8).max(200),
      }),
      "tax:write",
      (a) => addPayment(ledger, a.payment, a.request_key),
    );
    tool(
      "request_sync",
      "Sync only the bank accounts selected in Connections. Account selection is required. Optional start date requests history in windows of at most 45 days.",
      z.object({ start: dateSchema.optional() }),
      "sync:write",
      (a) => requestSync(env, a.start),
    );
    tool(
      "get_job",
      "Check progress of an import, export or synchronization job.",
      z.object({ id: z.string() }),
      "finance:read",
      (a) =>
        env.DB.prepare(
          "SELECT id,kind,status,progress,error,updated_at FROM jobs WHERE id=?",
        )
          .bind(a.id)
          .first(),
    );
    tool(
      "export_transactions",
      "Queue a CSV export of filtered transactions. Poll get_job until complete, then download with authentication.",
      filterSchema,
      "finance:read",
      (a) => queueExport(env, a),
    );
    return server;
  };
  const origin = new URL(request.url);
  return createMcpHandler(serverFactory, {
    route: "/mcp",
    corsOptions: false,
    allowedHostnames: [origin.hostname],
    allowedOriginHostnames: [origin.hostname],
  })(request, env, ctx);
}
