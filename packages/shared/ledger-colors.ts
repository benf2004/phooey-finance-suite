import { isCredit, isValued, type AccountKind } from "./account-kinds";

export function accountColor(kind: AccountKind) {
  return isCredit(kind)
    ? "#b65a12"
    : isValued(kind)
      ? "#7647c2"
      : kind === "cash" || kind === "savings"
        ? "#07826c"
        : "#3165e2";
}

export { avatarColor } from "./avatar-color";
