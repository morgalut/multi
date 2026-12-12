import type { DatabaseSync } from "node:sqlite";
export async function increment(db: DatabaseSync, barrier: () => Promise<void>, amount: number): Promise<void> {
  await barrier();
  db.prepare("UPDATE counters SET balance = balance + ? WHERE id = 1").run(amount);
}
