import { expect, it } from "vitest";
import {
  resolvePayee,
  type AliasPayee,
} from "../packages/shared/payee-matching";
import { createPreviewApi } from "../apps/finance/src/client/preview-api";
const church: AliasPayee = {
  name: "The Church of Jesus Christ of Latter-day Saints",
  aliases: ["Ch JesusChrist"],
  aliasModes: { "Ch JesusChrist": "contains" },
};
const short: AliasPayee = {
  name: "Other",
  aliases: ["Jesus"],
  aliasModes: { Jesus: "contains" },
};

it.each(["budget", "finance"] as const)(
  "uses one matching order in %s",
  (app) => {
    const raw = "ACH  CH  JesusChrist #123";
    const match = (payees: AliasPayee[]) =>
      resolvePayee(payees, raw, app).payee;
    expect(match([short, church])).toBe(church);
    expect(resolvePayee([church], "ACH", app, raw).payee).toBe(church);
    const start: AliasPayee = {
      name: "Prefix",
      aliases: ["ACH"],
      aliasModes: { ACH: "starts" },
    };
    const exact: AliasPayee = {
      name: "Exact",
      aliases: [raw],
      aliasModes: { [raw]: "exact" },
    };
    expect(match([church, start])).toBe(start);
    expect(match([start, church, exact])).toBe(exact);
    expect(resolvePayee([exact], raw + " 9", app).payee).toBeUndefined();
    expect(resolvePayee([start], "POS " + raw, app).payee).toBeUndefined();
    expect(resolvePayee([church], "  ", app).payee).toBeUndefined();
  },
);
it("keeps the sample ledger usable for history selection and undo", () => {
  const api = createPreviewApi("2026-12-20");
  const send = (url: string, value: unknown) =>
    api(url, { method: "POST", body: JSON.stringify(value) });
  const [{ name }] = api("/payee-names") as { name: string }[];
  const change = {
    id: crypto.randomUUID(),
    revision: 0,
    value: {
      name: "Saved business",
      tags: [],
      category_id: null,
      domain: "",
      aliases: [name],
      aliasModes: { [name]: "contains" },
    },
  };
  const { matches } = send("/payees/preview", change) as {
    matches: { id: string; revision: number; before: string }[];
  };
  expect(matches.length).toBeGreaterThan(1);
  const [first, second] = matches;
  const { undoId } = send("/payees", { ...change, items: [first] }) as {
    undoId: string;
  };
  const read = (id: string) => api("/transactions/" + id);
  expect(read(first.id)).toMatchObject({ display_payee: "Saved business" });
  expect(read(second.id)).toMatchObject({ display_payee: second.before });
  send("/payees/undo", { undoId });
  expect(read(first.id)).toMatchObject({ display_payee: first.before });
  expect(api("/payees")).toHaveLength(1);
});
