import type { ReactNode } from "react";
import "./recent-transaction.css";

export function RecentTransaction({
  icon,
  name,
  category,
  amount,
  date,
  current,
  onOpen,
}: {
  icon: ReactNode;
  name: string;
  category: ReactNode;
  amount: ReactNode;
  date: string;
  current?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="home-item recent-transaction"
      data-current={current || undefined}
      onClick={onOpen}
    >
      {icon}
      <span className="home-copy">
        {name}
        <small>{category}</small>
      </span>
      <span className="home-amount">
        {amount}
        <small>{date}</small>
      </span>
    </button>
  );
}
