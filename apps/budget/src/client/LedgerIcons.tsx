import { useMerchantIcon } from "../../../../packages/shared/useMerchantIcon";
import { accountColor } from "../../../../packages/shared/ledger-colors";
import { Context } from "./workspace";
import { brandUrl, sampleBrand } from "../../../../packages/shared/brands";
import { useContext, useState } from "react";
import { ArrowLeftRight, Banknote, Ellipsis, Split, Store } from "lucide-react";
import type { Account, Data, Transaction } from "../model";
import { findPayee } from "../server/categorization";
import { CategoryIcon, IconBadge, avatarColor } from "./CategoryIcon";

import { accountIcons } from "../../../../packages/shared/AccountFields";
export function AccountIcon({ account }: { account?: Pick<Account, "kind"> }) {
  const kind = account?.kind ?? "cash";
  const Icon = accountIcons[kind];
  const color = accountColor(kind);
  return (
    <IconBadge color={color}>
      <Icon />
    </IconBadge>
  );
}

export function PayeeIcon({
  data,
  name,
  payeeId,
  lookup = true,
}: {
  data: Pick<Data, "payees">;
  name: string;
  payeeId?: string;
  lookup?: boolean;
}) {
  const [failed, setFailed] = useState<string>();
  const payee =
    (payeeId && data.payees?.find((p) => p.id === payeeId)) ||
    findPayee(data.payees, name);
  const label = (payee?.name || name).trim();
  const initial = label.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase();
  const workspace = useContext(Context);
  const manual = payee?.logo;
  // An explicit logo takes priority. A remote editor link is never requested
  // directly by the register, including if the automatic provider is offline.
  const directory = workspace?.session?.merchantIcons;
  const cached = useMerchantIcon(
    directory && !workspace.demo && lookup && !manual && workspace.household
      ? import.meta.env.BASE_URL +
          "api/households/" +
          encodeURIComponent(workspace.household.id)
      : undefined,
    label,
    workspace?.data?.revision,
  );
  const logo = manual
    ? typeof location !== "undefined" &&
      manual.startsWith(location.origin + "/")
      ? manual
      : undefined
    : workspace?.demo
      ? sampleBrand(label)
      : lookup && workspace?.household
        ? directory
          ? cached
          : brandUrl(workspace.session?.logoDevKey, label, undefined, false)
        : undefined;
  const localLogo = logo && logo !== failed;
  return (
    <IconBadge color={avatarColor(label)}>
      {localLogo ? (
        <img
          alt=""
          src={logo}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(logo)}
        />
      ) : (
        initial || <Store />
      )}
    </IconBadge>
  );
}

export function TransactionIcon({
  data,
  transaction: t,
}: {
  data: Pick<Data, "categories">;
  transaction: Pick<Transaction, "type" | "date" | "categoryId" | "splits">;
}) {
  if (t.type === "transfer")
    return (
      <IconBadge color="#617080">
        <ArrowLeftRight />
      </IconBadge>
    );
  if (t.splits?.length)
    return (
      <IconBadge color="#7148be">
        <Split />
      </IconBadge>
    );
  const category = data.categories.find((c) => c.id === t.categoryId);
  if (category)
    return (
      <CategoryIcon
        category={category}
        categories={data.categories}
        day={t.date}
      />
    );
  return t.type === "income" ? (
    <IconBadge color="#10764d">
      <Banknote />
    </IconBadge>
  ) : (
    <IconBadge color="#677684">
      <Ellipsis />
    </IconBadge>
  );
}
