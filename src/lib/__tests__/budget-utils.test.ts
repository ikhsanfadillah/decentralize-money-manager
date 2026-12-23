import { describe, expect, it } from "vitest";
import {
  AUTO_TOTAL_BUDGET_ID,
  partitionAndSummarizeBudgets,
} from "../budget-utils";
import type { BudgetProgressItem } from "../tauri-api";

function makeBudget(
  overrides: Partial<BudgetProgressItem>
): BudgetProgressItem {
  return {
    id: "b-1",
    category_id: "cat-1",
    category_name: "Makan",
    period: "MONTHLY",
    amount_limit: 1_000_000,
    alert_threshold_pct: 80,
    spent: 500_000,
    remaining: 500_000,
    pct: 50,
    status: "OK",
    updated_hlc: "1700000000000:00000001:dev1",
    ...overrides,
  };
}

describe("partitionAndSummarizeBudgets", () => {
  it("returns nulls and empty arrays when no budgets exist", () => {
    const result = partitionAndSummarizeBudgets([]);
    expect(result.categoryBudgets).toEqual([]);
    expect(result.autoTotalBudget).toBeNull();
    expect(result.legacyTotalBudget).toBeNull();
    expect(result.effectiveTotalBudget).toBeNull();
  });

  it("auto-calculates Total Pengeluaran from all category budgets and ignores stale legacy manual total", () => {
    const budgets: BudgetProgressItem[] = [
      makeBudget({
        id: "b-legacy-all",
        category_id: null,
        category_name: "Total Pengeluaran",
        amount_limit: 10_000_000,
        spent: 9_000_000,
        remaining: 1_000_000,
        pct: 90,
        status: "WARNING",
      }),
      makeBudget({
        id: "b-food",
        category_id: "cat-food",
        category_name: "Makan & Minum",
        amount_limit: 1_500_000,
        alert_threshold_pct: 80,
        spent: 1_200_000,
        remaining: 300_000,
        pct: 80,
        status: "WARNING",
      }),
      makeBudget({
        id: "b-transport",
        category_id: "cat-transport",
        category_name: "Transportasi",
        amount_limit: 500_000,
        alert_threshold_pct: 80,
        spent: 100_000,
        remaining: 400_000,
        pct: 20,
        status: "OK",
      }),
    ];

    const result = partitionAndSummarizeBudgets(budgets);
    expect(result.categoryBudgets).toHaveLength(2);
    expect(result.legacyTotalBudget?.id).toBe("b-legacy-all");
    expect(result.autoTotalBudget).toMatchObject({
      id: AUTO_TOTAL_BUDGET_ID,
      category_id: null,
      category_name: "Total Pengeluaran",
      amount_limit: 2_000_000,
      spent: 1_300_000,
      remaining: 700_000,
      pct: 65,
      alert_threshold_pct: 80,
      status: "OK",
      categoryCount: 2,
      isAutoCalculated: true,
    });
    expect(result.effectiveTotalBudget).toEqual(result.autoTotalBudget);
  });

  it("computes OVER status when combined spending exceeds combined category limits", () => {
    const result = partitionAndSummarizeBudgets([
      makeBudget({
        id: "b-1",
        category_id: "cat-1",
        amount_limit: 1_000_000,
        spent: 1_300_000,
        remaining: -300_000,
        pct: 130,
        status: "OVER",
      }),
      makeBudget({
        id: "b-2",
        category_id: "cat-2",
        amount_limit: 1_000_000,
        spent: 900_000,
        remaining: 100_000,
        pct: 90,
        status: "WARNING",
      }),
    ]);

    expect(result.autoTotalBudget?.amount_limit).toBe(2_000_000);
    expect(result.autoTotalBudget?.spent).toBe(2_200_000);
    expect(result.autoTotalBudget?.remaining).toBe(-200_000);
    expect(result.autoTotalBudget?.pct).toBe(110);
    expect(result.autoTotalBudget?.status).toBe("OVER");
  });

  it("computes weighted alert threshold across category budgets", () => {
    const result = partitionAndSummarizeBudgets([
      makeBudget({
        id: "b-1",
        category_id: "cat-1",
        amount_limit: 3_000_000,
        alert_threshold_pct: 90,
        spent: 0,
      }),
      makeBudget({
        id: "b-2",
        category_id: "cat-2",
        amount_limit: 1_000_000,
        alert_threshold_pct: 50,
        spent: 0,
      }),
    ]);

    // (3M*90 + 1M*50) / 4M = 320 / 4 = 80
    expect(result.autoTotalBudget?.alert_threshold_pct).toBe(80);
  });

  it("falls back to legacy manual total budget only when no category budgets exist", () => {
    const legacy = makeBudget({
      id: "b-legacy-only",
      category_id: null,
      category_name: "Total Pengeluaran",
      amount_limit: 4_000_000,
      spent: 1_000_000,
      remaining: 3_000_000,
      pct: 25,
      status: "OK",
    });

    const result = partitionAndSummarizeBudgets([legacy]);
    expect(result.categoryBudgets).toEqual([]);
    expect(result.autoTotalBudget).toBeNull();
    expect(result.effectiveTotalBudget).toMatchObject({
      id: "b-legacy-only",
      amount_limit: 4_000_000,
      isAutoCalculated: false,
      categoryCount: 0,
    });
  });
});
