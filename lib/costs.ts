import { desc, eq, isNull, or, sql } from "drizzle-orm";
import type { DB } from "./db/client";
import { usageEvents } from "./db/schema";
import { costOf, isEstimated } from "./pricing";

export type PricingRun = {
  scanned: number;
  priced: number;
  /** Requests whose model has no entry in lib/pricing.ts, by model id. */
  unpriced: Map<string, number>;
  /** Requests priced from a sibling version's rate because the model has none yet, by model id. */
  estimated: Map<string, number>;
};

const bump = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);

/**
 * Prices recorded requests from the current table in lib/pricing.ts.
 *
 * `scope: "missing"` only touches rows with no cost or an estimated one — cheap enough to run on
 * every boot, and a no-op once every model has its own rate. `scope: "all"` re-prices everything,
 * which is what you want after changing a rate.
 *
 * A request that carried no tokens (refused, or a 429 from upstream) prices at zero rather than
 * staying NULL, so NULL keeps its single meaning: the model has no published rate.
 */
export function priceRequests(db: DB, scope: "missing" | "all"): PricingRun {
  const rows = db
    .select({
      id: usageEvents.id,
      model: usageEvents.model,
      input: usageEvents.inputTokens,
      output: usageEvents.outputTokens,
      cacheCreation: usageEvents.cacheCreationTokens,
      cacheCreation1h: usageEvents.cacheCreation1hTokens,
      cacheRead: usageEvents.cacheReadTokens,
      costUsd: usageEvents.costUsd,
      costEstimated: usageEvents.costEstimated,
    })
    .from(usageEvents)
    // Unpriced rows stay NULL and estimated ones stay flagged, so both get re-examined on the next
    // boot, which is what settles them once their rate is added.
    .where(scope === "missing" ? or(isNull(usageEvents.costUsd), eq(usageEvents.costEstimated, true)) : undefined)
    .all();

  const run: PricingRun = { scanned: rows.length, priced: 0, unpriced: new Map(), estimated: new Map() };
  if (rows.length === 0) return run;

  db.transaction((tx) => {
    for (const r of rows) {
      const cost = costOf(r.model, r);
      if (cost === null) {
        if (r.input || r.output || r.cacheCreation || r.cacheRead) bump(run.unpriced, r.model ?? "(none)");
        continue;
      }
      // Zero tokens cost zero at any rate, so there is nothing to estimate.
      const costEstimated = cost > 0 && isEstimated(r.model);
      if (costEstimated) bump(run.estimated, r.model!);
      if (cost === r.costUsd && costEstimated === r.costEstimated) continue;
      tx.update(usageEvents).set({ costUsd: cost, costEstimated }).where(eq(usageEvents.id, r.id)).run();
      run.priced++;
    }
  });
  return run;
}

export type ModelCostStatus = {
  model: string;
  requests: number;
  /**
   * Requests that carried tokens but have no cost, so real spend is missing from the totals.
   * A refused request has no tokens and no cost either way, which is not a gap.
   */
  missing: number;
  tokens: number;
  cost: number;
};

const tokenSum = sql`(${usageEvents.inputTokens} + ${usageEvents.outputTokens} + ${usageEvents.cacheCreationTokens} + ${usageEvents.cacheReadTokens})`;

/** What the database actually holds, per model. Used to explain a total rather than just show it. */
export function costStatus(db: DB): ModelCostStatus[] {
  return db
    .select({
      model: sql<string>`coalesce(${usageEvents.model}, '(none)')`,
      requests: sql<number>`count(*)`,
      missing: sql<number>`sum(case when ${usageEvents.costUsd} is null and ${tokenSum} > 0 then 1 else 0 end)`,
      tokens: sql<number>`coalesce(sum(${tokenSum}), 0)`,
      cost: sql<number>`coalesce(sum(${usageEvents.costUsd}), 0)`,
    })
    .from(usageEvents)
    .groupBy(usageEvents.model)
    .orderBy(desc(sql`count(*)`))
    .all();
}
