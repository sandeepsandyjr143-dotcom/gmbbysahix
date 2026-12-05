# Google Cloud & Setup Checklist (TASK.md)

This checklist guides you through setting up Google Cloud Platform (GCP) credentials and environment variables for OpenGMB.

---

> [!IMPORTANT]
> ### 🛑 Crucial Note on GCP Credentials:
> - **Business Profile APIs do NOT use an API Key.** They are accessed on behalf of business accounts via **OAuth 2.0 (`GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET`)**.
> - You do **NOT** need to create an API key for "My Business Business Information API". You only need to **Enable** it in the GCP Library.
> - The **ONLY** credential that uses an API Key is the optional **Maps JavaScript API** (`GOOGLE_MAPS_BROWSER_KEY`) for rank tracking maps.

---

## Phase 1: GCP APIs to Enable (In GCP Console &rarr; APIs & Services &rarr; Library)

Go to **APIs & Services &rarr; Library**, search for each, and click **Enable**:

- [x] **1. My Business Business Information API** (`mybusinessbusinessinformation.googleapis.com`) ✅ Enabled
- [x] **2. My Business Account Management API** (`mybusinessaccountmanagement.googleapis.com`) ✅ Enabled
- [x] **3. Business Profile Performance API** (`businessprofileperformance.googleapis.com`) ✅ Enabled
- [ ] **4. Google My Business API (v4 / legacy)** (`mybusiness.googleapis.com`) ⏳ *Requires access approval form from Google to unlock*
- [x] **5. My Business Verifications API** (`mybusinessverifications.googleapis.com`) ✅ Enabled
- [x] **6. My Business Place Actions API** (`mybusinessplaceactions.googleapis.com`) ✅ Enabled
- [ ] **7. Cloud Pub/Sub API** (`pubsub.googleapis.com`) *(Optional - for instant new review webhook alerts)*
- [ ] **8. My Business Notifications API** (`mybusinessnotifications.googleapis.com`) *(Optional - used with Pub/Sub)*
- [ ] **9. Maps JavaScript API** *(Optional - for visual map grid in Rank Tracking)*

---

## Phase 2: Google Business Profile API Access Request

- [ ] Submit access request at: https://developers.google.com/my-business/content/prereqs
  - Enter your GCP Project Number / Project ID.
  - *Note:* Until Google approves access, keep `GOOGLE_BUSINESS_API_MODE=mock`.

---

## Phase 3: OAuth 2.0 Credentials (The Real Keys for Business Profile)

Go to **APIs & Services &rarr; Credentials &rarr; Create Credentials &rarr; OAuth client ID**:

- [x] **Step 3.1: Configure OAuth Consent Screen**
  - User Type: **External**
  - App Name: `OpenGMB` (or your agency name)
  - Scopes: Add `https://www.googleapis.com/auth/business.manage`
  - Test Users: Add the Google accounts you will test with (tokens expire after 7 days in Testing mode).
- [x] **Step 3.2: Create OAuth Client ID**
  - Application Type: **Web application**
  - Name: `OpenGMB Web`
  - Authorized Redirect URIs:
    - `http://localhost:3000/api/google/callback` (or your production `<WEB_URL>/api/google/callback`)
    - `http://localhost:3000/api/auth/callback/google` (or `<WEB_URL>/api/auth/callback/google`)
  - Output values saved in `.env`:
    - `GOOGLE_CLIENT_ID` ✅
    - `GOOGLE_CLIENT_SECRET` ✅

---

## Phase 4: Maps JavaScript API Key (Optional)

Go to **APIs & Services &rarr; Credentials &rarr; Create Credentials &rarr; API key**:

- [ ] Name: `OpenGMB Maps Browser Key`
- [ ] Application restriction: **Websites** &rarr; add your domain or `http://localhost:3000/*`
- [ ] API restriction: **Maps JavaScript API** only
- [ ] Copy key into `.env`: `GOOGLE_MAPS_BROWSER_KEY`

---

## Phase 5: Additional Optional Services

- [ ] **Anthropic API Key** (`ANTHROPIC_API_KEY`) &rarr; For AI post generation & review reply drafts.
- [ ] **Resend API Key** (`RESEND_API_KEY`) &rarr; For email digests and alert notifications.
- [ ] **DataForSEO** (`DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`) &rarr; For keyword rank tracking.
- [ ] **Pub/Sub Notification Push** (`PUBSUB_TOPIC`, `PUBSUB_AUDIENCE`, `PUBSUB_SERVICE_ACCOUNT_EMAIL`) &rarr; For live review webhooks.

---

## Phase 6: Verify Environment Setup

- [x] `.env` file populated with secrets (`BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `AUDIT_CHECKPOINT_KEY`). ✅
- [x] Database migrations applied (`pnpm db:migrate`). ✅
- [x] App started in `mock` mode: `pnpm dev` on `http://localhost:3000`. ✅
- [ ] Sign in with owner credentials and set up 2FA.
- [ ] Connect sample Google account (or test Google OAuth).
