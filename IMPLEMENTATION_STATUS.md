# Implementation status: agency upgrade

Status of the agency upgrade (multi-client GBP management) against the brief. Setup instructions are in [SETUP_AGENCY.md](SETUP_AGENCY.md).

Legend: ✅ done and tested · 🟢 already in OpenGMB (kept, not rebuilt) · 🟡 partial / pending · ⛔ blocked on Google

## Original architecture (what was already here)

- **Monorepo** (pnpm + Turborepo): `apps/web` (Next.js), `apps/mcp` (MCP server), `apps/worker` (pg-boss jobs), `packages/core` (actions, permissions, Google client), `packages/db` (Drizzle + Postgres).
- **Tenancy**: organization → members (roles) → workspaces (clients) → Google connections → locations. All actions run through a central registry that checks permissions and workspace scope on the server, with an automated sweep test that attacks every action with another tenant's ids.
- **Google**: OAuth with `business.manage`, encrypted refresh tokens, account/location discovery, multiple connections, mock and live modes, a read-only live switch (`GOOGLE_BUSINESS_WRITES`).
- **Jobs**: pg-boss with retries, idempotency keys, sweeps, final-attempt handling and a System status page.
- **Features**: posts (calendar, approvals, scheduling, publishing history), review inbox with AI drafts and approval, HIPAA/legal reply guardrails, profile bulk edit, approvals, audit log (hash-chained), reports, rank tracking, i18n (en/es/hi).

## Acceptance criteria

| # | Criterion | Status | Notes |
|---|---|---|---|
| 1 | Multiple independent client workspaces | 🟢 | Existing workspaces model |
| 2 | Isolation proven by tests | ✅ | Existing sweep extended to the new actions (`members.create` attacked with foreign client ids); new `agencyOverview.test.ts` isolation cases |
| 3 | Multiple Google accounts and locations | 🟢 | Existing |
| 4 | Retrieve services from many locations | ✅ | New `services.list` action and Services page; per-location errors don't stop others |
| 5 | Import services with individual descriptions | ✅ | Table editor, CSV import/export, paste from Excel/Sheets |
| 6 | Existing services preserved | ✅ | Full-list merge from live data; `profileServicesFlow.test.ts` proves add/edit/remove keep untouched items (verified by deliberately breaking the merge and watching the tests fail) |
| 7 | Bulk service preview and approval | ✅ | Full before/after diff per location, then approval request; stale-snapshot check at apply time |
| 8 | Daily fresh post content per client | ✅ | Content plans (new): per-client schedule, AI draft per posting day, duplicate-topic history window |
| 9 | Posts reviewed, approved, scheduled, published | 🟢 | Existing posts pipeline; content plan drafts feed into it via approvals |
| 10 | Central review inbox | 🟢 | Existing |
| 11 | AI replies require approval by default | 🟢 | Existing default |
| 12 | Sensitive clients enforce human approval | ✅ | New: Healthcare profile always forces manual approval (in addition to existing HIPAA lock); `replySensitive.test.ts` |
| 13 | Jobs retry, accurate final statuses | 🟢 | Existing pg-boss; new content plan sweep reuses it and records runs |
| 14 | Results per client and location | ✅ | Services page and content plan run history show per-location outcomes |
| 15 | Automated tests pass | ✅ new / 🟡 suite | All new tests pass; the full suite has the same 77 pre-existing Windows/hosted-edition failures as the untouched repo |
| 16 | Existing features still work | ✅ | Typecheck, lint and production build pass; no new failures in existing tests (see test results) |

## Implemented or upgraded

**Services (Phase 4)**
- `canModifyServiceList` read from Google location metadata and checked at preview **and** at apply time; locked locations are never written.
- Limits corrected from Google's docs: structured description 300 chars (hard); free-form names 140 / descriptions 250 (Google's recommendation, shown as warnings).
- Pure service-row helpers (`profile/service-rows.ts`, `profile/services.ts`): convert, apply edits/removals while keeping everything else, validate.
- `services.list` bulk retrieval action (up to 100 locations across clients).
- Services workbench page: pick locations → retrieve/compare/export → table editor (CSV, paste) → full diff → approval.

**Team (Phase 3)**
- New `editor` role (create/edit, cannot approve).
- `members.create`: add team members directly (community edition has no email invites), with owner/admin/manager hierarchy rules; one-time temporary password.
- Settings → Team page.

**Posts (Phase 5)**
- Content plans: days, time, time zone (default Asia/Kolkata), language, topics, tone, CTA, locations, history window, lead days, pause/resume.
- Worker sweep every 15 minutes (existing pg-boss), idempotent per plan/location/date; drafts go to approval, never published directly.
- Topic/wording repeat detection (Unicode-safe, including Hindi).
- Content plan page with "Generate now" and run history.

**Reviews (Phase 6)**
- Healthcare-profile clients always need human approval for replies.

**Agency overview (Phase 7)**
- `agency.overview` action and a per-client table on the home page (All clients view): locations, pending approvals, scheduled posts, reviews, connection status. Stored data only.

**Windows dev fixes**
- `fileURLToPath` instead of `URL.pathname` in migrations and vitest config, so paths work on Windows.

## Database migrations (additive only, existing data kept)

- `0005_abandoned_leader.sql`: adds `editor` to `membership_role`.
- `0006_calm_maestro.sql`: new tables `content_plans` and `content_plan_runs` with constraints and foreign keys. Both are covered by the privacy export/erase registry.

## Files changed

New: `packages/core/src/actions/{services,contentPlans,agencyOverview}.ts`, `packages/core/src/profile/{service-rows,services}.ts`, `packages/core/src/content-plans/{run,schedule}.ts`, web pages `services/`, `content-plan/`, `settings/team/`, components `services/services-workbench.tsx`, `content-plan/content-plan-editor.tsx`, `settings/team-manager.tsx`, `home/clients-overview.tsx`, `apps/web/lib/services-{csv,diff}.ts`, message files `services.ts`, `contentPlan.ts`, plus tests.

Modified: action registry and generated web bindings, permissions, profile actions/jobs/fields, Google client and mock, profile limits, reply settings, privacy tables, worker, system jobs, navigation, translations (en/es/hi), migrations journal and DB schema.

## Test results

Run on 2026-11-15, on Windows, against a throwaway local Postgres with mocked Google.

| Check | Result |
|---|---|
| Typecheck (all packages) | ✅ pass |
| Lint | ✅ pass |
| Production build | ✅ pass (all routes, including `/services`, `/content-plan` and `/settings/team`) |
| New tests (services, CSV/diff, members, content plans, agency overview, healthcare lock) | ✅ all pass |
| Full suite | 3770 passed, 77 failed out of 3847 |

**About the 77 failures.** The untouched repository, before any changes, also failed 77 tests (out of 3757) on this machine. The remaining failures are in areas this work did not change, and come from three causes:

- **Windows paths.** Tests that compare `lib/auth.ts` with `lib\auth.ts`, or scan files with `/`-only paths (`session-actor`, `client-messages`, `reply-enforcement`, `proxy-*`, `color-classes`, `no-utc-copy`).
- **Hosted-edition references.** Tests that call actions or pages that exist only in the private hosted edition: `portal.overview`, `integrations.testDataForSeo`, the billing, organizations and integrations pages, and the `oss/` mirror folder (`approvals`, `readOnlyActor`, `scope-usage`, `nav`, `settings-nav`, `gen-web-actions` oss check).
- **Environment.** Auth email and lockout flows that expect hosted email and settings (`accountSecurity`, `passwordReset`, `emailVerification`, `magicLink`, `accountLockout`, `owner-bootstrap`, `startup`), the MCP end-to-end test (needs a running MCP server), and shared-database leftovers (`ai.test` spend counter).

One failure was caused by this work: the generated web action bindings were stale after a description change. It has been fixed by regenerating them. `isolation.test.ts` failed once in the full parallel run, on a row in an unrelated table written by another test file. It passes when run on its own.

## Pending (not done yet)

- 🟡 **Dedicated Bulk Operations screen.** Bulk work exists per feature (Services page, existing location bulk edit, review sync), but there is no single central screen yet.
- 🟡 **Reports extension.** The existing reports remain; agency-wide service/content-plan counts are not added to reports yet.
- 🟡 **Hindi and Spanish texts for the new pages are machine drafts.** They need review by a fluent speaker.

## Blocked on Google / manual steps

- ⛔ **Live Google calls untested.** They need Business Profile API access approval for your Google Cloud project. All tests use the mock client. No real client profile was touched.
- ⛔ **OAuth verification.** Until the app is verified, Google expires refresh tokens after 7 days (Testing mode).
- ⛔ **Pub/Sub review notifications** need the API to be live and a topic configured. Scheduled sync works meanwhile.
- **Structured services** can only use service type IDs that Google offers for the location's categories. The preview checks each structured ID against that list, read from Google's categories API, and flags any ID that isn't offered, so no invented IDs are sent. Existing structured items are kept as they are.
