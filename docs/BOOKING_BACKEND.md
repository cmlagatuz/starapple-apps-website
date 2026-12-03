# StarApple booking and proposal backend

## Scope and current integration

Firebase continues to host the existing website. Supabase provides the new submission API, PostgreSQL records, and private proposal attachments. No redesign or visitor account is required.

The API implementation is ready in this repository. Activating it requires a dedicated StarApple Supabase project, the additive migration, the deployed `submit-inquiry` function, and the project's **publishable** key and function URL in `public/site-config.js`. The configuration intentionally retains the legacy `/api/inquiries` endpoint until the Supabase project has been verified. Do not repurpose a clinic/recruitment database or deploy to an unrelated project.

The calendar remains a **meeting request** flow:

- Philippine Time (`Asia/Manila`, UTC+8).
- Monday–Friday, tomorrow through 90 days ahead.
- Preferred times: 09:00, 11:00, 14:00, 16:00.
- Receiving a request does not reserve a slot, confirm a meeting, send email, or create a calendar event.

Proposal requests retain the existing scope/budget choices, contact consent, and one optional PDF, DOC, DOCX, JPG, or PNG file up to 5 MiB.

## Data and access

| Object | Purpose | Access |
| --- | --- | --- |
| `public.starapple_inquiries` | Meeting and proposal details, status, consent, private attachment metadata | Authorized project dashboard administrators and server role only |
| `starapple_private.inquiry_attempts` | Idempotency receipts and short upload leases | Server role only |
| `starapple_private.inquiry_rate_limits` | Keyed email quotas and global admission counters | Server role only |
| `starapple-inquiry-files` | Private proposal uploads | Server and authorized project dashboard administrators only |

All application tables have RLS enabled. Anonymous and ordinary signed-in users have no table privileges, no policies, and no execute grants on the three server RPCs. The RPCs use `SECURITY INVOKER`, not an elevated definer. The private schema is not added to the Data API's exposed schemas.

The Edge Function checks the project's public API key and an exact production origin allowlist. These bind the request to the project/site; they do not identify a visitor or replace admission quotas. The handler accepts only validated form fields; visitors cannot supply status, timestamps, references, or storage paths.

## Reliable submissions

The browser hashes the current payload and holds a random request UUID in memory. Identical retries reuse it; changing the payload or receiving a confirmed acknowledgement creates a new one. No form details are persisted in browser storage.

PostgreSQL atomically reserves a 120-second lease and reference. Concurrent submissions of the same request cannot create multiple records. A completed retry receives its original reference, including after the preferred date has passed. Reusing a request ID with a different payload is rejected.

For proposals, the server uploads to a private path owned by the exact request and lease before finalizing the record. It never deletes an uploaded file after an uncertain database commit, because the committed record may already refer to it. Failed uploads release their lease; incomplete submissions can retry once a stale lease expires. Lost clients can leave private orphan files, so operators may periodically review old unreferenced objects; never delete objects still referenced by an inquiry. The implementation does not automatically purge inquiries or receipts.

Quotas are atomic: 3 requests/hour and 10/day per normalized email, plus 60/hour and 300/day overall. The email bucket is an HMAC using a server-held key; raw IP addresses are not stored or trusted from forwarding headers. Completed retries do not consume another quota. At most 200 old quota buckets are cleaned on a fresh admission. Window counters expire in UTC; displayed meeting times remain Philippine Time.

## API contract

`POST <project API URL>/functions/v1/submit-inquiry`

Headers: `apikey: <publishable key>` and an allowed browser `Origin`. Let the browser set the multipart `Content-Type` boundary.

Common fields: `requestId` (UUID v4), `kind` (`meeting` or `rfq`), `name`, `email`, optional `company`, `brief`, empty honeypot `website`.

Meeting fields: `meetingDate`, `meetingTime`, `timezone=Asia/Manila`.

Proposal fields: `scope`, `budget`, `consent=on`, optional `attachment`.

Success is HTTP 201 (new) or 200 (replayed):

```json
{"reference":"SAP-0123456789","status":"received"}
```

HTTP 400 denotes invalid input; 403 invalid origin/key; 409 an in-flight or conflicting retry; 413 excessive size; 415 invalid content type; 429 quota; 503 an unconfirmed backend operation. Responses disclose no contact data or attachment URL. A timeout or 503 must be retried with the same request ID and unchanged payload.

## Deployment order

1. Commit reviewed source to GitHub and pass CI before hosted changes.
2. Select a dedicated, healthy StarApple Supabase project. Inspect its existing tables, migrations, bucket policies, and functions before applying anything. Do not modify other applications' resources.
3. Apply the checked-in migration using the Supabase connector/approved CLI. It creates the three tables, service-only RPCs, and private bucket. It does not create staff accounts or modify Auth settings.
4. Deploy `submit-inquiry` with all files from its directory. `verify_jwt=false` is deliberate for visitors without a login; the handler separately validates `apikey`. The server credentials come from Supabase's injected environment and are never copied to the website or GitHub.
5. Confirm the new project's published key appears among the function's injected `SUPABASE_PUBLISHABLE_KEYS` (legacy environments can use the injected anon key). Use the modern publishable key for new frontend configuration.
6. Run synthetic end-to-end checks against the real function: meeting, proposal without a file, proposal with a file, identical retry, denied direct record access, and denied anonymous file access. Verify the actual private row/object through the authorized dashboard/connector. Do not use a real recipient's email or send notifications during tests.
7. Set **both** `apiEndpoint` and `supabasePublishableKey` in `public/site-config.js`; rebuild and commit `dist/`. Merge only after the Supabase endpoint is ready. The existing main-branch workflow then deploys Firebase Hosting.
8. Verify both forms on the live Firebase site. Keep the previous endpoint until cutover is confirmed; do not delete old customer records automatically.

The booking verification workflow does not hold Supabase production credentials or apply migrations to production. Backend deployments must use the reviewed GitHub source through the authorized Supabase connector/CLI. This preserves the existing automatic GitHub → Firebase Hosting deployment without introducing broad database credentials into Actions.

The Supabase CLI used to generate the migration/config was pinned to **3.4.0**. Use `--help` before CLI deployment commands: v3 requires explicit remote targeting and consent flags for hosted writes. Do not run `supabase config push` for this feature; no project-wide Auth or API configuration change is needed.

## Staff operation

Open the selected project's Supabase Dashboard → Table Editor → `public.starapple_inquiries`. Filter by `kind` and `status`, newest first.

New meetings have `status=requested`; new proposals have `status=new`. Review the submitted details and contact the requester through the company channel. For a meeting, agree on the time before setting `confirmed`; there is no connected calendar or automated conflict check. Proposal requests may be moved to `reviewing`, `declined`, or `closed`. The database records `updated_at` for changes and contact consent for proposals.

Attachments can be downloaded from the private `starapple-inquiry-files` bucket using the stored `attachment.storagePath`. They are untrusted customer files: the API checks size, extension, MIME, and basic signatures, but does not execute, render, or malware-scan them. Keep downloads private.

## Verification commands

```sh
npm run check
deno check --config supabase/functions/submit-inquiry/deno.json supabase/functions/submit-inquiry/index.ts
```

The GitHub booking workflow additionally runs a disposable PostgreSQL 17 service. Its test bootstrap creates only local test roles and a Storage metadata shim, then applies the real migration and executes SQL lifecycle/permission/quota tests. **Never execute `tests/fixtures/supabase-booking-bootstrap.sql` on a hosted project.** Hosted Supabase already supplies its roles and Storage schema.

All SQL assertion files roll back their synthetic records. Global quota and cleanup tests are for disposable or unused projects only; do not run them against a busy production project. The HTTP tests use injected repositories and real Web Request/FormData parsing, so they never contact production.
