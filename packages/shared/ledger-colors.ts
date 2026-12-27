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

const avatarColors = [
  "#6c46bf",
  "#b63669",
  "#147367",
  "#b04b20",
  "#2d5ec2",
  "#0c728d",
  "#8e3da0",
  "#427329",
];

export function avatarColor(name: string) {
  let hash = 0;
  for (const c of name.toLowerCase())
    hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return avatarColors[hash % avatarColors.length];
}
