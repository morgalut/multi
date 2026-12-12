import type { DatabaseSync } from "node:sqlite";
export async function increment(db: DatabaseSync, barrier: () => Promise<void>, amount: number): Promise<void> {
  const current = db.prepare("SELECT balance FROM counters WHERE id = 1").get() as { balance: number };
  await barrier();
  db.prepare("UPDATE counters SET balance = ? WHERE id = 1").run(current.balance + amount);
}
