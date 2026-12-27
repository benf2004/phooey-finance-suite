import { fluentGlyph } from "../../../../packages/shared/icons/catalog";
import "../../../../packages/shared/icons/font.css";
import type { CSSProperties, ReactNode } from "react";
import type { Category } from "../model";
import { parentAt } from "../planning";
import { avatarColors, colors, known, symbols } from "../categorySymbols";
import "./icons.css";

export { symbols };

export function avatarColor(name: string) {
  let hash = 0;
  for (const c of name.toLowerCase())
    hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return avatarColors[hash % avatarColors.length];
}

export function IconBadge({
  color,
  children,
}: {
  color: string;
  children: ReactNode;
}) {
  return (
    <i
      className="ledger-icon"
      aria-hidden="true"
      style={{ "--icon-color": color } as CSSProperties}
    >
      {children}
    </i>
  );
}

type CategoryProps = {
  category: Pick<
    Category,
    "id" | "name" | "parentId" | "icon" | "color" | "moves"
  >;
  categories?: Category[];
  day?: string;
};
export function categoryAppearance({
  category,
  categories = [],
  day,
}: CategoryProps) {
  let icon = category.icon,
    color = category.color;
  let current: Category | undefined = category;
  let suggested = known[category.name.toLowerCase()];
  let familyName = category.name;
  for (let i = 0; current && i < 3; i++) {
    const parent = parentAt(current, day);
    current = categories.find((c) => c.id === parent);
    if (!current) break;
    suggested ??= known[current.name.toLowerCase()];
    familyName = current.name;
    icon ??= current.icon;
    color ??= current.color;
  }
  const key = icon ?? suggested;
  const glyph = fluentGlyph(key);
  const symbol = Object.hasOwn(symbols, key)
    ? (key as keyof typeof symbols)
    : "other";
  const tint =
    symbol === "other" && (!icon || glyph) && familyName
      ? avatarColor(familyName)
      : colors[symbol];
  return { Icon: symbols[symbol], glyph, color: color ?? tint };
}

export function CategoryIcon(props: CategoryProps) {
  const { Icon, glyph, color } = categoryAppearance(props);
  return (
    <IconBadge color={color}>
      {glyph ? <span className="fluent-glyph">{glyph}</span> : <Icon />}
    </IconBadge>
  );
}
