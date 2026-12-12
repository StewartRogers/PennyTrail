import { describe, expect, it } from "vitest";
import { emptyState, normalizeState } from "@/lib/storeState";

describe("normalizeState", () => {
  it("maps the retired entry statuses onto Projected and Actual", () => {
    const stored = {
      ...emptyState(),
      cashFlowEntries: [{ id: "a", status: "planned" }, { id: "b", status: "scheduled", confirmationCode: "123" }, { id: "c", status: "posted" }, { id: "d", status: "skipped" }, { id: "e", status: "actual" }],
    };
    const state = normalizeState(stored, "test");
    expect(state.cashFlowEntries.map((e) => e.status)).toEqual(["projected", "projected", "actual", "skipped", "actual"]);
    expect(state.cashFlowEntries[1].confirmationCode).toBe("123");
  });

  it("drops the retired date-is-an-estimate flag from items and entries", () => {
    const stored = {
      ...emptyState(),
      cashFlowItems: [{ id: "i", name: "CTB", dateUncertain: true }],
      cashFlowEntries: [{ id: "e", status: "projected", dateUncertain: true }],
    };
    const state = normalizeState(stored, "test");
    expect(state.cashFlowItems[0]).toEqual({ id: "i", name: "CTB" });
    expect(state.cashFlowEntries[0]).toEqual({ id: "e", status: "projected" });
  });

  it("fills in a missing collection", () => {
    expect(normalizeState({ cards: [] }, "test").cashFlowEntries).toEqual([]);
  });
});
