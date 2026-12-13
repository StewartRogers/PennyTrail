# PennyTrail

A personal, single-user finance tool with two sides:

- **Credit Cards** — import statement CSVs from multiple banks,
  auto-classify each line item (purchase / payment / credit / cashback /
  fee), categorize spend by vendor, and get BI-style reporting: trends by
  month/quarter/year, category and vendor breakdowns, and top merchants,
  with drill-down into the underlying transactions.
- **Cash Flow** — a month-by-month projection of one bank account's balance,
  with its bills, deposits, and balance checkpoints, replacing a monthly
  budget spreadsheet.

It's built for one person: there are no user accounts, only an optional
single sign-in (required on the deployed site).

The Credit Cards side was built from a [Claude Design](https://claude.ai/design)
handoff prototype; its UI and CSV-classification logic are ported to match
that spec closely, and the Cash Flow screens reuse the same visual language.

## Tech stack

- [Next.js 16](https://nextjs.org) (App Router) + React 19 + TypeScript
- Tailwind CSS v4 for base styles; screens use design tokens (OKLCH colors,
  Public Sans + IBM Plex Mono) matching the original design spec
- All data is one JSON document: a local file (`data/store.json`) in
  development, so no database server is needed, and Neon Postgres on the
  deployed site. See [`src/lib/store.ts`](src/lib/store.ts).
- Node.js 24 (`engines.node` is `24.x`, matching Vercel)

## Getting started

Requires Node.js 24.

```bash
npm install
npm run dev
```

The dev server runs on **http://127.0.0.1:3607** (not the Next.js default
3000 — see `scripts` in `package.json`). Production mode (`npm run build &&
npm run start`) runs on **http://127.0.0.1:2607**.

Every server script binds to loopback only (`-H 127.0.0.1`). Locally there's
no sign-in unless you configure one (see [Deploying to Vercel](#deploying-to-vercel)),
so binding to all interfaces (Next's default) would let anyone on the same
network read or delete your transaction history. Don't remove the `-H` flag
to reach it from another device — deploy it instead. With sign-in off,
`src/proxy.ts` also refuses requests whose `Host` isn't loopback (DNS
rebinding). It always refuses writes from another site's `Origin` (CSRF), and
`next.config.ts` forbids framing the app (clickjacking).

## Deploying to Vercel

PennyTrail is live at **https://pennytrail-rsrogers.vercel.app** (Vercel
project `pennytrail`, linked in `.vercel/`). The GitHub repo is connected, so
**every push to `main` deploys to production**; other branches get preview
deployments. `vercel.json` pins the framework to Next.js — without it the
project's "Other" preset served the build as static files and every route
was a 404.

The deployed app runs with two things the local one doesn't need:

- **A database.** Vercel functions can't keep a file between requests, so the
  deployment stores the same JSON document in Neon Postgres (one row in
  `pennytrail_store`, locked per write so concurrent requests can't lose
  updates). `PENNYTRAIL_STORAGE=postgres` selects it; locally it's unset and
  `data/store.json` is used, even though `.env.local` holds the database URL.
- **A sign-in.** One account, configured by environment variables. Every page
  and API route requires it; a deployment without valid sign-in settings
  serves nothing (503) rather than serving your data openly. Failed attempts
  are throttled per IP (5 per 15 minutes).

| Variable | Set by | Notes |
| --- | --- | --- |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, … | Neon integration | Pooled URL for the app, direct URL for scripts |
| `PENNYTRAIL_STORAGE` | set once (`postgres`) | Production + Preview only |
| `PENNYTRAIL_SESSION_SECRET` | set once (random) | Signs session cookies; changing it signs everyone out |
| `PENNYTRAIL_USERNAME` | `npm run auth:setup` | |
| `PENNYTRAIL_PASSWORD_HASH` | `npm run auth:setup` | scrypt hash — the password itself is never stored |

**The Neon database is the live copy of your data.** It was seeded once from
`data/store.json` with `npm run db:import`; from then on, changes made in the
deployed app live only in Neon, and the local file (still used by
`npm run dev`) falls behind.

Day-to-day:

```bash
git push origin main             # deploy to production
npx vercel deploy                # one-off preview deployment from your working tree
npx vercel env pull .env.local   # refresh local copies of the env vars
npm run auth:setup               # change the username/password (then redeploy)
```

- Changing the password (then redeploying) signs out every existing session.
  `npm run auth:setup -- --print` prints the settings instead, for trying
  sign-in locally via `.env.local`.
- `npm run db:migrate` applies `db/schema.sql` (idempotent). Run it before
  deploying code that needs a schema change.
- `npm run db:import` refuses to overwrite a database that already has data;
  `npm run db:import -- --force` replaces the live data with the local file,
  so only use it deliberately.
- Preview deployments use the same database and the same sign-in as
  production, and also sit behind Vercel's own login. The production URL is
  public apart from the app's sign-in.
- To roll back, promote an earlier deployment in the Vercel dashboard.
- Runtime logs: `npx vercel logs --deployment <url>` (the Hobby plan keeps
  about 30 minutes).

## Testing

```bash
npm test               # run the suite once
npm run test:watch     # re-run on file changes
npm run test:coverage  # run once with a coverage report for src/
```

[Vitest](https://vitest.dev) covers three layers, under `tests/`:

- `tests/lib/` — unit tests for the framework-agnostic business logic
  (CSV parsing, classification, vendor matching, aggregation, sign-in, and
  the Cash Flow balance, recurrence, business-day, and bank-matching math).
- `tests/api/` — integration tests for the Route Handlers, calling the
  exported handler functions directly against a scratch directory (via
  `PENNYTRAIL_DATA_DIR`, a fresh temp dir per test) — no real `data/store.json`
  is ever touched.
- `tests/components/` — React Testing Library tests for a few
  regression-prone screens.

`test:server` (the `next dev` alias on port 4607) is unrelated — that's for
manually driving the app in a browser against a scratch data dir, not for
running the automated suite.

## Data & persistence

Locally, all app data (cards, categories, import templates, vendor rules,
transactions, and everything on the Cash Flow side) is stored in
`data/store.json`, created on first run (the Vercel deployment keeps the
same document in Postgres instead — see above). The `data/` directory is
gitignored — it's your personal financial data, not sample
content, and should never be committed. Reads/writes are serialized through
a single queue with atomic temp-file+rename writes (the temp file is fsynced
before the rename, so a crash mid-write can't leave a truncated store) so
concurrent requests can't corrupt the file. A CSV row with a missing or
non-numeric amount, a non-ISO date, or a non-boolean charge flag is skipped
during import (rather than stored as corrupted data) and counted in the
post-import summary; the import wizard also reports rows it couldn't read
before you commit the import.

Two invariants worth knowing if you touch the store or the routes:

- **A rejected request writes nothing.** `updateState` skips the write
  entirely when the mutator returns an `{ error }` object, so a mutator that
  bails out partway can't leave half-applied changes on disk. Routes signal
  failure by returning `{ error: ... }` rather than throwing.
- **Deleting every transaction requires `{ all: true }`.** `DELETE
  /api/transactions` rejects a missing, unparseable, or unrecognized body
  with a 400 instead of treating it as "delete everything".

## Features / screens

- **Dashboard** — KPIs (total spend, payments, net cashback, average
  monthly spend over full months), a spending trend chart
  (month/quarter/year, with the current period drawn as "to date"),
  category/vendor breakdown, and top merchants, each with a drill-down
  modal into matching transactions.
- **Averages** — average monthly spend by category and vendor over the last
  6 full months, with each card averaged only over the months since its
  first transaction.
- **Import CSV** — a 5-step wizard: pick a card, upload & map columns
  (with reusable per-bank templates), confirm the auto-classified preview,
  resolve any transactions that need manual review, done. A card in a
  foreign currency has its amounts converted to CAD at the Bank of Canada
  rate for each date.
- **Transactions** — full searchable/editable ledger with filters and
  pagination. Each transaction can also record a partial or full
  reimbursement (e.g. an employer/insurance payback that never appears as
  its own card transaction) — every spend total elsewhere in the app nets
  it out automatically.
- **Cards** — manage your credit cards.
- **Import Templates** — view/manage saved CSV column-mapping templates,
  reused automatically for future statements from the same bank.

Shared by both sides (at the bottom of the sidebar):

- **Categories** — manage the spend category taxonomy (the four system
  categories — Payment, Credit/Refund, Cashback, Fees & Interest — are
  derived automatically and read-only).
- **Vendor Mappings** — the vendors that raw statement text is matched to,
  grouped under parent vendors that carry the category; rename, merge, or
  delete them.

### Cash Flow

The sidebar switches between **Credit Cards** (the screens above) and
**Cash Flow**, a month-by-month projection of one bank account's balance
that replaces the monthly bill-tracking spreadsheet. Categories and Vendor
Mappings are shared by both sides. The design is in
[`docs/cash-flow-plan.md`](docs/cash-flow-plan.md).

- **This Month** — the spreadsheet view: three periods ending on the first
  Friday, second Friday, and month end, each opening with a Weekly Spend of
  the daily rate × its days, then its withdrawals (−) and deposits (+) with a
  status, confirmation number, and running balance, then the checkpoint where
  the real balance is entered. A status is Projected, Actual, Skipped, or
  Excluded — just an indicator of whether the amount has been confirmed: a
  past month is all Actual, the current one a mix. Skipped and Excluded
  entries don't affect the balance; Excluded is for a bill paid from another
  account, shown at full strength rather than greyed out like Skipped.
  Recording the end-of-month balance closes the month. Payments land on
  their business-day posting date (skipping weekends and the account's bank
  holidays); each date is an estimate until you change it. The line under
  the title shows the opening balance and the closing balance (projected
  until the final checkpoint is recorded), and a warning appears if the
  projected balance dips below the account's low-balance threshold.
- **Month Chart** — the same month as a printable dashboard: tiles for opening
  balance, deposits, withdrawals, and closing balance; a column chart of
  deposits then withdrawals, each largest first, with every column labelled
  and its still-projected part drawn lighter; and both sides listed with
  amounts. Entries with the same name merge into one column, and a trailing
  bracketed note is dropped so "152 Rent (first)" and "(second)" share one
  (owner initials like "(SR)" are kept). Weekly Spend is one column: what
  each recorded checkpoint implies (opening + deposits − withdrawals − the
  recorded balance), or the daily-rate estimate where none is recorded — so
  the columns always add up to the closing balance. It follows the month
  picked on This Month, and Print gives a landscape page without the sidebar.
- **Bank Transactions / Import Bank CSV** — the chequing export (Date,
  Transaction Details, Funds Out, Funds In), classified from its details
  prefixes, with suggested matches to This Month's entries. Confirming a
  match copies the bank's date and amount onto the entry; it never changes
  the entry's status.
- **Recurring Items** — bills and deposits and their schedules (monthly, twice
  a month, every N months, every N weeks, once). Edits apply to months
  started afterwards, and can optionally update the unpaid entries in months
  already started.
- **Accounts** — the bank account, its daily spend rate, low-balance
  warning, and bank holiday list.

## Project structure

- `src/lib/` — framework-agnostic business logic:
  - card side: CSV parsing (`csv.ts`), transaction classification
    (`classify.ts`), vendors and spend signing (`vendors.ts`), aggregation
    and averages (`aggregate.ts`), currency conversion (`fx.ts`);
  - Cash Flow: balance math (`cashflow.ts`, `cashflowState.ts`),
    recurrence (`recurrence.ts`), business days (`businessDays.ts`), bank
    lines (`bankClassify.ts`, `bankMatching.ts`, `bankSpending.ts`), and the
    spreadsheet history import (`historyImport.ts`, `xlsx.ts`);
  - shared: the data store (`store.ts`, `storeState.ts`, with the Postgres
    backend in `storePostgres.ts`), sign-in (`auth.ts`,
    `loginThrottle.ts`), BC dates and times (`bcTime.ts`), formatting
    (`format.ts`), and the client-side API wrapper (`api.ts`).
- `src/proxy.ts` — runs before every request: sign-in, CSRF, and host checks.
- `db/schema.sql`, `scripts/` — the Postgres schema and the `db:*` /
  `auth:setup` scripts.
- `src/app/api/` — server-side Route Handlers for both sides (cards,
  categories, vendors, templates, transactions, FX rates, bank accounts,
  bank transactions, Cash Flow items/months/entries/matches) plus sign-in.
- `src/components/` — the client-rendered UI, one component per screen
  (Cash Flow screens under `cashflow/`), orchestrated by `App.tsx`.
- `docs/cash-flow-plan.md` — the original Cash Flow design plan, with a
  status section on what was built.

## Maintenance notes

- `package.json` has `overrides` pins for `postcss` (`^8.5.10`), `sharp`
  (`^0.35.5`), and `zod` (`^4.6.6`). The `postcss` one fixes a
  moderate-severity advisory in a copy bundled inside `next`'s own
  dependencies. The `sharp` one fixes libvips/libheif/librsvg CVEs in
  `next`'s optional image-optimization dependency; `next` now asks for
  `^0.35.5` itself, but the pin stays as a floor in case a future `next`
  loosens it. The `zod` one (October 2026 security patches) fixes an
  advisory in the copy pulled in through `@vercel/functions` →
  `@vercel/oidc` → `@vercel/cli-config`. `npm audit` currently reports 0
  vulnerabilities.
  **Do not run `npm audit fix --force`** — npm's auto-fix for the `postcss`
  advisory was to downgrade `next` to `9.3.3`, a multi-major-version
  regression, not an actual fix. If you hit new audit findings, check what
  the suggested fix actually changes before applying it.
- **If `npm test` dies with `Bus error` (exit 135)**, a native `.node` binary
  in `node_modules` has been extracted truncated — usually a corrupt npm cache
  entry, and it takes Vitest down via Vite's `lightningcss` dependency. It is
  not a code failure and not a network failure. Fix it with:

  ```bash
  npm cache verify        # garbage-collects the corrupt entries
  rm -rf node_modules/lightningcss-*-*    # the platform binary, e.g. lightningcss-win32-x64-msvc
  npm install
  ```

  To confirm which binary is at fault, `node -e "require('lightningcss')"` —
  a truncated one SIGBUSes on load, and its file size will be far smaller
  than the same version freshly installed elsewhere.

## Learn more

- [Next.js Documentation](https://nextjs.org/docs)
- [Learn Next.js](https://nextjs.org/learn)

## License

[MIT](LICENSE)
