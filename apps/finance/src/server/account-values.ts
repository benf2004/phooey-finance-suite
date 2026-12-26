import {
  vehicleSchema,
  vehicleValue,
} from "../../../../packages/shared/account-kinds";
import type { Account } from "../shared/models";

export type StoredAccount = Omit<Account, "vehicle"> & {
  vehicle: string | null;
};

// Persist the last quoted value, never a moving estimate. Repeated reads
// therefore use the same depreciation basis, including after a restore.
export function currentAccount(
  row: StoredAccount,
  day = new Date().toISOString().slice(0, 10),
): Account {
  const { vehicle: encoded, ...account } = row;
  if (account.kind !== "vehicle" || !encoded || !account.balance_at)
    return account;
  const vehicle = vehicleSchema.parse(JSON.parse(encoded));
  return {
    ...account,
    vehicle,
    balance: vehicleValue(
      account.balance,
      account.balance_at.slice(0, 10),
      day,
      vehicle,
    ),
  };
}
