# Centre archive release procedure

This release archives centres, retains all records and historical paid invoices, and supports restoration. It is not permanent deletion or a retention policy. No production migration, deployment, cron invocation, message or database write was performed during implementation.

## Release gates and responsibility

Release & Verification Steward owns applying migration 0041 to a reviewed staging database first and, only through the separately authorised release process, production. The backend and the separately reviewed UI branch must ship together. The UI must explain that restore re-enables memberships, public portals, automation and pending communications. Deprecated `reason` input is discarded; do not show a free-text reason field.

Do not deploy code before verifying the columns: Drizzle's default centre selection includes them, so missing columns break centre queries across the app. The historical journal ends at 0034 while later SQL files exist. Do not insert older missing journal entries, replay all migrations, run db:push or assume db:migrate applies 0041. This procedure applies only 0041 explicitly and leaves the journal unchanged for separate reconciliation.

## Apply separately, then deploy

1. Back up and record the target database identity and current deployment. Use a staging branch with synthetic data and mail/calendar/payment integrations disabled. Verify the old application remains compatible after the additive migration.
2. Set `CENTRE_ARCHIVE_MIGRATION_URL` securely to that target, and explicitly set `CENTRE_ARCHIVE_EXPECTED_HOST` and `CENTRE_ARCHIVE_EXPECTED_DATABASE`. The script never falls back to DATABASE_URL. Do not paste connection strings into logs or tickets.
3. Run `node scripts/apply-centre-archive.mjs --apply-0041`. It applies only `drizzle/0041_centre_archive.sql` inside a transaction with lock_timeout=3s, statement_timeout=15s and search_path=public. It verifies the three nullable columns and expected types. Repeat application is idempotent. A lock timeout aborts the entire transaction; investigate long transactions and retry in a quiet window. Do not remove the timeout.
4. Run `node scripts/apply-centre-archive.mjs --check` in a fresh process. Save its verification result, not credentials. Migration 0041 adds nullable columns only, with no backfill/default/cascade. It takes a brief exclusive table lock.
5. Only after staging passes the synthetic integration and UI checks, repeat steps 2–4 for the authorised production target in a quiet window, avoiding the 06:00 billing, 07:15/14:15 pre-session and 17:00 reminder windows (UK local operational times; check deployed schedules).
6. Deploy the coupled backend/UI release. Check shallow/deep health, login/dashboard, active-centre booking and public portals without submitting production bookings. Never trigger production crons for smoke tests.

## Rollback

Before code rollback, use the current owner restore flow for every archived centre that should become active under the old application. Verify restore audit rows. Restoring reopens portals, staff access, billing and queued communications; review them first. If this cannot be accepted, stop and retain the current deployment until a rollback that preserves archive filtering is prepared. Older code ignores archive state and would expose archived centres as active.

Revert application code first. Leave the three additive columns in place: old code tolerates them and this avoids data loss and failure of older in-flight deployment instances that still select archive columns. Never remove columns while any deployment referencing them can serve requests. Column removal is intentionally not part of this rollback and requires a separate reviewed maintenance migration after all consumers are gone.

## Archived records and concurrency

Owner historical finance reads remain available. Staff memberships remain stored but archived centres are excluded by permission helpers. Existing unpaid invoices remain unchanged; sending, issuing, money writes and new drafts require an active centre. Restore is required before operational work resumes. Nothing here marks unpaid balances settled, voids invoices or deletes records.

Archive locks all organisation centre rows in deterministic order. Impact counts use that same transaction connection; the last active centre cannot be archived concurrently. Booking creation and invoice creation/payment transaction guards take a shared centre lock and recheck activity. A transaction already holding that lock may finish before archive commits and is reflected in the archive counts. External messages already handed to a provider cannot be recalled. Selection and dispatch guards block archived centres; providers and in-flight work must be drained/paused by the release operator if a strict no-in-flight-send boundary is required. Queued booking emails remain retained and may resume on restore within existing delivery deadlines. Centre-scoped broadcast recovery marks archived deliveries failed; deliberate retry requires staff review.

## Repeatable local verification

Use a fresh disposable PostgreSQL 16 container, bound only to loopback, database `centre_archive_test`, with no mounted production data or credentials. Supply TEST_DATABASE_URL pointing only there and TEST_ALLOW_INSECURE_TLS=true, then run:

```
./node_modules/.bin/vitest run --config vitest.centre-archive.config.ts
```

The suite refuses a populated database. It exports the schema, omits archive columns to model the pre-0041 table, applies actual 0041 twice with lock_timeout, and uses real database queries/transactions through archive, restore, impact and public routes. Service/provider boundaries are mocked so no messages or bookings leave the test. It covers role/tenant boundaries, stale roles, Origin, confirmation, concurrent last-centre protection, retained invoices, archived public routes and restore audit failure rollback. Dispose of the test container after the run. Staging migration/UI smoke and independent critic re-review remain release gates.
