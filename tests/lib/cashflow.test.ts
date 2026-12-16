import { describe, expect, it } from "vitest";
import {
  defaultCheckpointDates,
  defaultPeriods,
  entryDate,
  expectedAmountFor,
  flowGroupName,
  generateMonthEntries,
  isOverdue,
  isPaymentSetUp,
  monthFlow,
  needsScheduling,
  occurrenceForAddedEntry,
  periodIndexForDate,
  periodSpans,
  periodSpend,
  propagateCarriedOpenings,
  sortPeriods,
  startMonth,
  summarizeMonth,
} from "@/lib/cashflow";
import { defaultBankHolidays } from "@/lib/businessDays";
import type { BankAccount, CashFlowEntry, CashFlowItem, CashFlowMonth } from "@/lib/types";

let seq = 0;
const newId = (prefix = "id") => `${prefix}_${++seq}`;

function month(overrides: Partial<CashFlowMonth> = {}): CashFlowMonth {
  const key = overrides.month ?? "2026-10";
  return {
    id: "m_oct",
    accountId: "acct",
    month: key,
    openingBalance: 10000,
    openingSource: "manual",
    dailySpendRate: 50,
    periods: defaultPeriods(key, () => newId("p")),
    closed: false,
    ...overrides,
  };
}

function entry(overrides: Partial<CashFlowEntry>): CashFlowEntry {
  return {
    id: newId("e"),
    monthId: "m_oct",
    itemId: null,
    name: "Entry",
    kind: "bill",
    dueDate: overrides.postingDate ?? "2026-10-01",
    postingDate: "2026-10-01",
    expectedAmount: 0,
    status: "projected",
    ...overrides,
  };
}

function item(overrides: Partial<CashFlowItem>): CashFlowItem {
  return {
    id: newId("item"),
    accountId: "acct",
    name: "Item",
    kind: "bill",
    amountMode: "fixed",
    defaultAmount: 100,
    recurrence: { type: "monthly", day: 1 },
    roll: "next",
    settlement: "manual",
    active: true,
    ...overrides,
  };
}

const account: BankAccount = {
  id: "acct",
  name: "Chequing",
  institution: "Bank",
  last4: "0000",
  color: "oklch(0.55 0.13 250)",
  dailySpendRate: 50,
  bankHolidays: defaultBankHolidays(2024, 2027),
};

describe("checkpoints and periods", () => {
  it.each([
    ["2024-01", ["2024-01-05", "2024-01-12", "2024-01-31"]],
    ["2025-06", ["2025-06-06", "2025-06-13", "2025-06-30"]],
    ["2026-10", ["2026-10-02", "2026-10-09", "2026-10-31"]],
    ["2026-11", ["2026-11-06", "2026-11-13", "2026-11-30"]],
    ["2026-05", ["2026-05-01", "2026-05-08", "2026-05-31"]], // starts on a Friday
    ["2024-02", ["2024-02-02", "2024-02-09", "2024-02-29"]],
  ])("%s defaults to the first Friday, second Friday, and month end", (key, dates) => {
    expect(defaultCheckpointDates(key)).toEqual(dates);
  });

  it("counts period days inclusively, matching the spreadsheet's Weekly Spend", () => {
    // $50 × 2, 7, 22 days = 100, 350, 1100 — the October 2026 sheet's estimates.
    const m = month();
    const spans = periodSpans(m.month, sortPeriods(m.periods));
    expect(spans.map((s) => s.days)).toEqual([2, 7, 22]);
    expect(spans.map((s, i) => periodSpend(sortPeriods(m.periods)[i], s, 50))).toEqual([100, 350, 1100]);
    // January 2024: 5, 7, 19 days = 250, 350, 950.
    const jan = month({ month: "2024-01", periods: defaultPeriods("2024-01", () => newId("p")) });
    expect(periodSpans(jan.month, sortPeriods(jan.periods)).map((s) => s.days)).toEqual([5, 7, 19]);
    // A month that starts on a Friday has a one-day first period.
    const may = month({ month: "2026-05", periods: defaultPeriods("2026-05", () => newId("p")) });
    expect(periodSpans(may.month, sortPeriods(may.periods)).map((s) => s.days)).toEqual([1, 7, 23]);
  });

  it("every month's periods add up to the days in the month", () => {
    for (let y = 2024; y <= 2027; y++) {
      for (let m = 1; m <= 12; m++) {
        const key = `${y}-${String(m).padStart(2, "0")}`;
        const spans = periodSpans(key, sortPeriods(defaultPeriods(key, () => newId("p"))));
        const total = spans.reduce((sum, s) => sum + s.days, 0);
        expect(total).toBe(new Date(Date.UTC(y, m, 0)).getUTCDate());
      }
    }
  });

  it("multiplies the daily rate in cents, so odd rates stay exact", () => {
    const m = month();
    const p = sortPeriods(m.periods)[2];
    const span = periodSpans(m.month, sortPeriods(m.periods))[2];
    expect(periodSpend(p, span, 33.33)).toBe(733.26); // 22 × 33.33
    expect(periodSpend(p, span, 0.1)).toBe(2.2);
  });

  it("uses an override instead of the rate when set, including zero", () => {
    const m = month();
    const span = periodSpans(m.month, sortPeriods(m.periods))[0];
    expect(periodSpend({ ...m.periods[0], spendOverride: 275 }, span, 50)).toBe(275);
    expect(periodSpend({ ...m.periods[0], spendOverride: 0 }, span, 50)).toBe(0);
  });

  it("assigns a checkpoint date to its own period and later dates to the next", () => {
    const m = month();
    const spans = periodSpans(m.month, sortPeriods(m.periods));
    expect(periodIndexForDate("2026-10-01", spans)).toBe(0);
    expect(periodIndexForDate("2026-10-02", spans)).toBe(0);
    expect(periodIndexForDate("2026-10-03", spans)).toBe(1);
    expect(periodIndexForDate("2026-10-09", spans)).toBe(1);
    expect(periodIndexForDate("2026-10-10", spans)).toBe(2);
    expect(periodIndexForDate("2026-11-02", spans)).toBe(2); // past the month: last period
    expect(periodIndexForDate("2026-09-30", spans)).toBe(0); // before it: first
  });
});

describe("entry helpers", () => {
  it("uses the posted date once there is one", () => {
    expect(entryDate({ postingDate: "2026-10-09" })).toBe("2026-10-09");
    expect(entryDate({ postingDate: "2026-10-09", postedDate: "2026-10-13" })).toBe("2026-10-13");
  });

  it("only flags manual planned bills as needing scheduling", () => {
    expect(needsScheduling({ kind: "bill", status: "projected", settlement: "manual" })).toBe(true);
    expect(needsScheduling({ kind: "bill", status: "projected" })).toBe(true); // manual by default
    expect(needsScheduling({ kind: "bill", status: "projected", settlement: "auto" })).toBe(false);
    expect(needsScheduling({ kind: "bill", status: "projected", settlement: "external" })).toBe(false);
    expect(needsScheduling({ kind: "bill", status: "projected", settlement: "manual", scheduledDate: "2026-10-05" })).toBe(false);
    expect(needsScheduling({ kind: "deposit", status: "projected", settlement: "manual" })).toBe(false);
    // A confirmation number means the payment is set up, whatever the status says.
    expect(needsScheduling({ kind: "bill", status: "projected", settlement: "manual", confirmationCode: "136266" })).toBe(false);
  });

  it("treats a confirmation number on a planned entry as a payment set up", () => {
    expect(isPaymentSetUp({ status: "projected", scheduledDate: "2026-10-05" })).toBe(true);
    expect(isPaymentSetUp({ status: "projected", confirmationCode: "136266" })).toBe(true);
    expect(isPaymentSetUp({ status: "projected" })).toBe(false);
    expect(isPaymentSetUp({ status: "actual", confirmationCode: "136266" })).toBe(false);
  });

  it("calls an outstanding entry overdue once its date has passed, scheduled or not", () => {
    expect(isOverdue({ status: "projected", postingDate: "2026-10-17" }, "2026-10-18")).toBe(true);
    expect(isOverdue({ status: "projected", postingDate: "2026-10-18" }, "2026-10-18")).toBe(false);
    expect(isOverdue({ status: "actual", postingDate: "2026-10-01" }, "2026-10-18")).toBe(false);
    expect(isOverdue({ status: "skipped", postingDate: "2026-10-01" }, "2026-10-18")).toBe(false);
  });
});

describe("summarizeMonth", () => {
  // Invented amounts, worked by hand:
  //   P1 Oct 1–2   opening 10,000.00 − spend 100 − 1,500 + 3,000.50 − 222.47 = 11,178.03
  //                actual 11,150.01 → variance −28.02, implied spend 128.02 (64.01/day)
  //   P2 Oct 3–9   opening 11,150.01 − 350 − 28.92 − 754.30 (BMO skipped) = 10,016.79
  //   P3 Oct 10–31 opening 10,016.79 − 1,100 + 3,000.50 + 502.35 − 188.77 = 12,230.87
  function october() {
    const m = month();
    const [p1] = sortPeriods(m.periods);
    p1.actualBalance = 11150.01;
    const entries = [
      entry({ name: "Rent part 1", expectedAmount: 1500, postingDate: "2026-10-01", status: "actual", postedDate: "2026-10-01" }),
      entry({ name: "SR pay", kind: "deposit", expectedAmount: 3000.5, postingDate: "2026-10-01", status: "actual" }),
      entry({ name: "CIBC", expectedAmount: 200, actualAmount: 222.47, postingDate: "2026-10-01", status: "actual" }),
      entry({ name: "Insurance", expectedAmount: 28.92, postingDate: "2026-10-09", status: "actual" }),
      entry({ name: "Simplii", expectedAmount: 754.3, postingDate: "2026-10-09", confirmationCode: "104238" }),
      entry({ name: "BMO Porter", expectedAmount: 0, postingDate: "2026-10-09", status: "skipped" }),
      entry({ name: "SR pay", kind: "deposit", expectedAmount: 3000.5, postingDate: "2026-10-15" }),
      entry({ name: "Child Tax Benefit", kind: "deposit", expectedAmount: 502.35, postingDate: "2026-10-20", settlement: "external" }),
      entry({ name: "BC Hydro", expectedAmount: 188.77, postingDate: "2026-10-23" }),
    ];
    return { m, entries };
  }

  it("computes each period's opening, spend, totals, and projection", () => {
    const { m, entries } = october();
    const s = summarizeMonth(m, entries);
    expect(s.periods.map((p) => [p.opening, p.spend, p.deposits, p.bills, p.projected])).toEqual([
      [10000, 100, 3000.5, 1722.47, 11178.03],
      [11150.01, 350, 0, 783.22, 10016.79],
      [10016.79, 1100, 3502.85, 188.77, 12230.87],
    ]);
  });

  it("lists an Excluded entry (paid from another account) without counting it, like Skipped", () => {
    const { m, entries } = october();
    const before = summarizeMonth(m, entries);
    const excluded = entry({ name: "Visa (paid from savings)", expectedAmount: 500, postingDate: "2026-10-23", status: "excluded" });
    const after = summarizeMonth(m, [...entries, excluded]);
    expect(after.periods.map((p) => [p.deposits, p.bills, p.projected])).toEqual(before.periods.map((p) => [p.deposits, p.bills, p.projected]));
    expect(after.closingBalance).toBe(before.closingBalance);
    expect(after.lowPoint).toEqual(before.lowPoint);
    const row = after.periods[2].rows.find((r) => r.entry === excluded)!;
    expect(row.counted).toBe(false);
    expect(row.amount).toBe(500);
  });

  it("works out the variance and implied spend at a recorded checkpoint", () => {
    const { m, entries } = october();
    const [p1, p2] = summarizeMonth(m, entries).periods;
    expect(p1.actual).toBe(11150.01);
    expect(p1.variance).toBe(-28.02);
    expect(p1.impliedSpend).toBe(128.02);
    expect(p1.impliedDailySpend).toBe(64.01);
    expect(p2.actual).toBeUndefined();
    expect(p2.variance).toBeUndefined();
  });

  it("totals the month and reconciles opening + flows + variance = close", () => {
    const { m, entries } = october();
    const s = summarizeMonth(m, entries);
    expect(s.deposits).toBe(6503.35);
    expect(s.bills).toBe(2694.46);
    expect(s.spend).toBe(1550);
    expect(s.projectedClose).toBe(12230.87);
    expect(s.closingBalance).toBe(12230.87);
    expect(s.closingIsActual).toBe(false);
    expect(s.impliedSpend).toBe(128.02);
    const reconciled = Math.round((s.opening - s.spend + s.deposits - s.bills + (s.periods[0].variance ?? 0)) * 100) / 100;
    expect(reconciled).toBe(s.closingBalance);
  });

  it("gives every row its running balance, after the Weekly Spend line", () => {
    const { m, entries } = october();
    const s = summarizeMonth(m, entries);
    expect(s.periods[0].rows.map((r) => r.balanceAfter)).toEqual([8400, 11400.5, 11178.03]);
    // A skipped row leaves the balance where it was.
    const p2 = s.periods[1].rows;
    expect(p2.map((r) => [r.entry.name, r.counted, r.balanceAfter])).toEqual([
      ["Insurance", true, 10771.09],
      ["Simplii", true, 10016.79],
      ["BMO Porter", false, 10016.79],
    ]);
  });

  it("uses the actual amount over the expected one", () => {
    const { m, entries } = october();
    const cibc = summarizeMonth(m, entries).periods[0].rows[2];
    expect(cibc.amount).toBe(222.47);
  });

  it("finds the lowest projected balance ahead, ignoring recorded periods", () => {
    const { m, entries } = october();
    // P1 is recorded. P3 opens at 10,016.79 and takes the 1,100 spend first.
    expect(summarizeMonth(m, entries).lowPoint).toEqual({ balance: 8916.79, date: "2026-10-10" });
  });

  it("counts every deposit on its own date when finding the low point", () => {
    const m = month({ openingBalance: 1000 });
    for (const p of m.periods) p.spendOverride = 0;
    const entries = [
      entry({ name: "Benefit", kind: "deposit", expectedAmount: 500, postingDate: "2026-10-05", settlement: "external" }),
      entry({ name: "Big bill", expectedAmount: 1200, postingDate: "2026-10-07" }),
    ];
    const s = summarizeMonth(m, entries);
    // The deposit lands before the bill: 1000 + 500 − 1200 = 300.
    expect(s.lowPoint).toEqual({ balance: 300, date: "2026-10-07" });
    expect(s.projectedClose).toBe(300);
  });

  it("has no low point once every checkpoint is recorded", () => {
    const m = month();
    for (const p of m.periods) p.actualBalance = 5000;
    const s = summarizeMonth(m, []);
    expect(s.lowPoint).toBeNull();
    expect(s.closingIsActual).toBe(true);
    expect(s.closingBalance).toBe(5000);
  });

  it("carries a recorded checkpoint into the next period's opening", () => {
    const { m, entries } = october();
    sortPeriods(m.periods)[1].actualBalance = 10000;
    const s = summarizeMonth(m, entries);
    expect(s.periods[2].opening).toBe(10000);
    expect(s.periods[1].variance).toBe(-16.79);
    expect(s.periods[2].projected).toBe(12214.08);
  });

  it("counts an entry in the period of its posted date, not its expected one", () => {
    const m = month();
    const late = entry({ name: "Late", expectedAmount: 100, postingDate: "2026-10-09", postedDate: "2026-10-13", status: "actual" });
    const s = summarizeMonth(m, [late]);
    expect(s.periods[1].rows).toHaveLength(0);
    expect(s.periods[2].rows.map((r) => r.entry.name)).toEqual(["Late"]);
  });

  it("keeps an entry dated past the month in the last period", () => {
    const m = month();
    const rolled = entry({ name: "Rolled", expectedAmount: 10, postingDate: "2026-11-02" });
    expect(summarizeMonth(m, [rolled]).periods[2].rows).toHaveLength(1);
  });

  it("sorts periods given out of order", () => {
    const m = month();
    m.periods = [...m.periods].reverse();
    expect(summarizeMonth(m, []).periods.map((p) => p.end)).toEqual(["2026-10-02", "2026-10-09", "2026-10-31"]);
  });

  it("is exact to the cent over many small amounts", () => {
    const m = month({ openingBalance: 0.3 });
    for (const p of m.periods) p.spendOverride = 0;
    const entries = [
      entry({ kind: "deposit", expectedAmount: 0.1, postingDate: "2026-10-01" }),
      entry({ kind: "deposit", expectedAmount: 0.2, postingDate: "2026-10-01" }),
      ...Array.from({ length: 1000 }, () => entry({ kind: "deposit", expectedAmount: 0.01, postingDate: "2026-10-20" })),
      ...Array.from({ length: 333 }, () => entry({ expectedAmount: 0.03, postingDate: "2026-10-21" })),
    ];
    const s = summarizeMonth(m, entries);
    expect(s.periods[0].projected).toBe(0.6);
    expect(s.projectedClose).toBe(0.61); // 0.6 + 10.00 − 9.99
    expect(s.deposits).toBe(10.3);
    expect(s.bills).toBe(9.99);
  });

  it("totals outstanding bills, scheduled or planned, but not deposits or skipped ones", () => {
    const { m, entries } = october();
    expect(summarizeMonth(m, entries).outstandingBills).toEqual({ count: 2, total: 943.07 });
  });

  it("handles an empty month", () => {
    const s = summarizeMonth(month(), []);
    expect(s.projectedClose).toBe(8450); // 10,000 − 31 days × 50
    expect(s.deposits).toBe(0);
    expect(s.bills).toBe(0);
    expect(s.projectedEntries).toBe(0);
    expect(s.impliedDailySpend).toBeNull();
  });

  it("reports each period's balance after Weekly Spend and what the rate alone gives", () => {
    const m = month();
    sortPeriods(m.periods)[1].spendOverride = 400;
    const s = summarizeMonth(m, [entry({ expectedAmount: 10, postingDate: "2026-10-05" }), entry({ expectedAmount: 5, postingDate: "2026-10-06", status: "actual" })]);
    // Oct 1–2: 2 days × 50. Oct 3–9: 7 days × 50 by rate, 400 by hand.
    expect(s.periods.map((p) => [p.rateSpend, p.spend, p.afterSpend])).toEqual([
      [100, 100, 9900],
      [350, 400, 9500],
      [1100, 1100, 8385],
    ]);
    expect(s.projectedEntries).toBe(1);
  });

  it("averages implied spend over the recorded days", () => {
    const m = month();
    sortPeriods(m.periods)[0].actualBalance = 9870; // projected 9,900 → 130 spent over 2 days
    expect(summarizeMonth(m, []).impliedDailySpend).toBe(65);
  });

  it("handles negative balances", () => {
    const m = month({ openingBalance: -250.55 });
    for (const p of m.periods) p.spendOverride = 0;
    const s = summarizeMonth(m, [entry({ expectedAmount: 100.45, postingDate: "2026-10-05" })]);
    expect(s.projectedClose).toBe(-351);
  });
});

describe("generateMonthEntries", () => {
  const rent1 = item({ id: "rent1", name: "152 Rent (first)", defaultAmount: 1500, recurrence: { type: "monthly", day: "last" } });
  const rent2 = item({ id: "rent2", name: "152 Rent (second)", defaultAmount: 2661, recurrence: { type: "monthly", day: 1 } });
  const sr = item({ id: "sr", name: "Stewart Pay", kind: "deposit", defaultAmount: 3000, roll: "previous", settlement: "auto", recurrence: { type: "everyNWeeks", n: 2, anchorDate: "2026-10-15" } });
  const ka = item({ id: "ka", name: "Kerri Pay", kind: "deposit", defaultAmount: 2400, roll: "previous", settlement: "auto", recurrence: { type: "semiMonthly", days: [15, "last"] } });
  const hydro = item({ id: "hydro", name: "BC Hydro", amountMode: "variable", defaultAmount: 150, recurrence: { type: "everyNMonths", n: 2, day: 23, anchorMonth: "2026-10" } });
  const ctb = item({ id: "ctb", name: "Child Tax Benefit", kind: "deposit", defaultAmount: 500, roll: "previous", settlement: "external", recurrence: { type: "monthly", day: 20 } });
  const inactive = item({ id: "old", name: "Cancelled card", active: false });
  const otherAccount = item({ id: "other", name: "Other account", accountId: "acct_2" });
  const items = [rent1, rent2, sr, ka, hydro, ctb, inactive, otherAccount];

  function generate(key: string, existing: CashFlowEntry[] = []) {
    const m = month({ id: `m_${key}`, month: key });
    return generateMonthEntries({ items, month: m, holidays: account.bankHolidays, existing, newId: () => newId("e") });
  }

  it("generates October 2026 by posting date", () => {
    const oct = generate("2026-10");
    expect(oct.map((e) => [e.itemId, e.dueDate, e.postingDate])).toEqual([
      // Sep 30 is the Truth and Reconciliation holiday, so rent part 1 posts Oct 1.
      ["rent1", "2026-09-30", "2026-10-01"],
      ["rent2", "2026-10-01", "2026-10-01"],
      ["sr", "2026-10-01", "2026-10-01"],
      ["sr", "2026-10-15", "2026-10-15"],
      ["ka", "2026-10-15", "2026-10-15"],
      ["ctb", "2026-10-20", "2026-10-20"],
      ["hydro", "2026-10-23", "2026-10-23"],
      ["sr", "2026-10-29", "2026-10-29"],
      // The 31st is a Saturday; pay rolls back to Friday.
      ["ka", "2026-10-31", "2026-10-30"],
    ]);
    // October 31's rent part 1 posts Monday November 2, so it isn't October's.
    expect(oct.some((e) => e.dueDate === "2026-10-31" && e.itemId === "rent1")).toBe(false);
  });

  it("puts October 31's rent in November, next to November 1's, and both month-end rents", () => {
    const oct = generate("2026-10");
    const nov = generate("2026-11", oct);
    expect(nov.map((e) => [e.itemId, e.dueDate, e.postingDate])).toEqual([
      ["rent1", "2026-10-31", "2026-11-02"],
      ["rent2", "2026-11-01", "2026-11-02"],
      ["sr", "2026-11-12", "2026-11-12"],
      ["ka", "2026-11-15", "2026-11-13"], // Sunday the 15th → Friday
      ["ctb", "2026-11-20", "2026-11-20"],
      ["sr", "2026-11-26", "2026-11-26"],
      ["rent1", "2026-11-30", "2026-11-30"],
      ["ka", "2026-11-30", "2026-11-30"],
    ]);
  });

  it("rolls past New Year's Day into January's first business day", () => {
    const jan = generate("2027-01");
    expect(jan.find((e) => e.itemId === "rent2")?.postingDate).toBe("2027-01-04");
  });

  it("is idempotent: regenerating a month adds nothing", () => {
    const oct = generate("2026-10");
    expect(generate("2026-10", oct)).toEqual([]);
  });

  it("never generates a rolled payment twice, even if it was moved by hand", () => {
    const oct = generate("2026-10");
    const nov = generate("2026-11", oct);
    const moved = nov.find((e) => e.dueDate === "2026-10-31" && e.itemId === "rent1")!;
    moved.monthId = "m_2026-10"; // the user moved it back into October
    const again = generate("2026-11", [...oct, moved]);
    expect(again.filter((e) => e.itemId === "rent1" && e.dueDate === "2026-10-31")).toHaveLength(0);
  });

  it("doesn't add a second copy beside an entry keyed on another date", () => {
    // As the spreadsheet import leaves it: the Child Tax Benefit recorded on
    // the 19th, keyed on that date rather than the nominal 20th.
    const imported = entry({ monthId: "m_2026-11", itemId: "ctb", occurrenceKey: "ctb:2026-11-19", kind: "deposit", postingDate: "2026-11-19" });
    const nov = generate("2026-11", [imported]);
    expect(nov.some((e) => e.itemId === "ctb")).toBe(false);
    expect(nov.filter((e) => e.itemId === "sr")).toHaveLength(2); // other items are unaffected
  });

  it("an out-of-step entry stands in for the nearest occurrence only", () => {
    // One Kerri Pay row recorded on the 27th: the month-end pay is covered, the 15th's is still added.
    const imported = entry({ monthId: "m_2026-11", itemId: "ka", occurrenceKey: "ka:2026-11-27", kind: "deposit", postingDate: "2026-11-27" });
    const nov = generate("2026-11", [imported]);
    expect(nov.filter((e) => e.itemId === "ka").map((e) => e.dueDate)).toEqual(["2026-11-15"]);
  });

  it("skips inactive items and other accounts' items", () => {
    const oct = generate("2026-10");
    expect(oct.some((e) => e.itemId === "old" || e.itemId === "other")).toBe(false);
  });

  it("copies settlement onto the entry", () => {
    const oct = generate("2026-10");
    const ctbEntry = oct.find((e) => e.itemId === "ctb")!;
    expect(ctbEntry.settlement).toBe("external");
    expect(ctbEntry.status).toBe("projected");
    expect(ctbEntry.occurrenceKey).toBe("ctb:2026-10-20");
  });

  it("only generates BC Hydro every second month", () => {
    expect(generate("2026-11").some((e) => e.itemId === "hydro")).toBe(false);
    expect(generate("2026-12").some((e) => e.itemId === "hydro")).toBe(true);
  });
});

describe("expectedAmountFor", () => {
  const hydro = item({ id: "hydro", amountMode: "variable", defaultAmount: 150 });

  it("uses the default for a variable item with no history", () => {
    expect(expectedAmountFor(hydro, [])).toBe(150);
  });

  it("averages a variable item's last three Actual amounts, however far back they go", () => {
    const history = [
      entry({ itemId: "hydro", status: "actual", expectedAmount: 150, actualAmount: 999, postingDate: "2026-02-23" }),
      entry({ itemId: "hydro", status: "actual", expectedAmount: 150, actualAmount: 100, postingDate: "2026-04-23" }),
      entry({ itemId: "hydro", status: "actual", expectedAmount: 150, actualAmount: 124.32, postingDate: "2026-08-23" }),
      // Marked Actual without typing a figure: the projection is what posted.
      entry({ itemId: "hydro", status: "actual", expectedAmount: 160, postingDate: "2026-10-23" }),
      // Months between with nothing Actual don't count, nor do other statuses or items.
      entry({ itemId: "hydro", status: "projected", expectedAmount: 999, postingDate: "2026-12-23" }),
      entry({ itemId: "hydro", status: "skipped", expectedAmount: 0, postingDate: "2026-11-23" }),
      entry({ itemId: "hydro", status: "excluded", expectedAmount: 5, postingDate: "2026-09-23" }),
      entry({ itemId: "other", status: "actual", expectedAmount: 5, postingDate: "2026-10-01" }),
    ];
    // (100 + 124.32 + 160) / 3 = 128.106…, to the cent
    expect(expectedAmountFor(hydro, history)).toBe(128.11);
  });

  it("counts a paid date over the planned one when picking the latest", () => {
    const history = [
      entry({ itemId: "hydro", status: "actual", expectedAmount: 10, postingDate: "2026-10-01" }),
      entry({ itemId: "hydro", status: "actual", expectedAmount: 20, postingDate: "2026-09-01" }),
      entry({ itemId: "hydro", status: "actual", expectedAmount: 30, postingDate: "2026-08-01" }),
      entry({ itemId: "hydro", status: "actual", expectedAmount: 90, postingDate: "2026-07-01", postedDate: "2026-11-01" }),
    ];
    expect(expectedAmountFor(hydro, history)).toBe(40); // 90, 10, 20
  });

  it("averages fewer than three when that's all there is", () => {
    const history = [
      entry({ itemId: "hydro", status: "actual", expectedAmount: 100, postingDate: "2026-09-23" }),
      entry({ itemId: "hydro", status: "actual", expectedAmount: 0.1, actualAmount: 101.25, postingDate: "2026-10-23" }),
    ];
    expect(expectedAmountFor(hydro, history)).toBe(100.63); // 100.625 rounds up
  });

  it("always uses the default for a fixed item", () => {
    const rent = item({ id: "rent", amountMode: "fixed", defaultAmount: 1500 });
    expect(expectedAmountFor(rent, [entry({ itemId: "rent", status: "actual", actualAmount: 1400 })])).toBe(1500);
  });
});

describe("occurrenceForAddedEntry", () => {
  // Due on the last day; January 31, 2027 is a Sunday, so it rolls to
  // Monday February 1 and starting January leaves it out.
  const visa = item({ id: "visa", name: "Wealthsimple (Visa)", recurrence: { type: "monthly", day: "last" } });

  it("keys a hand-added month-end bill to this month's occurrence, so next month doesn't add it again", () => {
    const added = occurrenceForAddedEntry({ item: visa, monthKey: "2027-01", date: "2027-01-29", entries: [] });
    expect(added).toEqual({ occurrenceKey: "visa:2027-01-31", dueDate: "2027-01-31" });
    const jan = entry({ monthId: "m_jan", itemId: "visa", ...added!, postingDate: "2027-01-29" });
    const feb = generateMonthEntries({ items: [visa], month: month({ id: "m_feb", month: "2027-02" }), holidays: account.bankHolidays, existing: [jan], newId });
    expect(feb).toEqual([]);
  });

  it("gives an extra payment no key when this month's occurrence already has an entry", () => {
    const rogers = item({ id: "rogers", recurrence: { type: "monthly", day: 8 } });
    const generated = entry({ itemId: "rogers", occurrenceKey: "rogers:2027-01-08", postingDate: "2027-01-08" });
    expect(occurrenceForAddedEntry({ item: rogers, monthKey: "2027-01", date: "2027-01-20", entries: [generated] })).toBeNull();
  });

  it("picks the free occurrence nearest the chosen date", () => {
    const pay = item({ id: "pay", kind: "deposit", recurrence: { type: "semiMonthly", days: [15, "last"] } });
    expect(occurrenceForAddedEntry({ item: pay, monthKey: "2027-01", date: "2027-01-14", entries: [] })?.dueDate).toBe("2027-01-15");
    expect(occurrenceForAddedEntry({ item: pay, monthKey: "2027-01", date: "2027-01-28", entries: [] })?.dueDate).toBe("2027-01-31");
  });
});

describe("startMonth", () => {
  const items = [item({ id: "rent2", defaultAmount: 2661, recurrence: { type: "monthly", day: 1 } })];

  it("needs an opening balance for an account's first month", () => {
    expect(startMonth({ account, monthKey: "2026-10", months: [], entries: [], items, newId })).toEqual({ error: "opening_required" });
  });

  it("creates the month with default checkpoints, the account's rate, and entries", () => {
    const result = startMonth({ account, monthKey: "2026-10", months: [], entries: [], items, openingBalance: 5000, newId });
    if ("error" in result) throw new Error(result.error);
    expect(result.month.openingBalance).toBe(5000);
    expect(result.month.openingSource).toBe("manual");
    expect(result.month.dailySpendRate).toBe(50);
    expect(sortPeriods(result.month.periods).map((p) => p.endDate)).toEqual(["2026-10-02", "2026-10-09", "2026-10-31"]);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].monthId).toBe(result.month.id);
  });

  it("carries the previous month's closing balance", () => {
    const sep = month({ id: "m_sep", month: "2026-09", openingBalance: 2000, periods: defaultPeriods("2026-09", () => newId("p")) });
    const sepEntries = [entry({ monthId: "m_sep", kind: "deposit", expectedAmount: 1000, postingDate: "2026-09-10" })];
    // 2,000 − 30 days × 50 + 1,000 = 1,500
    const result = startMonth({ account, monthKey: "2026-10", months: [sep], entries: sepEntries, items, newId });
    if ("error" in result) throw new Error(result.error);
    expect(result.month.openingBalance).toBe(1500);
    expect(result.month.openingSource).toBe("carried");
  });

  it("refuses a month that already exists", () => {
    const oct = month();
    expect(startMonth({ account, monthKey: "2026-10", months: [oct], entries: [], items, openingBalance: 1, newId })).toEqual({ error: "exists" });
  });
});

describe("propagateCarriedOpenings", () => {
  it("updates consecutive carried months and stops at a manual one", () => {
    const zero = (key: string, overrides: Partial<CashFlowMonth>) => {
      const m = month({ month: key, periods: defaultPeriods(key, () => newId("p")), ...overrides });
      for (const p of m.periods) p.spendOverride = 0;
      return m;
    };
    const oct = zero("2026-10", { id: "oct", openingBalance: 1000 });
    const nov = zero("2026-11", { id: "nov", openingBalance: 0, openingSource: "carried" });
    const dec = zero("2026-12", { id: "dec", openingBalance: 0, openingSource: "carried" });
    const jan = zero("2027-01", { id: "jan", openingBalance: 42, openingSource: "manual" });
    const months = [oct, nov, dec, jan];
    const entries = [
      entry({ monthId: "oct", kind: "deposit", expectedAmount: 250.25, postingDate: "2026-10-05" }),
      entry({ monthId: "nov", expectedAmount: 50.5, postingDate: "2026-11-05" }),
    ];
    expect(propagateCarriedOpenings(months, entries, "acct", "2026-10")).toBe(2);
    expect(nov.openingBalance).toBe(1250.25);
    expect(dec.openingBalance).toBe(1199.75);
    expect(jan.openingBalance).toBe(42);
    // Nothing left to change.
    expect(propagateCarriedOpenings(months, entries, "acct", "2026-10")).toBe(0);
  });

  it("follows a recorded final checkpoint rather than the projection", () => {
    const oct = month({ id: "oct" });
    sortPeriods(oct.periods)[2].actualBalance = 777.77;
    const nov = month({ id: "nov", month: "2026-11", openingBalance: 0, openingSource: "carried", periods: defaultPeriods("2026-11", () => newId("p")) });
    propagateCarriedOpenings([oct, nov], [], "acct", "2026-10");
    expect(nov.openingBalance).toBe(777.77);
  });
});

describe("flowGroupName", () => {
  it("drops a bracketed note so the parts of one bill share a name", () => {
    expect(flowGroupName("152 Rent (first)")).toBe("152 Rent");
    expect(flowGroupName("152 Rent (second)")).toBe("152 Rent");
    expect(flowGroupName("  BC  Hydro ")).toBe("BC Hydro");
  });

  it("keeps an owner's initials, which tell two people's items apart", () => {
    expect(flowGroupName("Stewart Pay (SR)")).toBe("Stewart Pay (SR)");
    expect(flowGroupName("PCF MC (KA)")).toBe("PCF MC (KA)");
  });

  it("leaves a name that is only a bracket alone", () => {
    expect(flowGroupName("(misc)")).toBe("(misc)");
  });
});

describe("monthFlow", () => {
  function october(lastActual?: number) {
    const m = month({
      periods: [
        { id: "p1", endDate: "2026-10-02", label: "End of week", actualBalance: 10380 },
        { id: "p2", endDate: "2026-10-09", label: "End of week" },
        { id: "p3", endDate: "2026-10-31", label: "End of month", ...(lastActual !== undefined ? { actualBalance: lastActual } : {}) },
      ],
    });
    const entries = [
      entry({ name: "152 Rent (first)", expectedAmount: 1000, status: "actual" }),
      entry({ name: "152 Rent (second)", expectedAmount: 1000 }),
      entry({ name: "Stewart Pay (SR)", kind: "deposit", expectedAmount: 2500, status: "actual" }),
      entry({ name: "Stewart Pay (SR)", kind: "deposit", expectedAmount: 2500, postingDate: "2026-10-15" }),
      entry({ name: "Kerri Pay (KA)", kind: "deposit", expectedAmount: 1800, postingDate: "2026-10-15" }),
      entry({ name: "Hydro", expectedAmount: 150, postingDate: "2026-10-20", status: "skipped" }),
      entry({ name: "Visa", expectedAmount: 300, postingDate: "2026-10-20", status: "excluded" }),
      entry({ name: "Fortis", expectedAmount: 80, actualAmount: 80.25, postingDate: "2026-10-22" }),
    ];
    return monthFlow(summarizeMonth(m, entries));
  }

  it("merges entries into columns, deposits first, each largest first", () => {
    const flow = october();
    expect(flow.columns.map((c) => [c.label, c.kind, c.total, c.confirmed, c.projected, c.count])).toEqual([
      ["Stewart Pay (SR)", "deposit", 5000, 2500, 2500, 2],
      ["Kerri Pay (KA)", "deposit", 1800, 0, 1800, 1],
      ["152 Rent", "bill", 2000, 1000, 1000, 2],
      // P1's checkpoint (10,380 against 10,400 projected) implies 120 of
      // spending; P2 and P3 keep the estimate: 350 + 1,100.
      ["Weekly Spend", "bill", 1570, 120, 1450, 3],
      ["Fortis", "bill", 80.25, 0, 80.25, 1],
    ]);
    expect(flow.columns.find((c) => c.label === "Weekly Spend")?.isSpend).toBe(true);
  });

  it("leaves out Skipped and Excluded entries, as the balance does", () => {
    const labels = october().columns.map((c) => c.label);
    expect(labels).not.toContain("Hydro");
    expect(labels).not.toContain("Visa");
  });

  it("adds up to the closing balance, projected or recorded", () => {
    for (const lastActual of [undefined, 12000.37]) {
      const flow = october(lastActual);
      expect([flow.opening, flow.deposits, flow.withdrawals]).toEqual([10000, 6800, lastActual === undefined ? 3650.25 : 4799.63]);
      expect(flow.closingIsActual).toBe(lastActual !== undefined);
      expect(Math.round((flow.opening + flow.deposits - flow.withdrawals) * 100)).toBe(Math.round(flow.closing * 100));
    }
  });

  it("takes a recorded checkpoint's Weekly Spend from the balance, whatever the daily rate", () => {
    // Start at 100, deposit 10, withdraw 20: 90 on paper. A recorded 75
    // means 15 went on spending not listed as a withdrawal.
    for (const dailySpendRate of [0, 50]) {
      const m = month({ openingBalance: 100, dailySpendRate, periods: [{ id: "p", endDate: "2026-10-31", label: "End of month", actualBalance: 75 }] });
      const entries = [
        entry({ name: "Pay", kind: "deposit", expectedAmount: 10, postingDate: "2026-10-05", status: "actual" }),
        entry({ name: "Bill", expectedAmount: 20, postingDate: "2026-10-06", status: "actual" }),
      ];
      const spend = monthFlow(summarizeMonth(m, entries)).columns.find((c) => c.isSpend);
      expect([spend?.total, spend?.confirmed, spend?.projected]).toEqual([15, 15, 0]);
    }
  });

  it("keeps a deposit and a withdrawal of the same name apart, and merges names regardless of case", () => {
    const m = month({ dailySpendRate: 0 });
    const entries = [
      entry({ name: "Transfer", kind: "deposit", expectedAmount: 100 }),
      entry({ name: "Transfer", expectedAmount: 40 }),
      entry({ name: "BC Hydro", expectedAmount: 50, postingDate: "2026-10-01" }),
      entry({ name: "BC HYDRO (Nov)", expectedAmount: 25, postingDate: "2026-10-20" }),
    ];
    const flow = monthFlow(summarizeMonth(m, entries));
    const cols = flow.columns.filter((c) => !c.isSpend).map((c) => [c.label, c.kind, c.total, c.count]);
    // The label is the earliest entry's name.
    expect(cols).toEqual([
      ["Transfer", "deposit", 100, 1],
      ["BC Hydro", "bill", 75, 2],
      ["Transfer", "bill", 40, 1],
    ]);
  });

  it("breaks ties in amount by name", () => {
    const m = month({ dailySpendRate: 0 });
    const entries = [entry({ name: "Zed", expectedAmount: 10 }), entry({ name: "Alpha", expectedAmount: 10 })];
    expect(monthFlow(summarizeMonth(m, entries)).columns.filter((c) => !c.isSpend).map((c) => c.label)).toEqual(["Alpha", "Zed"]);
  });

  it("counts an entry dated after the last checkpoint", () => {
    const m = month({ dailySpendRate: 0, periods: [{ id: "p", endDate: "2026-10-15", label: "End of month" }] });
    const flow = monthFlow(summarizeMonth(m, [entry({ name: "Late", expectedAmount: 30, postingDate: "2026-10-28" })]));
    expect(flow.withdrawals).toBe(30);
    expect(flow.closing).toBe(9970);
  });

  it("lets Weekly Spend go negative when a recorded balance beats the plan, and still adds up", () => {
    // 100 + 10 − 20 = 90 on paper; a recorded 95 means 5 more came in than was listed.
    const m = month({ openingBalance: 100, dailySpendRate: 1, periods: [{ id: "p", endDate: "2026-10-31", label: "End of month", actualBalance: 95 }] });
    const entries = [
      entry({ name: "Pay", kind: "deposit", expectedAmount: 10, status: "actual" }),
      entry({ name: "Bill", expectedAmount: 20, status: "actual" }),
    ];
    const flow = monthFlow(summarizeMonth(m, entries));
    expect(flow.columns.find((c) => c.isSpend)?.total).toBe(-5);
    expect([flow.withdrawals, flow.closing]).toEqual([15, 95]);
  });

  it("charts only Weekly Spend for a month with no entries", () => {
    const flow = monthFlow(summarizeMonth(month(), []));
    expect(flow.columns.map((c) => [c.label, c.total, c.projected])).toEqual([["Weekly Spend", 1550, 1550]]);
    expect([flow.deposits, flow.withdrawals, flow.closing]).toEqual([0, 1550, 8450]);
  });

  it("sums in cents", () => {
    const m = month({ dailySpendRate: 0 });
    const entries = [entry({ name: "A (1)", expectedAmount: 0.1 }), entry({ name: "A (2)", expectedAmount: 0.2 })];
    const flow = monthFlow(summarizeMonth(m, entries));
    expect(flow.columns.find((c) => c.label === "A")?.total).toBe(0.3);
    expect(flow.withdrawals).toBe(0.3);
  });
});
