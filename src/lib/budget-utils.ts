import type { BudgetProgressItem, BudgetStatus } from "./tauri-api";

export const AUTO_TOTAL_BUDGET_ID = "__AUTO_TOTAL__";

export interface ComputedTotalBudget extends BudgetProgressItem {
  categoryCount: number;
  isAutoCalculated: boolean;
}

export interface PartitionedBudgets {
  /** Active per-category budgets (excludes legacy manual category_id === null rows). */
  categoryBudgets: BudgetProgressItem[];
  /** Auto-calculated total from all category budgets, or null if none exist. */
  autoTotalBudget: ComputedTotalBudget | null;
  /** Legacy manual total budget row (category_id === null), if present in DB. */
  legacyTotalBudget: BudgetProgressItem | null;
  /**
   * Effective total budget: always the auto-calculated sum when at least one
   * category budget exists; falls back to legacy manual row only when there
   * are no category budgets yet.
   */
  effectiveTotalBudget: ComputedTotalBudget | null;
}

export function getBudgetStatus(
  pct: number,
  alertThresholdPct: number
): BudgetStatus {
  if (pct < alertThresholdPct) return "OK";
  if (pct <= 100) return "WARNING";
  return "OVER";
}

/**
 * Separates category budgets from any legacy manual total budget row and
 * automatically calculates Total Pengeluaran from all category budgets.
 */
export function partitionAndSummarizeBudgets(
  budgets: BudgetProgressItem[]
): PartitionedBudgets {
  const categoryBudgets = budgets.filter((b) => b.category_id !== null);
  const legacyTotalBudget =
    budgets.find((b) => b.category_id === null) ?? null;

  let autoTotalBudget: ComputedTotalBudget | null = null;

  if (categoryBudgets.length > 0) {
    const amountLimit = categoryBudgets.reduce(
      (sum, b) => sum + b.amount_limit,
      0
    );
    const spent = categoryBudgets.reduce((sum, b) => sum + b.spent, 0);
    const remaining = amountLimit - spent;
    const pct =
      amountLimit > 0 ? Math.trunc((spent * 100) / amountLimit) : 0;

    const weightedThresholdSum = categoryBudgets.reduce(
      (sum, b) => sum + b.alert_threshold_pct * b.amount_limit,
      0
    );
    const rawThreshold =
      amountLimit > 0 ? Math.round(weightedThresholdSum / amountLimit) : 80;
    const alertThresholdPct = Math.max(1, Math.min(100, rawThreshold));

    const latestHlc = categoryBudgets.reduce(
      (max, b) => (b.updated_hlc > max ? b.updated_hlc : max),
      ""
    );

    autoTotalBudget = {
      id: AUTO_TOTAL_BUDGET_ID,
      category_id: null,
      category_name: "Total Pengeluaran",
      period: "MONTHLY",
      amount_limit: amountLimit,
      alert_threshold_pct: alertThresholdPct,
      spent,
      remaining,
      pct,
      status: getBudgetStatus(pct, alertThresholdPct),
      updated_hlc: latestHlc,
      categoryCount: categoryBudgets.length,
      isAutoCalculated: true,
    };
  }

  const effectiveTotalBudget: ComputedTotalBudget | null =
    autoTotalBudget ??
    (legacyTotalBudget
      ? {
          ...legacyTotalBudget,
          category_name: "Total Pengeluaran",
          categoryCount: 0,
          isAutoCalculated: false,
        }
      : null);

  return {
    categoryBudgets,
    autoTotalBudget,
    legacyTotalBudget,
    effectiveTotalBudget,
  };
}
