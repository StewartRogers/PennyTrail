<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## PennyTrail-specific notes

- **Stack**: Next.js 16.5.2 (App Router), React 19, TypeScript, Tailwind v4,
  deployed on Vercel (project `pennytrail`, linked in `.vercel/`, live at
  https://pennytrail-rsrogers.vercel.app). It's a single-user personal tool
  by design — don't introduce multi-user accounts or multi-tenancy without
  being asked.
- **Node 24.** `package.json` declares `"engines": { "node": "24.x" }` on
  purpose, matching local Node and Vercel's setting; keep it. Moving to
  another major means changing it and Vercel's project setting together.
- **Pushing to `main` deploys to production.** The GitHub repo is connected
  to the Vercel project, so a push to `main` ships to the live site the user
  depends on; other branches get previews. Only push when asked, and have
  `npm test`, lint, and `next build` green first. `vercel.json` pins
  `"framework": "nextjs"` — the project was created with the "Other" preset,
  which served the build as static files (every route 404); don't remove it.
- **Two storage backends, one document.** `src/lib/store.ts` keeps the whole
  `AppState` as one JSON document: in `data/store.json` locally, and in the
  single `pennytrail_store` row of Neon Postgres when
  `PENNYTRAIL_STORAGE=postgres` (set on Vercel Production + Preview only;
  `src/lib/storePostgres.ts`, schema in `db/schema.sql`). The backend is an
  explicit opt-in, never inferred from `DATABASE_URL`: `vercel env pull`
  writes the *production* database URL into `.env.local`, so never run a
  local server or script with `PENNYTRAIL_STORAGE=postgres`, `db:import`, or
  any write against that URL without the user asking — it's their live data.
  Neon is the source of truth since the one-time import; the local
  `data/store.json` is a stale snapshot, so don't treat it as current or
  push it up (`db:import -- --force`) unprompted. Schema changes go in
  `db/schema.sql` (idempotent) and are applied with `npm run db:migrate`
  over `DATABASE_URL_UNPOOLED` — before the code that needs them deploys.
- **Sign-in is env-configured, single account** (`src/lib/auth.ts`):
  `PENNYTRAIL_USERNAME`, `PENNYTRAIL_PASSWORD_HASH` (scrypt, colon-delimited
  because Next's .env loader expands `$`), `PENNYTRAIL_SESSION_SECRET`. Off
  when none are set locally; on Vercel, missing or partial settings make the
  proxy return 503 for everything — keep it failing closed. The user sets the
  password with `npm run auth:setup`; never ask for it, type it, or log it.
- **Ports are non-default**: `npm run dev` serves on `3607`, `npm run
  start` on `2607` (see `scripts` in `package.json`), not the usual 3000.
  Ad-hoc verification (an agent driving the app to prove a change works)
  should use `npm run test:server` (port `4607`) instead of `dev` — that
  way a verification run never collides with a real dev server the user
  already has open on `3607`. Also point `PENNYTRAIL_DATA_DIR` at a
  scratch directory for these runs so they don't read/write the user's
  real `data/store.json`. Stopping a backgrounded `test:server` can leave
  its node process listening on 4607 — free the port before the next run,
  or the next run's requests hit the stale server.
- **Loopback only, and the proxy checks who's asking.** Every server script
  passes `-H 127.0.0.1` — with sign-in off, Next's default `0.0.0.0` bind
  exposed the whole history to the LAN. Don't drop it. `src/proxy.ts`
  (Next 16's renamed middleware) runs on every request: it 403s non-GET
  requests with a foreign `Origin` (always), requires a session cookie on
  every page and API route except `/login` and `/api/auth/*` (when sign-in
  is on), and 403s non-loopback `Host` values (when it's off). Route tests
  call handlers directly, so the proxy only runs in `tests/api/proxy.test.ts`.
- **`package.json` has `overrides` pins for `postcss`, `sharp`, and
  `zod`** (security fixes; see the README's maintenance notes). Don't remove
  them and never run `npm audit fix --force` here — npm's own
  suggested fix for the bundled-postcss advisory is to downgrade `next` to
  `9.3.3`, which is a regression, not a fix. Verify what any suggested audit
  fix actually changes before applying it.
- **Test suite**: `npm test` runs Vitest (`tests/lib`, `tests/api`,
  `tests/components`). API-route tests import route handlers directly and
  point `PENNYTRAIL_DATA_DIR` at a fresh per-test temp directory — see
  `tests/helpers/testStore.ts` for why a dynamic `import()` after
  `vi.resetModules()` is required (store.ts's data-dir path is only
  evaluated once per module instance). Run `npm test` after any change to
  `src/lib/` or `src/app/api/`.
  If the suite exits **135 with just `Bus error`** and no test output, that is
  a truncated native binary in `node_modules` (Vite's `lightningcss`), not a
  code or network problem — `npm cache verify`, delete the package directory,
  and `npm install`. See the README's maintenance notes.
- **Store contract — a rejected request must persist nothing** (both
  backends: the Postgres one rolls the transaction back).
  `updateState` skips the write when the mutator returns an object with an
  `error` key, so routes signal failure by *returning* `{ error: "..." }`
  from inside the mutator (never by throwing, and never by mutating and then
  reporting failure some other way). Keep new routes on that convention: it
  is what stops a validation failure from leaving half-applied changes on
  disk.
- **Destructive endpoints require an explicit opt-in.** `DELETE
  /api/transactions` wipes the history only for `{ all: true }`; a missing,
  unparseable, or unrecognized body is a 400. Don't reintroduce a
  "no body means delete everything" default anywhere.
- **Amounts are always stored positive** (`Math.abs` at import), so a total
  that spans transaction types must sign them itself — use
  `categorySpendForTransaction` in `src/lib/vendors.ts` rather than summing
  `netAmountForTransaction` across types, or refunds get added to spend
  instead of subtracted. The Dashboard and the Cards screen's "spent" use
  the narrower `dashboardSpendForTransaction` (purchases less merchant
  refunds; fees left out, cashback reported as its own KPI), so they and
  the Categories screen answer different questions. Averages (Dashboard
  and the Averages screen) count full months only, and each card's spend
  is divided by the months since *that card's* first transaction
  (`cardCoverage` in `src/lib/aggregate.ts`), so a newly imported card's
  missing months never count as $0. The trend's last bar is the current
  period, drawn as a lighter "to date" bar.
- **Credit-side lines are never fees, and default to `credit`.** In
  `classifyTransactionType`, the fee/interest rules only fire for charges;
  after the payment and cashback keywords, any other credit-side line is a
  `credit` (a merchant refund often carries nothing but the merchant name),
  so it offsets spend instead of vanishing as a `payment`.
- **Cash Flow is a second side of the app, kept apart from the card side**
  (`docs/cash-flow-plan.md`). Its collections — `bankAccounts`,
  `cashFlowItems`, `cashFlowMonths`, `cashFlowEntries`, `bankTransactions` —
  never feed the card screens, which aggregate `transactions` only; debit
  purchases share just the vendor/category layer. All balance math lives in
  pure modules (`src/lib/cashflow.ts`, `businessDays.ts`, `recurrence.ts`,
  `bankMatching.ts`, `bankSpending.ts`) and runs in integer cents — keep it
  there and keep it tested. Months are materialized: editing a recurring item
  never rewrites past months. An entry counts in the month and period of its
  posted date (else its business-day-adjusted posting date). A month whose
  `openingSource` is `"carried"` follows the previous month's close, so any
  route that changes a month must call `refreshOpeningsFrom` (see
  `src/lib/cashflowState.ts`). The final checkpoint sits on the month's last
  day, and recording it closes the month. Deleting a month needs
  `{ confirm: true }`;
  wiping bank lines needs `{ all: true }`. Entry statuses are `projected`,
  `actual`, `skipped`, and `excluded` — indicators of whether an amount has
  been confirmed, nothing more. `skipped` and `excluded` (a bill paid from
  another account) never touch the balance — check `countsTowardBalance` in
  `src/lib/cashflow.ts` rather than testing for one status; only `skipped`
  rows are greyed out; `normalizeState` maps the retired `planned` /
  `scheduled` / `posted` on read, so don't reintroduce them. Only the user
  changes a status: nothing (bank matching, unmatching, editing a date or
  amount) may set one as a side effect. Every projected date is an
  estimate until the user changes it, so there is no per-item "date is an
  estimate" flag; the retired `dateUncertain` is dropped on read.
- **Month Chart (`cf-chart`) is a read-only view of This Month's month.**
  Both screens share `MonthHeader` and App's `cfMonthKey`, so they always
  show the same month. Its numbers come from `monthFlow` in
  `src/lib/cashflow.ts` (pure, in cents, tested): columns merge by
  `flowGroupName` (a trailing bracketed note is dropped, owner initials kept),
  Skipped/Excluded entries are left out, and Weekly Spend is the implied
  spend for recorded checkpoints plus the estimate for the rest, which is
  what keeps opening + deposits − withdrawals equal to the closing balance —
  keep that identity if you touch it. The page is built to print: print
  rules live at the end of `src/app/globals.css` (`.no-print`, the named
  `@page cf-chart` for landscape, the chart's capped print height), and the
  deposits/withdrawals lists carry the numbers that hover shows on screen.
- **Dates and times are BC's, via `src/lib/bcTime.ts`.** BC's year-round
  single time standard is Pacific Time, abbreviated PCT (UTC−7 year-round
  since 8 March 2026); times are shown with "PCT". Don't use the
  runtime's zone for "today" or for showing a time: on Vercel the server is
  in UTC, and a device's or server's tz data may still fall back in
  November. Use `bcTodayIso` / `bcYearMonth` / `fmtBcDateTime`; store
  instants as UTC ISO strings.
- **Design fidelity**: the card-side UI was ported from a Claude Design
  handoff (dashboard, import wizard, transactions, categories, cards,
  templates screens) — OKLCH color tokens, Public Sans + IBM Plex Mono
  fonts, exact copy and spacing. The Cash Flow screens had no handoff and
  reuse that language (`globals.css` tokens, `src/components/ui.tsx`).
  Keep new UI work consistent with it rather than introducing a different
  visual language.
- The `nextjs-agent-rules` block at the top of this file is generated by
  `next dev` itself (`node_modules/next/dist/server/lib/generate-agent-files.js`)
  and re-added if removed, so keep it committed; `agentRules: false` in
  `next.config.ts` turns it off.
