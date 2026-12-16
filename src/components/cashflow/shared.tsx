"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { BankAccount, CashFlowEntry, CashFlowItem, CashFlowMonth, DayOfMonth, EntryStatus, Recurrence, Settlement } from "@/lib/types";
import { parseAmount } from "@/lib/csv";
import { fmtCurrency } from "@/lib/format";
import { bcTodayIso, fmtBcDateTime } from "@/lib/bcTime";
import { isValidIsoDate } from "@/lib/request";
import { PrimaryButton, SecondaryButton } from "../ui";
import { useToast } from "../ToastContext";

// Today in BC, whatever time zone the device is set to (see bcTime.ts).
export function todayIso(): string {
  return bcTodayIso();
}

export function currentMonthKey(): string {
  return todayIso().slice(0, 7);
}

// What identifies a recurring item beyond its name: "(bank text to match)
// [owner]", each part left out when the item doesn't have it.
export function itemVendorOwner(item: Pick<CashFlowItem, "matchText" | "owner">): string {
  const vendor = item.matchText?.trim();
  const owner = item.owner?.trim();
  return [vendor ? `(${vendor})` : "", owner ? `[${owner}]` : ""].filter(Boolean).join(" ");
}

// "Name (bank text to match) [owner]" — how a recurring item is shown.
export function itemDisplayName(item: Pick<CashFlowItem, "name" | "matchText" | "owner">): string {
  return [item.name, itemVendorOwner(item)].filter(Boolean).join(" ");
}

export function longMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

// "Oct 9" — the year is implied by the month on screen.
export function shortDate(iso: string | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function weekdayDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function dayLabel(day: DayOfMonth): string {
  return day === "last" ? "the last day" : `the ${ordinal(day)}`;
}

export function describeRecurrence(r: Recurrence): string {
  switch (r.type) {
    case "monthly":
      return `Monthly on ${dayLabel(r.day)}`;
    case "everyNMonths":
      return `Every ${r.n} months on ${dayLabel(r.day)} (from ${longMonthLabel(r.anchorMonth)})`;
    case "semiMonthly":
      return `Twice a month: ${dayLabel(r.days[0])} and ${dayLabel(r.days[1])}`;
    case "everyNWeeks":
      return `Every ${r.n === 1 ? "week" : `${r.n} weeks`} from ${weekdayDate(r.anchorDate)}`;
    case "once":
      return `Once, on ${weekdayDate(r.date)}`;
  }
}

export const SETTLEMENT_LABELS: Record<Settlement, string> = {
  manual: "You pay it",
  auto: "Automatic",
  external: "Someone else",
};

export const STATUS_LABELS: Record<EntryStatus, string> = {
  projected: "Projected",
  actual: "Actual",
  skipped: "Skipped",
  excluded: "Excluded",
};

// Just the status itself — whether a Projected entry is past its date isn't shown.
export function statusColor(entry: Pick<CashFlowEntry, "status">): string {
  return entry.status === "actual" ? "var(--positive)" : "var(--muted)";
}

// Signed for display: deposits read "+$3,000.00".
export function signedAmount(amount: number, kind: "bill" | "deposit"): string {
  return (kind === "deposit" ? "+" : "−") + fmtCurrency(amount).replace("-", "");
}

// Money leaving the account, shown negative: "−$1,500.00". A negative
// outflow (spend that came out as a net gain) reads "+$20.00".
export function outflowAmount(amount: number): string {
  return (amount < 0 ? "+" : "−") + fmtCurrency(Math.abs(amount));
}

export function parseMoneyInput(text: string): number | null {
  const n = parseAmount(text);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function moneyText(n: number | undefined): string {
  return n === undefined ? "" : n.toFixed(2);
}

export function monthsForAccount(months: CashFlowMonth[], accountId: string | null): CashFlowMonth[] {
  return months.filter((m) => m.accountId === accountId).sort((a, b) => (a.month < b.month ? -1 : 1));
}

export const cellInput: CSSProperties = {
  border: "1px solid transparent",
  borderRadius: 6,
  padding: "4px 6px",
  fontSize: 12.5,
  background: "transparent",
  color: "var(--text)",
  width: "100%",
};

export const thStyle: CSSProperties = {
  textAlign: "left",
  padding: "8px 8px",
  borderBottom: "1px solid var(--border)",
  color: "var(--muted)",
  fontWeight: 600,
  fontSize: 11.5,
  whiteSpace: "nowrap",
};

export const tdStyle: CSSProperties = { padding: "5px 8px", borderBottom: "1px solid var(--border)", verticalAlign: "middle" };

// A money cell edited in place: commits on blur or Enter, reverts on Escape
// or a failed save. `allowEmpty` lets clearing the field mean "unset".
export function MoneyCell({
  value,
  onCommit,
  allowEmpty = false,
  allowNegative = false,
  placeholder,
  ariaLabel,
  title,
  format,
  style,
}: {
  value: number | undefined;
  onCommit: (value: number | null) => Promise<void>;
  allowEmpty?: boolean;
  allowNegative?: boolean;
  placeholder?: string;
  ariaLabel: string;
  title?: string;
  // How the stored value reads while it isn't being edited ("$1,234.50"
  // rather than "1234.50"); the typed text is parsed either way.
  format?: (value: number) => string;
  style?: CSSProperties;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (format && value !== undefined ? format(value) : moneyText(value));
  // The typed text stays on screen until the save (and the reload after it)
  // finishes, then gives way to the stored value — which is the old one if
  // the save failed.
  async function commit() {
    if (draft === null) return;
    const text = draft.trim();
    if (text === "") {
      if (allowEmpty && value !== undefined) await onCommit(null).catch(() => {});
      setDraft(null);
      return;
    }
    const parsed = parseMoneyInput(text);
    if (parsed !== null && (allowNegative || parsed >= 0) && (value === undefined || Math.round(parsed * 100) !== Math.round(value * 100))) {
      await onCommit(parsed).catch(() => {});
    }
    setDraft(null);
  }
  return (
    <input
      aria-label={ariaLabel}
      className="inline-editable"
      inputMode="decimal"
      value={shown}
      title={title}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
      style={{ ...cellInput, fontFamily: "var(--mono)", textAlign: "right", ...style }}
    />
  );
}

export function TextCell({
  value,
  onCommit,
  placeholder,
  ariaLabel,
  title,
  style,
}: {
  value: string | undefined;
  onCommit: (value: string) => Promise<void>;
  placeholder?: string;
  ariaLabel: string;
  title?: string;
  style?: CSSProperties;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  async function commit() {
    if (draft === null) return;
    const text = draft.trim();
    if (text !== (value ?? "")) await onCommit(text).catch(() => {});
    setDraft(null);
  }
  return (
    <input
      aria-label={ariaLabel}
      className="inline-editable"
      value={draft ?? value ?? ""}
      title={title}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
      style={{ ...cellInput, ...style }}
    />
  );
}

// An amount as a banking app's payment field wants it: digits and a decimal
// point only — "9999.99", never "$9,999.99".
export function plainAmountText(amount: number): string {
  return (Math.round(Math.abs(amount) * 100) / 100).toFixed(2);
}

// A small copy-to-clipboard icon: copies `text`, then shows a check for a
// moment. Kept out of the Tab order, so tabbing through a row's fields
// doesn't stop on it.
export function CopyButton({ text, ariaLabel }: { text: string; ariaLabel: string }) {
  const pushToast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      pushToast("Couldn't copy to the clipboard");
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={ariaLabel}
      title={copied ? "Copied" : `Copy ${text}`}
      onClick={copy}
      style={{ border: "none", background: "none", padding: 2, lineHeight: 0, cursor: "pointer", color: copied ? "var(--positive)" : "var(--muted)", flexShrink: 0 }}
    >
      {copied ? (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 8.5l3.2 3L13 4.5" />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
          <rect x="5.5" y="5.5" width="8" height="8.5" rx="1.5" />
          <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H4A1.5 1.5 0 0 0 2.5 3.5V10A1.5 1.5 0 0 0 4 11.5h1.5" />
        </svg>
      )}
    </button>
  );
}

// An in-app yes/no dialog (not the browser's confirm()). Escape or a click
// outside cancels.
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);
  return (
    <div
      onClick={onCancel}
      style={{ position: "fixed", inset: 0, background: "oklch(0 0 0 / 0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: 24 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        style={{ background: "var(--panel)", borderRadius: 14, width: "100%", maxWidth: 440, padding: "20px 22px" }}
      >
        <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>{title}</div>
        <div style={{ fontSize: 13.5, color: "var(--text)", marginBottom: 18 }}>{children}</div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <SecondaryButton onClick={onCancel}>Cancel</SecondaryButton>
          <PrimaryButton onClick={onConfirm}>{confirmLabel}</PrimaryButton>
        </div>
      </div>
    </div>
  );
}

// Stored as a UTC instant; always shown on BC's clock.
export function fmtRecordedAt(iso: string): string {
  return fmtBcDateTime(iso);
}

// The Confirmation # cell. Empty, it's a field: whatever is pasted is saved
// at once (typing saves on Enter or leaving the field). Once it holds a value
// it's read-only text, with an ⓘ showing when the number was entered (only
// when that time is known) and a ✎
// to change it — and replacing or removing a value asks first.
export function ConfirmationCell({
  name,
  value,
  recordedAt,
  showInfo,
  onCommit,
}: {
  name: string;
  value: string | undefined;
  recordedAt: string | undefined;
  // Only real confirmation numbers have an entry time; AD and X don't.
  showInfo: boolean;
  onCommit: (text: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const isCode = value === "AD" || value === "X";
  const same = (text: string) => text === value || (isCode && text.toUpperCase() === value);

  function finishEdit(text: string | null) {
    if (text === null || same(text)) setEditing(false);
    else setPending(text); // ask before replacing (or removing, when empty)
  }

  if (!value || editing) {
    return (
      <>
        <CodeInput
          ariaLabel={`Confirmation number of ${name}`}
          initial={editing ? value ?? "" : ""}
          autoFocus={editing}
          onDone={(text) => {
            if (editing) finishEdit(text);
            // Handed back so a failed save lets the field try again.
            else if (text) return onCommit(text);
          }}
        />
        {pending !== null && (
          <ConfirmDialog
            title={pending ? "Replace the confirmation number?" : "Remove the confirmation number?"}
            confirmLabel={pending ? "Replace" : "Remove"}
            onCancel={() => {
              setPending(null);
              setEditing(false);
            }}
            onConfirm={() => {
              const text = pending;
              setPending(null);
              setEditing(false);
              onCommit(text).catch(() => {});
            }}
          >
            {name}: <b style={{ fontFamily: "var(--mono)" }}>{value}</b>
            {recordedAt && showInfo ? <> (entered {fmtRecordedAt(recordedAt)})</> : null}
            {pending ? (
              <>
                {" "}will be replaced with <b style={{ fontFamily: "var(--mono)" }}>{pending}</b>
                {pending.toUpperCase() === "AD" || pending.toUpperCase() === "X" ? null : ", stamped with the current date and time"}.
              </>
            ) : (
              " will be removed."
            )}
          </ConfirmDialog>
        )}
      </>
    );
  }

  // The ⓘ only appears when there's an entry time to show.
  const info = showInfo && recordedAt ? `Entered ${fmtRecordedAt(recordedAt)}` : null;
  return (
    // Value on the left, icons pushed to the right edge so they line up down
    // the column: ✎ always last, ⓘ (when there is one) just before it.
    <span style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 6px", whiteSpace: "nowrap", width: "100%" }}>
      <span data-testid={`confirmation-of-${name}`} style={{ fontFamily: "var(--mono)", fontSize: 12, marginRight: "auto" }}>
        {value}
      </span>
      {info && (
        <span role="img" aria-label={info} title={info} style={{ color: "var(--muted)", fontSize: 13, cursor: "help", lineHeight: 1 }}>
          ⓘ
        </span>
      )}
      <button
        type="button"
        aria-label={`Edit confirmation number of ${name}`}
        title="Edit"
        onClick={() => setEditing(true)}
        style={{ border: "none", background: "none", color: "var(--muted)", padding: 0, fontSize: 13, lineHeight: 1, cursor: "pointer" }}
      >
        ✎
      </button>
    </span>
  );
}

function CodeInput({
  ariaLabel,
  initial,
  autoFocus,
  onDone,
}: {
  ariaLabel: string;
  initial: string;
  autoFocus: boolean;
  // A rejected promise means the save failed: the field stays as typed and
  // the next Enter, Tab or paste tries again.
  onDone: (text: string | null) => void | Promise<void>;
}) {
  const [draft, setDraft] = useState(initial);
  // What the field was last answered with (Enter, paste, Escape, leaving it),
  // so the blur that follows a paste or Enter doesn't send the same text a
  // second time. Typing clears it, and so does a failed save — a bare "done"
  // flag used to stay set after a failure, so the pasted number sat in the
  // field unsaved and Tab, Enter and re-pasting all silently did nothing.
  const answered = useRef<{ text: string | null } | null>(null);
  const finish = (text: string | null) => {
    if (answered.current && answered.current.text === text) return;
    const answer = { text };
    answered.current = answer;
    Promise.resolve(onDone(text)).catch(() => {
      if (answered.current === answer) answered.current = null;
    });
  };
  return (
    <input
      aria-label={ariaLabel}
      className="inline-editable"
      autoFocus={autoFocus}
      value={draft}
      placeholder="—"
      title="Paste the confirmation number — or type AD if it's automatic, X if someone else completes it"
      onChange={(e) => {
        answered.current = null;
        setDraft(e.target.value);
      }}
      onPaste={(e) => {
        const text = e.clipboardData.getData("text").trim();
        if (!text) return;
        e.preventDefault();
        setDraft(text);
        finish(text);
      }}
      onBlur={() => finish(draft.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(draft.trim());
        if (e.key === "Escape") {
          setDraft(initial);
          finish(null);
        }
      }}
      style={{ ...cellInput, fontFamily: "var(--mono)", fontSize: 12, background: "var(--panel)", boxShadow: "inset 0 0 0 1px var(--border)" }}
    />
  );
}

// A date edited in place: commits on blur or Enter, not on every change —
// typing a date by keyboard passes through other valid dates on the way
// ("1" en route to "12" is January), and each of those would be saved.
export function DateCell({
  value,
  onCommit,
  ariaLabel,
  min,
  max,
  disabled,
  title,
  style,
}: {
  value: string;
  onCommit: (value: string) => Promise<void>;
  ariaLabel: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  title?: string;
  style?: CSSProperties;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  async function commit() {
    if (draft === null) return;
    if (isValidIsoDate(draft) && draft !== value) await onCommit(draft).catch(() => {});
    setDraft(null);
  }
  return (
    <input
      type="date"
      aria-label={ariaLabel}
      value={draft ?? value}
      min={min}
      max={max}
      disabled={disabled}
      title={title}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
      style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "3px 4px", fontSize: 12, color: "var(--text)", background: "var(--panel)", ...style }}
    />
  );
}

export function Tag({ children, color = "var(--muted)", title }: { children: ReactNode; color?: string; title?: string }) {
  return (
    <span title={title} style={{ border: `1px solid ${color}`, color, fontSize: 10.5, fontWeight: 600, borderRadius: 10, padding: "0 6px", whiteSpace: "nowrap" }}>
      {children}
    </span>
  );
}

export function SmallButton({ children, onClick, disabled, title, tone = "default" }: { children: ReactNode; onClick?: () => void; disabled?: boolean; title?: string; tone?: "default" | "accent" | "danger" }) {
  const color = tone === "accent" ? "var(--accent)" : tone === "danger" ? "var(--attention)" : "var(--text)";
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      style={{ border: "1px solid var(--border)", background: "var(--panel)", color, borderRadius: 6, padding: "4px 9px", fontSize: 12, fontWeight: 600, opacity: disabled ? 0.5 : 1, cursor: disabled ? "not-allowed" : "pointer", whiteSpace: "nowrap" }}
    >
      {children}
    </button>
  );
}

// A destructive action that takes two clicks instead of a browser dialog.
export function ConfirmButton({ label, confirmLabel, onConfirm, title }: { label: string; confirmLabel: string; onConfirm: () => void; title?: string }) {
  const [armed, setArmed] = useState(false);
  return armed ? (
    <span style={{ display: "inline-flex", gap: 6 }}>
      <SmallButton tone="danger" onClick={() => { setArmed(false); onConfirm(); }}>{confirmLabel}</SmallButton>
      <SmallButton onClick={() => setArmed(false)}>Cancel</SmallButton>
    </span>
  ) : (
    <SmallButton title={title} tone="danger" onClick={() => setArmed(true)}>{label}</SmallButton>
  );
}

// A "Choose file" button standing in for the browser's Browse… control,
// with the file's name beside it. `fileName` is the file in use (what the
// screen below is showing), `status` overrides it while reading. The input
// is cleared after each pick so choosing the same file again still fires.
export function FilePicker({
  ariaLabel,
  accept,
  buttonLabel,
  fileName,
  status,
  disabled,
  onFile,
}: {
  ariaLabel: string;
  accept: string;
  buttonLabel: string;
  fileName: string;
  status?: string;
  disabled?: boolean;
  onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <SecondaryButton onClick={() => input.current?.click()} disabled={disabled}>
        {fileName ? "Choose a different file" : buttonLabel}
      </SecondaryButton>
      <span style={{ fontSize: 13.5, color: status || fileName ? "var(--text)" : "var(--muted)", overflowWrap: "anywhere" }}>{status || fileName || "No file chosen"}</span>
      <input
        ref={input}
        aria-label={ariaLabel}
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
        style={{ display: "none" }}
      />
    </div>
  );
}

export function NoAccount({ onGoAccounts }: { onGoAccounts: () => void }) {
  return (
    <div style={{ border: "1px dashed var(--border)", borderRadius: 10, padding: "20px 22px", maxWidth: 520, color: "var(--muted)", fontSize: 13.5 }}>
      <div style={{ marginBottom: 12 }}>Add your bank account first — Cash Flow tracks one account&apos;s balance month by month.</div>
      <SmallButton tone="accent" onClick={onGoAccounts}>Go to Accounts</SmallButton>
    </div>
  );
}

export function AccountPicker({ accounts, value, onChange }: { accounts: BankAccount[]; value: string | null; onChange: (id: string) => void }) {
  if (accounts.length < 2) return null;
  return (
    <select aria-label="Account" value={value ?? ""} onChange={(e) => onChange(e.target.value)} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "7px 10px", fontSize: 13, background: "var(--panel)", color: "var(--text)" }}>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
          {a.last4 ? ` ····${a.last4}` : ""}
        </option>
      ))}
    </select>
  );
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}
