# Setting up OpenGMB for an agency

This guide is for an agency running OpenGMB for many client businesses (11 or more). It builds on [SETUP.md](SETUP.md), which covers installation, Google Cloud, email and backups in full. Read that first. This file adds the agency-specific steps and the new features: the team, client Google connections, the Services workbench, content plans and review approval.

Nothing here limits the number of clients. Add clients and locations whenever you need to.

## 1. How the app is organised

```
Agency (organization)
 └─ Team members (owner, admins, managers, editors, viewers, client users)
     └─ Clients (workspaces), one per client business
         └─ Google connections (one or more Google accounts)
             └─ Business Profile locations
```

Every client has its own locations, posts, services, reviews, approval settings, content plan, activity history and reports. Every action is checked on the server: a person only ever sees the clients they are allowed to see.

## 2. Install and configure

Follow [SETUP.md](SETUP.md) sections 1 to 6. Summary:

1. `cd deploy/selfhost && cp .env.example .env`
2. Generate the secrets (`BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `AUDIT_CHECKPOINT_KEY`, `POSTGRES_PASSWORD`) with `openssl` as shown in SETUP.md. **Keep a safe copy of `ENCRYPTION_KEY`.** It encrypts every client's Google refresh token, and without it all connections must be redone.
3. Set `WEB_URL`, `OWNER_EMAIL`, `OWNER_PASSWORD` and `OWNER_ORG_NAME` (your agency name).
4. `docker compose up -d --build`. Migrations run automatically, including the two new ones listed in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md). They only add things, so existing data is kept.

### Environment variables (placeholders only)

Never commit real values. `.env` is git-ignored.

```env
WEB_URL=https://gmb.your-agency.example
OWNER_EMAIL=owner@your-agency.example
OWNER_PASSWORD=change-me-on-first-login
OWNER_ORG_NAME=Your Agency
BETTER_AUTH_SECRET=<openssl rand -base64 32>
ENCRYPTION_KEY=<openssl rand -base64 32>
AUDIT_CHECKPOINT_KEY=<openssl rand -base64 32, different from ENCRYPTION_KEY>
POSTGRES_PASSWORD=<openssl rand -hex 24>

GOOGLE_CLIENT_ID=<from your Google Cloud OAuth client>
GOOGLE_CLIENT_SECRET=<from your Google Cloud OAuth client>
GOOGLE_BUSINESS_API_MODE=mock      # switch to live only after Google approves API access
GOOGLE_BUSINESS_WRITES=            # empty = live mode is read-only; set to live to allow changes

ANTHROPIC_API_KEY=<optional: AI post drafts, content plans, review reply drafts>

PUBSUB_TOPIC=projects/<project>/topics/<topic>    # optional: instant new-review notifications
PUBSUB_AUDIENCE=<push endpoint URL>
PUBSUB_SERVICE_ACCOUNT_EMAIL=<push service account>

RESEND_API_KEY=<optional: email digests>
EMAIL_FROM="OpenGMB <notifications@your-agency.example>"
```

## 3. Google Cloud and Business Profile API (one time, for the agency)

The agency owns **one** Google Cloud project and **one** OAuth client. The full steps are in [SETUP.md §3](SETUP.md#3-google-cloud-project-oauth-client-and-business-profile-api). The key points:

1. **Request Business Profile API access** for the project (form linked from <https://developers.google.com/my-business/content/prereqs>). Google reviews this by hand and it can take days. Until it is approved, keep `GOOGLE_BUSINESS_API_MODE=mock`. The app works fully with sample data.
2. After approval, **enable** the Business Profile APIs (Account Management, Business Information, Notifications and Performance).
3. **OAuth consent screen**: External, scope `https://www.googleapis.com/auth/business.manage`. While the app is in Testing, add every client Google account under Test users. Google expires refresh tokens after 7 days for apps in Testing, so publish and verify the app before relying on it day to day.
4. **OAuth client** (Web application), with redirect URIs `<WEB_URL>/api/google/callback` and `<WEB_URL>/api/auth/callback/google`.

**Going live safely:** set `GOOGLE_BUSINESS_API_MODE=live` with `GOOGLE_BUSINESS_WRITES` empty first. The app then reads real data but refuses every write to Google. Check that clients, locations, services and reviews look right, then set `GOOGLE_BUSINESS_WRITES=live`.

## 4. Connecting each client's Google account

One OAuth client does **not** give access to every business. Each Google account that manages a client's profile must approve the app itself, and it must be an Owner or Manager of those Business Profile locations.

For each client:

1. In OpenGMB, create the client (Settings → Clients).
2. Go to **Settings → Google connection → Connect Google account**.
3. Sign in with the Google account that manages that client's profile. This can be the client's own account, or an agency account the client has added as a Manager in Business Profile. The second is easier for an agency.
4. Approve the permissions Google shows.
5. Import that client's locations and assign them to the client.

If a client's connection breaks (password changed, access removed, or the 7-day Testing expiry), the app shows it as needing reconnection. Repeat steps 2 to 4.

Using one agency Google account that is a Manager on all client profiles means one connection covers many clients. Separate client accounts work too. The app supports any number of connections.

## 5. Your team

**Settings → Team** (new). The community edition sends no email invitations. The owner, admins and managers add people directly: enter the person's name, email and role and, for client roles, which clients they may see. The app creates the account and shows a **one-time temporary password once**. Send it to the person through a safe channel.

| Role | Sees | Can do |
|---|---|---|
| Owner | All clients | Everything, including adding other owners |
| Admin | All clients | Manage clients, team (not owners) and settings |
| Manager | All clients | Day-to-day work and approvals. Can add client members only. |
| Editor (new) | All clients | Create and edit posts, services and replies, and send them for approval. Cannot approve. |
| Client approver | Chosen clients only | Approve their own client's content |
| Client viewer | Chosen clients only | Read-only |

New members must set up two-factor sign-in the first time and should change the temporary password on their Account page.

## 6. Daily posts: content plans

**Content plan** (new menu item). Choose a client and set:

- Posting days (daily or chosen days), publish time, and time zone (default Asia/Kolkata)
- Language, topics, brand tone, and call-to-action button and link
- Which locations to post for
- How many days of history to check, so topics and wording are not repeated
- Pause or resume

Every 15 minutes the worker checks each active plan. For each posting day it writes a **fresh** AI post using the client's saved business details. It never reuses an old post, and it never invents prices, offers or claims. The post goes to **Approvals**. Nothing is published until someone approves it. **Generate now** creates the next draft straight away, and the run history shows what was created or skipped and why.

Needs `ANTHROPIC_API_KEY`.

## 7. Services: bulk read and edit

**Services** (new menu item):

1. **Pick locations**, across any of your clients.
2. **Retrieve**: services are read live from Google for each location. You can compare them, search and export to CSV. Locations that fail are listed with the reason, and the others still load.
3. **Edit** in a table, one service per row (name, description, type, category). You can paste from Excel or Google Sheets, or import CSV.
4. **Preview**: shows the complete before/after list for each location.
5. **Send for approval**. Changes go to Google only after approval.

Safety built in:

- Google replaces the whole service list on every update. The app always starts from the location's **current full list** and applies only your changes, so services you did not touch are kept.
- Just before writing, it re-reads the live list and stops if it changed in the meantime.
- Locations where Google reports `canModifyServiceList = false` are never written to.
- Descriptions are checked against Google's limits: 300 characters for structured services. For custom services, more than 250 characters (or names over 140) shows a warning, as Google recommends.

## 8. Reviews and replies

The **Reviews** inbox covers all your clients, with filters by client, location, rating and reply status. AI reply drafts are **never published automatically by default**.

For healthcare, therapy, child-development and other sensitive clients, set the client's profile to **Healthcare** (Settings → Reply settings, with that client selected). The app then **always** requires a person to approve each reply, whatever the other settings say. Clients marked as HIPAA covered entities get the same lock.

New reviews arrive by scheduled sync. For instant arrival, set up Pub/Sub ([SETUP.md](SETUP.md#pubsub-push-new-review-notifications)).

## 9. Agency overview

The home page (**Needs attention**) with "All clients" selected shows a table of every client: locations, pending approvals, scheduled posts, recent and unanswered reviews, and Google connection status. It shows only stored data. Nothing is estimated.

## 10. Before you go to production

- [ ] Google Business Profile API access approved for your project
- [ ] OAuth app published and verified (otherwise tokens expire weekly)
- [ ] `ENCRYPTION_KEY` backed up somewhere safe
- [ ] HTTPS reverse proxy in front of web and worker
- [ ] Backups set up ([SETUP.md §7](SETUP.md#7-backups))
- [ ] Tried with `GOOGLE_BUSINESS_WRITES` empty (read-only) before enabling writes
- [ ] Each client's reply profile set (Healthcare for sensitive businesses)
- [ ] Content plans reviewed for each client before enabling

## Development

```sh
pnpm install
cp .env.example .env          # fill DATABASE_URL and DATABASE_URL_TEST (a throwaway database)
pnpm db:migrate               # apply migrations
pnpm dev                      # web, MCP and worker
pnpm typecheck && pnpm lint
pnpm vitest run               # tests use mocked Google and never call real profiles
```
