import { dateSchema } from "../shared/models";
import type { CalendarData } from "../shared/calendar";

// Finance stores closing balances, not openings. Roll each one backward or
// forward to the start of the requested month using only posted activity.
// Fetch the narrow month projection in the same read as its openings.
export async function readCalendar(
  db: D1Database,
  month: string,
  today: string,
): Promise<CalendarData> {
  const start = dateSchema.parse(month + "-01");
  const through = dateSchema.parse(today);
  const [openings, items] = await db.batch([
    db
      .prepare(
        `WITH anchors AS (
      SELECT id,balance,COALESCE(substr(balance_at,1,10),?) AS day
      FROM accounts WHERE archived=0 AND kind NOT IN ('vehicle','real_asset')
    )
    SELECT a.id, a.balance + CASE WHEN a.day < ? THEN
      COALESCE((SELECT SUM(amount) FROM transactions
        WHERE account_id=a.id AND deleted=0 AND pending=0 AND posted>a.day AND posted<?),0)
    ELSE
      -COALESCE((SELECT SUM(amount) FROM transactions
        WHERE account_id=a.id AND deleted=0 AND pending=0 AND posted>=? AND posted<=a.day),0)
    END AS balance FROM anchors a`,
      )
      .bind(through, start, start, start),
    db
      .prepare(
        `SELECT t.id,t.posted,t.account_id,t.amount,t.pending,t.description,t.merchant,t.type,
      c.name AS category_name,(SELECT COUNT(*) FROM splits WHERE transaction_id=t.id) AS split_count
      FROM transactions t JOIN accounts a ON a.id=t.account_id
      LEFT JOIN categories c ON c.id=t.category_id
      WHERE t.deleted=0 AND a.archived=0 AND a.kind NOT IN ('vehicle','real_asset')
        AND t.posted>=? AND t.posted<date(?, '+1 month')
      ORDER BY t.posted,t.id`,
      )
      .bind(start, start),
  ]);
  return {
    openings: openings.results as CalendarData["openings"],
    items: items.results as CalendarData["items"],
  };
}
