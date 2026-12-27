import { hash } from "../../finance/src/server/util";
import { openCell, probeShard } from "../../../packages/shards/storage";
import { decrypt } from "../../finance/src/server/auth";
import type { AppEnv } from "../../finance/src/server/auth";
import { requireBinding, type Group, type Product } from "./product-routing";

// A tenant key is independently wrapped, never the shard's database name.
// The Invoicer Worker only receives the Invoicer wrapping key.
export async function businessKey(
  env: Group,
  product: Product,
  row: { wrapped_key: string | null; cell: string },
) {
  const ENCRYPTION_KEY =
    product === "finance" ? env.LEDGER_WRAP_KEY : env.INVOICE_WRAP_KEY;
  requireBinding(ENCRYPTION_KEY && row.wrapped_key);
  const plain = JSON.parse(
    await decrypt({ ENCRYPTION_KEY } as AppEnv, row.wrapped_key),
  );
  requireBinding(
    plain.product === product &&
      plain.cell === row.cell &&
      typeof plain.key === "string",
  );
  return plain.key as string;
}
export async function businessStorage(
  env: Group,
  id: string,
  product: Product,
) {
  const { db, row } = await openCell(env, env.CONTROL, product, id);
  return { db, key: await businessKey(env, product, row) };
}

export function probeBusiness(env: Group, product: Product) {
  requireBinding(
    env.PRODUCT_TARGET === "phooey-group-" + product + "-shards" &&
      env.PRODUCT_MODE === "shared",
  );
  return probeShard(env, product, async (row) => {
    requireBinding(
      (await hash(await businessKey(env, product, row))) === row.fingerprint,
    );
  });
}
