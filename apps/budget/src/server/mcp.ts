import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { transferScanReady } from "./jobs-common";
import { applyActions } from "../actions";
import { calculate, dateInZone, periodAt } from "../engine";
import { currencyDigits } from "../currency";
import { activeTargets, category, parentAt } from "../planning";
import { budgetOwnerIds } from "../named";
import { envelopeSummary } from "../envelopes";
import { valuation } from "../wealth";
import type { Action, Category, Data, Transaction } from "../model";
import { accessList, registry, getDatabase, type Env } from "./access";
import { check, hash, HttpError } from "./helpers";
import { ledgerPush } from "./push";
import { storage } from "./storage";
import { key, payeeSchema, ruleSchema } from "./ledger";
import {
  orderedRules,
  previewPayee,
  previewRun,
  savedPayees,
  unrecognizedPayees,
} from "./categorization";
import type { Grant } from "./grants";
const writeScopes: Partial<Record<Action["kind"], string>> = {
  transaction: "transactions:write",
  categorize: "transactions:write",
  category: "categories:write",
  removeCategory: "categories:write",
  transfer: "transactions:write",
  linkTransfer: "transactions:write",
  trashRows: "transactions:write",
  rule: "rules:write",
  payee: "rules:write",
  mergePayees: "rules:write",
  ignorePayees: "rules:write",
  moveRule: "rules:write",
  delete: "rules:write",
  undoRows: "transactions:write",
  redoRows: "transactions:write",
  applyRule: "rules:write",
  target: "targets:write",
  override: "targets:write",
  bill: "schedules:write",
};
const page = z.object({
  search: z.string().max(120).optional(),
  start: z.iso.date().optional(),
  end: z.iso.date().optional(),
  accountId: z.string().optional(),
  categoryId: z.string().optional(),
  currency: z.string().optional(),
  date: z.iso.date().optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(50),
});
// MCP edits are patches. The shared category action expects a complete row.
const categoryEdit = z.strictObject({
  kind: z.literal("category"),
  value: category
    .omit({ moves: true, id: true })
    .partial()
    .extend({
      id: z.string().min(1),
      parentId: category.shape.parentId.nullable(),
    })
    .strict(),
  effective: z.iso.date().optional(),
});
const removal = z.strictObject({
  kind: z.literal("removeCategory"),
  id: z.string().min(1),
  replace: z.string().min(1),
});

function prepareCategories(d: Data, actions: Action[]) {
  const before = new Map<string, Category>();
  const start = periodAt(d, dateInZone(d.settings.timeZone)).start;
  for (const [index, action] of actions.entries()) {
    if (action.kind !== "category" && action.kind !== "removeCategory")
      continue;
    const parsed = (
      action.kind === "category" ? categoryEdit : removal
    ).safeParse(action);
    check(
      parsed.success,
      400,
      "Use category with value.id and editable fields, or removeCategory with id and replace.",
    );
    const change = parsed.data;
    const id = change.kind === "category" ? change.value.id : change.id;
    const current = d.categories.find((c) => c.id === id);
    check(current, 404, "Category not found.");
    check(!before.has(id), 400, "Edit each category once per request.");
    before.set(id, structuredClone(current));
    if (
      change.kind === "removeCategory" ||
      (change.value.archived && !current.archived)
    ) {
      check(
        !budgetOwnerIds(d, start).has(id),
        409,
        "Remove this category from its budget or envelope first.",
      );
      if (change.kind === "removeCategory") {
        check(
          !current.archived &&
            change.replace !== id &&
            d.categories.some((c) => c.id === change.replace && !c.archived),
          400,
          "Choose two different active categories.",
        );
        continue;
      }
      check(
        !d.rules.some((r) => r.categoryId === id) &&
          !d.bills.some(
            (b) => b.categoryId === id && (b.repeat || b.due >= start),
          ) &&
          !d.targets.some((t) => t.categoryId === id && t.from > start) &&
          !d.overrides.some((o) => o.categoryId === id && o.period > start),
        409,
        "Move rules and scheduled items and clear future targets before archiving.",
      );
    }
    if (change.kind === "category") {
      const { parentId, ...patch } = change.value;
      actions[index] = {
        kind: "category",
        effective: change.effective,
        value: {
          ...current,
          ...patch,
          parentId:
            parentId === undefined
              ? parentAt(current, change.effective ?? start)
              : (parentId ?? undefined),
        },
      };
    }
  }
  return before;
}

// Older clients send category IDs. Never replace a grouped rule by
// accident, or route a spending-limit permission to an envelope.
function checkTargetWrite(d: Data, a: Action) {
  if (a.kind !== "target" && a.kind !== "override") return;
  const id = a.value.categoryId,
    day = a.kind === "target" ? a.value.from : a.value.period;
  const target = activeTargets(d, day).get(id);
  const owner = budgetOwnerIds(d, day).get(id);
  check(
    d.categories.some((c) => c.id === id) &&
      (!owner || owner === id) &&
      !target?.branches &&
      !target?.include?.length &&
      !target?.limits?.length &&
      !(
        a.kind === "target" &&
        (a.value.branches || a.value.include?.length || a.value.limits?.length)
      ),
    409,
    "This category belongs to a named budget or envelope. Edit the plan in Budget.",
  );
}

// Preserve the preview field names and include changes such as tags and notes.
function previewRow({ id, accountId, categoryId, ...fields }: Transaction) {
  return { account: accountId, category: categoryId, ...fields };
}

function totals(d: Data) {
  const r = calculate(d, dateInZone(d.settings.timeZone), { horizon: 1 });
  return {
    currency: r.currency,
    period: r.period,
    remaining: r.planned?.remaining ?? r.remaining,
    outsideSpent: r.outsideSpent,
    envelopeSpent: r.envelopeSpent,
    expenses: r.report.expenses,
    income: r.report.income,
    categories: r.report.categories,
  };
}
export async function mcp(req: Request, env: Env, prefix: string) {
  const url = new URL(req.url);
  if (req.headers.has("origin"))
    check(req.headers.get("origin") === url.origin, 403, "Unexpected origin.");
  const control = registry(env);
  const bearer = req.headers
    .get("authorization")
    ?.match(/^Bearer (pbudget_[0-9a-f]{64})$/i)?.[1];
  const digest = bearer ? await hash(bearer) : "";
  async function getGrant() {
    return control
      .prepare(
        "SELECT * FROM budget_grants WHERE digest=? AND expires>unixepoch()",
      )
      .bind(digest)
      .first<Grant>();
  }
  const g = bearer ? await getGrant() : null;
  if (!g)
    return new Response(null, {
      status: 401,
      headers: {
        "WWW-Authenticate":
          'Bearer resource_metadata="' +
          url.origin +
          "/.well-known/oauth-protected-resource" +
          prefix +
          '/mcp"',
      },
    });
  const grant = g;
  async function authorize(required: string[] = []) {
    const fresh = await getGrant();
    const [h] = await accessList(env, grant.person, grant.household);
    check(
      h &&
        fresh?.id === grant.id &&
        fresh.scopes.includes("budget:read") &&
        (!required.length ||
          (h.role !== "viewer" &&
            required.every((s) => fresh.scopes.split(" ").includes(s)))),
      403,
      "Access unavailable. Review permissions in Budget.",
    );
    return h;
  }
  const h = await authorize(),
    db = await getDatabase(env, h),
    store = storage(db, h.id, grant.person, async () => {
      check((await authorize()).role === h.role, 403, "Role changed.");
    }, ledgerPush(env, h.id));
  const server = new McpServer({ name: "phooey-budget", version: "1.0.0" });
  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: z.ZodObject<S>,
    run: (args: z.output<z.ZodObject<S>>, d: Data) => Promise<unknown>,
    write = false,
  ) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: schema,
        annotations: {
          readOnlyHint: !write,
          destructiveHint: write,
          openWorldHint: false,
        },
      },
      async (args) => {
        try {
          await authorize();
          await control.batch([
            control
              .prepare(
                "UPDATE budget_grants SET last_used=unixepoch() WHERE id=?",
              )
              .bind(grant.id),
            control
              .prepare(
                "INSERT INTO budget_access_log(household,person,label,operation) VALUES(?,?,?,?)",
              )
              .bind(h.id, grant.person, grant.label, name),
          ]);
          if (name === "budget_transactions") {
            const q = page.parse(args);
            const { revision, settings, items, count } =
              await store.searchTransactions(q);
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({
                    revision,
                    asOf: dateInZone(settings.timeZone),
                    units: "integer minor units",
                    result: { items, count },
                  }),
                },
              ],
            };
          }
          const d = await store.load(),
            result = await run(args as z.output<z.ZodObject<S>>, d);
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  revision: d.revision,
                  asOf: dateInZone(d.settings.timeZone),
                  units: "integer minor units",
                  result,
                }),
              },
            ],
          };
        } catch (e) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text:
                  e instanceof HttpError
                    ? e.message
                    : "Unable to complete this request. Check the changes, permissions and revision.",
              },
            ],
          };
        }
      },
    );
  }
  for (const kind of [
    "accounts",
    "transactions",
    "balances",
    "categories",
    "payees",
    "rules",
    "budgets",
    "named_budgets",
    "envelopes",
    "funding_reviews",
    "schedules",
    "goals",
    "reports",
    "holdings",
    "jobs",
    "tags",
  ] as const) {
    tool(
      "budget_" + kind,
      kind === "payees"
        ? "Search saved payees, their bank aliases, match modes, domains and defaults. For names from transactions use budget_unrecognized_payees."
        : kind === "rules"
          ? "Read rules in priority order, including paused ones. Aliases resolve first, then the first active matching rule applies. Use budget_preview_rule before applying to existing rows."
          : kind === "categories"
            ? "Read active and archived categories with IDs, parents, names and appearance. Filter by categoryId or search. Use budget_change to edit, archive or replace."
            : kind === "named_budgets"
              ? "Find named spending limits, member category IDs and period amounts in household currency minor units."
              : kind === "envelopes"
                ? "Read current funded envelope balances and upcoming contributions in household currency minor units."
                : kind === "funding_reviews"
                  ? "Read pending funding decisions and suggested amounts in household currency minor units. No cash is assigned."
                  : "Search " +
                    kind +
                    " by date, currency or text. Amounts are in currency minor units. Use offset for more.",
      page,
      async (q, d) => {
        const currentFunding =
          kind === "envelopes" || kind === "funding_reviews";
        const date =
            (!currentFunding && q.date) || dateInZone(d.settings.timeZone),
          currency = q.currency ?? d.settings.currency,
          precision = currencyDigits(currency);
        const report = () =>
          calculate(d, date, {
            currency,
            accountId: q.accountId,
            categoryId: q.categoryId,
            start: q.start,
            end: q.end,
            horizon: 1,
          });
        if (currentFunding || kind === "named_budgets")
          check(
            currency === d.settings.currency,
            400,
            "Use the household planning currency.",
          );
        let items: unknown[] = [];
        let meta: Record<string, unknown> = {};
        switch (kind) {
          case "payees":
            items = savedPayees(d);
            break;
          case "rules":
            items = orderedRules(d);
            break;
          case "transactions":
            return store.searchTransactions(q);
          case "categories":
            items = d.categories.filter(
              (c) => !q.categoryId || c.id === q.categoryId,
            );
            break;
          case "schedules":
            items = d.bills;
            break;
          case "budgets": {
            // Legacy clients address real categories by ID. Named-only IDs
            // belong in budget_named_budgets, never in a category picker.
            const categories = new Map(d.categories.map((c) => [c.id, c.name]));
            const labels = new Map(d.budgets?.map((b) => [b.id, b.name]));
            items = report().rows.flatMap((r) => {
              const name = categories.get(r.categoryId);
              if (!name) return [];
              return [
                {
                  ...r,
                  name,
                  budgetName: labels.get(r.budgetId ?? r.coveredBy ?? ""),
                },
              ];
            });
            break;
          }
          case "goals": {
            const converted = new Map(
              d.envelopes?.map((e) => [e.goalId, e.id]),
            );
            const skipped = new Set(d.funding?.[0]?.skipped);
            items =
              d.goals?.map((g) => ({
                ...g,
                convertedEnvelopeId: converted.get(g.id),
                skipped: skipped.has(g.id),
              })) ?? [];
            break;
          }
          case "named_budgets": {
            const result = calculate(d, date, { horizon: 1 });
            const members = new Map<string, string[]>();
            for (const [category, id] of budgetOwnerIds(d, date)) {
              const list = members.get(id) ?? [];
              list.push(category);
              members.set(id, list);
            }
            meta = {
              period: result.period,
              planned: result.planned,
              outsideSpent: result.outsideSpent,
              envelopeSpent: result.envelopeSpent,
            };
            items = result.rows.flatMap((r) => {
              if (!r.budgetId) return [];
              const categoryIds = members.get(r.budgetId) ?? [];
              if (q.categoryId && !categoryIds.includes(q.categoryId))
                return [];
              return [{ ...r, id: r.budgetId, categoryIds }];
            });
            break;
          }
          case "funding_reviews":
          case "envelopes": {
            const {
              rows,
              reviews,
              available,
              issues,
              through,
              shortfall,
              cash,
              held,
              bills,
              cards,
            } = envelopeSummary(d, date);
            meta = {
              cash,
              held,
              bills,
              cards,
              available,
              issues,
              through,
              shortfall,
            };
            items = kind === "envelopes" ? rows : reviews;
            break;
          }
          case "holdings":
            items =
              d.assets
                ?.filter((a) => a.date <= date)
                .map((a) => valuation(d, a, date)) ?? [];
            break;
          case "balances":
            items = report().balances;
            break;
          case "reports": {
            const { transactions, ...summary } = report().report;
            return {
              currency,
              precision,
              ...summary,
              transactionCount: transactions.length,
              transactionIds: transactions
                .slice(q.offset, q.offset + q.limit)
                .map((t) => t.id),
            };
          }
          case "jobs":
            items = (
              await db
                .prepare(
                  "SELECT id,kind,status,processed,total,updated FROM budget_jobs ORDER BY updated DESC LIMIT 500",
                )
                .all()
            ).results;
            break;
          default:
            items = d[kind] ?? [];
        }
        const filtered = items.filter(
          (i) =>
            (!q.currency ||
              !(i as { currency?: string }).currency ||
              (i as { currency: string }).currency === currency) &&
            (!q.search ||
              JSON.stringify(i).toLowerCase().includes(q.search.toLowerCase())),
        );
        return {
          date,
          currency,
          precision,
          ...meta,
          count: filtered.length,
          items: filtered.slice(q.offset, q.offset + q.limit),
        };
      },
    );
  }
  tool(
    "budget_unrecognized_payees",
    "List unmatched transaction names, most used first. Pass ignored:true to see names hidden from review. Use budget_preview_payee to link names.",
    z.object({
      ignored: z.boolean().default(false),
      search: z.string().max(500).optional(),
      offset: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(100).default(50),
    }),
    async (q, d) => {
      const names = unrecognizedPayees(d, q.ignored).filter(
        (n) =>
          !q.search || n.name.toLowerCase().includes(q.search.toLowerCase()),
      );
      return {
        count: names.length,
        items: names.slice(q.offset, q.offset + q.limit),
      };
    },
  );
  tool(
    "budget_preview_payee",
    "Preview a saved payee or proposed full value before updating transaction names. Aliases are names from bank statements. For Robinhood, use aliases ['ROBINHOOD CCB'] and aliasModes {'ROBINHOOD CCB':'contains'}. Leave legacy alias modes unset. Manual names are protected. Transfer renames preserve amounts and links. Pass selected before.id values to budget_change.",
    z.object({
      value: z.object({
        id: key.optional(),
        name: z.string().min(1).max(100),
        aliases: z.array(z.string().max(500)).max(100),
        aliasModes: z
          .record(z.string(), z.enum(["contains", "starts", "exact"]))
          .optional(),
        categoryId: key.optional(),
        tags: z.array(z.string()).optional(),
        location: z.string().optional(),
        domain: z.string().optional(),
        logo: z.string().optional(),
      }),
      offset: z.number().int().nonnegative().default(0),
    }),
    async (q, d) => {
      const value = payeeSchema.parse(q.value);
      const matches = previewPayee(d, value);
      // Validate the full proposal as well as the match list, without saving.
      applyActions(
        { ...d, payees: d.payees?.slice() },
        { kind: "payee", value, ids: [] },
        false,
      );
      return {
        value,
        count: matches.length,
        items: matches.slice(q.offset, q.offset + 100),
      };
    },
  );
  tool(
    "budget_preview_rule",
    "Preview a saved ruleId or draft value without saving. A rule with merchant 'ROBINHOOD CCB', match '', categoryId '' and setPayee 'Robinhood' changes the payee only. Use match for recognized names, merchant for original bank text.",
    z.object({
      ruleId: key.optional(),
      value: z.record(z.string(), z.unknown()).optional(),
      offset: z.number().int().nonnegative().default(0),
    }),
    async (q, d) => {
      const rule = q.value
        ? ruleSchema.parse(q.value)
        : d.rules.find((r) => r.id === q.ruleId);
      if (q.value && rule)
        applyActions(
          { ...d, rules: d.rules.slice() },
          { kind: "rule", value: rule },
          false,
        );
      check(rule, 404, "Rule unavailable.");
      const matches = previewRun(d, rule);
      return {
        value: rule,
        count: matches.length,
        items: matches.slice(q.offset, q.offset + 100),
      };
    },
  );
  tool(
    "budget_change",
    "Submit Budget actions: transaction, categorize, category, removeCategory, transfer, linkTransfer, trashRows, target, override or bill. Save full {kind:'payee',value,ids:[]} for future only or include selected transaction IDs from budget_preview_payee. Also {kind:'mergePayees',from,to} with two saved IDs or {kind:'ignorePayees',names,ignored}. Save full {kind:'rule',value} including paused:true to pause, move with {kind:'moveRule',id,direction:1} (down) or -1 (up), {kind:'applyRule',ruleId,ids}, {kind:'delete',entity:'rule',id}. Use {kind:'undoRows',id} with a returned edit ID to undo historical rows. Payees and rules require rules:write. History and merges additionally require transactions:write. Use budget_categories for IDs. To edit, send {kind:'category',value:{id,name}} with only changed fields (name, parentId, icon, color, defaultTags, position, archived). Use parentId:null to unnest or archived:true to remove while preserving history. {kind:'removeCategory',id,replace} reassigns references across all dates to the replacement ID and archives the old category. Include the latest revision and a unique requestKey. Set preview to true to review without saving. Authorized changes apply immediately.",
    // Reject stale approvalId submissions instead of silently applying them.
    z.strictObject({
      actions: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
      revision: z.number().int().nonnegative(),
      requestKey: z.string().min(8).max(96),
      preview: z.boolean().optional(),
    }),
    async (q, d) => {
      const actions = q.actions as Action[];
      const required = actions.flatMap((a) => {
        const scope = writeScopes[a.kind];
        check(typeof scope === "string", 403, "Action not allowed.");
        if (a.kind === "delete")
          check(a.entity === "rule", 403, "Only rules can be deleted here.");
        if (a.kind === "payee") {
          // No legacy implicit history updates through MCP.
          const ids = z.array(key).max(5000).default([]).parse(a.ids);
          a.ids = ids;
          if (ids.length) return [scope, "transactions:write"];
        }
        if (a.kind === "mergePayees") return [scope, "transactions:write"];
        // Replacement also rewrites ledger references and retires targets.
        if (a.kind === "removeCategory") {
          const scopes = [scope, "transactions:write", "targets:write"];
          if (d.rules.some((r) => r.categoryId === a.id))
            scopes.push("rules:write");
          if (d.bills.some((b) => b.categoryId === a.id))
            scopes.push("schedules:write");
          return scopes;
        }
        return a.kind === "applyRule" ? [scope, "transactions:write"] : [scope];
      });
      await authorize(required);
      const payload = JSON.stringify(actions);
      check(payload.length < 128000, 413, "Use a smaller change set.");
      const fingerprint = await hash(
          JSON.stringify([q.revision, q.requestKey, actions]),
        ),
        requestKey = "mcp:" + grant.id + ":" + q.requestKey;
      const prior = await db
        .prepare(
          "SELECT fingerprint,revision FROM budget_commits WHERE request_key=?",
        )
        .bind(requestKey)
        .first<{ revision: number; fingerprint: string }>();
      if (prior) {
        check(
          prior.fingerprint === fingerprint,
          409,
          "Request already applied.",
        );
        return { applied: true, revision: prior.revision };
      }
      check(d.revision === q.revision, 409, "Ledger changed. Preview again.");
      const categories = prepareCategories(d, actions);
      for (const action of actions) checkTargetWrite(d, action);
      const priorEdits = new Set(d.edits?.map((e) => e.id));
      const before = totals(d);
      // Replacement edits splits and transfer origins in place.
      const beforeRows = q.preview
        ? new Map(
            d.transactions.map((t) => [t.id, structuredClone(previewRow(t))]),
          )
        : null;
      applyActions(d, actions, await transferScanReady(db));
      for (const a of actions)
        if (a.kind === "removeCategory")
          check(
            d.categories.some((c) => c.id === a.replace && !c.archived),
            409,
            "Keep the replacement category active.",
          );
      const categoryChanges = categories.size
        ? Array.from(categories, ([id, before]) => ({
            id,
            before,
            after: d.categories.find((c) => c.id === id),
          }))
        : undefined;
      const after = totals(d);
      if (beforeRows) {
        const sample = [];
        let changedCount = 0;
        for (const t of d.transactions) {
          const old = beforeRows.get(t.id);
          const current = previewRow(t);
          if (JSON.stringify(old) !== JSON.stringify(current)) {
            changedCount++;
            if (sample.length < 100)
              sample.push({ id: t.id, before: old, after: current });
          }
          beforeRows.delete(t.id);
        }
        for (const [id, old] of beforeRows) {
          if (sample.length === 100) break;
          sample.push({ id, before: old });
        }
        return {
          before,
          after,
          approvalRequired: false,
          categoryChanges,
          changedCount: changedCount + beforeRows.size,
          sample,
        };
      }
      await authorize(required);
      await store.save(d, [], "mcp", requestKey, fingerprint);
      return {
        applied: true,
        before,
        after,
        categoryChanges,
        edits: d.edits
          ?.filter((e) => !priorEdits.has(e.id))
          .map(({ id, name }) => ({ id, name })),
      };
    },
    true,
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}
