# Cognito sign-in and ownership plan

Prepared 2026-12-28. **Phases 1 and 2 are live in dev since 2026-12-28, with sign-in required.** Expands §2.8 of [aws-architecture-plan.md](aws-architecture-plan.md).

## Why now

The API has no authentication yet, and album responses include active share tokens.

Phase 1 adds sign-in at the gateway. Phase 2 adds a private library per user and the admin's user management. Both ship together.

## Sign-in experience

1. The user enters their email address. There are no passwords.
2. Cognito sends a one-time code to it.
3. The user enters the code and is signed in.

There is no public sign-up. One admin exists from the start and adds people by email. A new person confirms their address once, through a link AWS emails them, before their first sign-in.

## Target

```
Browser (SPA) ── one-time code, PKCE ──▶ Cognito managed login
     │ ◀──────── access token (1 h), refresh token ──┘
     │
     ├─ /api/*         Bearer token ─▶ API Gateway JWT authorizer ─▶ Lambda: ownership check
     ├─ /api/shared/*  no token     ─▶ API Gateway (public route)  ─▶ Lambda: share token check, as today
     └─ media          signed CloudFront/S3 URLs, unchanged
```

## Decisions

| Topic | Choice | Reason |
| --- | --- | --- |
| Sign-in | Cognito's built-in **email one-time codes** (`EMAIL_OTP`). No phone or SMS | No custom code generation, storage or checking; no SMS cost or approval |
| Accounts | **Admin adds every user**; no public sign-up | Every account can store media at your cost |
| Identifier | **Email is the username** (`username_attributes = ["email"]`) | One identifier per person. **Cannot be changed after the pool is created**: adding phone sign-in later means a new pool |
| Email delivery | **Amazon SES, staying in the sandbox** | Adding a user also registers their address with SES, so no production access is needed |
| Admin role | Cognito group `admin`, sent in the access token | The API checks it; hiding the button is not enough |
| Sign-in UI | Cognito managed login, authorization code + PKCE, public client (no secret) | No password screens to build or secure |
| Login domain | `auth.your-task.dev`, next to the original Cognito prefix domain | Passkeys are tied to the domain, so it must not change once people have registered them |
| Plan tier | Essentials | Needed for managed login and email codes; free up to 10,000 direct-sign-in users a month |
| API credential | **Access token**, not ID token | Meant for APIs. The gateway requires scope `openid`, which ID tokens do not carry |
| Enforcement | **API Gateway validates tokens.** No Spring Security | A small Terraform change, and strangers are rejected before Lambda runs. In Phase 2 the API reads the user from the already validated token |
| Owner id | Token `sub` | Stable, unlike email |
| Who manages what | Everyone manages only their own albums. **Admins see and manage everyone's**, including Recently Deleted; what an admin deletes stays with its owner. Editor presets stay personal | Requested 2026-12-28 |
| Another user's album, for a non-admin | 404, not 403 | Does not reveal that the album exists |
| Frontend library | `oidc-client-ts` only | Standard OIDC; far smaller than Amplify. `api.js` needs the token outside React, so a React wrapper adds nothing |
| Token storage | `localStorage`, renewed on demand; refresh token 7 days, rotated | Per-tab storage would mean a new emailed code for many new tabs, against a limit of 200 emails a day. An injected script could read it, so keep third-party scripts out |

## Phase 1: close the API

### Terraform

- New stack `infrastructure/stacks/cognito/1.0.0`:
  - User pool: `username_attributes = ["email"]`, case-insensitive, `allow_admin_create_user_only = true`, admin-only account recovery, deletion protection. **MFA off:** Cognito does not offer one-time-code sign-in to users with MFA. `PASSWORD` stays in the allowed factors next to `EMAIL_OTP` because Cognito is expected to require it; no user has a password.
  - At the first sign-in, also check what an address that is not confirmed yet sees.
  - `admin` group and the first admin user. The admin's email is a Terraform variable supplied outside git, because **this repository is public**.
  - Amazon SES in `eu-north-1`, the same Region as the pool: domain identity with DKIM records in Route 53 as the sender, plus an email identity for the first admin. Sandbox status and confirmed addresses are per Region. Cognito's default sender cannot send sign-in codes.
  - Prefix domain with managed login version 2 and a branding style.
  - App client: code flow only, `ALLOW_USER_AUTH`, scopes `openid email`, no secret, token revocation on, user-existence errors hidden, refresh rotation with a 60-second grace period.
  - Callback `/auth/callback` and logout `/` for the apex, `www` and `http://localhost:5173`.
  - Outputs: issuer, client id, login domain.
- `modules/api_gateway_http`: optional JWT authorizer (issuer, client id as audience) and per-route auth.
- `stacks/backend`: new `public_paths` on each function. **Every route needs a token unless listed**, so a new route is never public by accident.
- `environments/dev`: add `/api/shared` to `http_router`, then mark `/api/shared` and `/actuator` public. The more specific shared route wins over `/api/{proxy+}`.
- `prod` gets the same module when it has a frontend and domain.

CORS already allows the `Authorization` header. The authorizer rejects preflights on `ANY` routes with 401, so protected paths also get `OPTIONS` routes without a token. They are answered from a public path.

### Email in the SES sandbox

- SES delivers only to confirmed addresses. **An address cannot be approved silently:** registering it makes AWS send a confirmation link, valid for 24 hours, that the person must click.
- Limits: 200 emails a day and 1 per second for the account in this Region. Each sign-in uses one, so this suits a small group.
- Moving to production access later removes the confirmation step and raises the limits. It needs no redesign.

### Frontend

- `main.jsx`: auth provider. `App.jsx`: require sign-in for everything except `/share/:token`; add `/auth/callback`, the user's email and Sign out. Sign-out needs Cognito's own `/logout?client_id&logout_uri` URL.
- `api.js`: attach the token in `apiFetch`, **only for relative `/api/` URLs**. `downloadArchive.js` passes signed CloudFront/S3 URLs through the same function, and those must never receive the token.
- `uploads.js`: the multipart fallback uses its own XHR and needs the header; the presigned PUT must not have it.
- Renew the token before it expires. On a 401, renew once and retry, then send the user to sign in and back to the same page.
- `deploy-frontend.yml`: reads `COGNITO_AUTHORITY`, `COGNITO_CLIENT_ID`, `COGNITO_PASSKEY_CLIENT_ID` and `COGNITO_LOGIN_URL` from the GitHub `dev` environment variables (public values). When unset, sign-in is off, as in local development.

### Rollout

Infrastructure is applied **twice**: before the merge and after it. The API keeps working in between.

1. **First apply, before merging.** Put `admin_email = "…"` in `infrastructure/environments/dev/admin.auto.tfvars` (ignored by git). Run `terraform apply -var require_sign_in=false`. The admin clicks the AWS confirmation link within 24 hours.
   - If SES already has the domain or the admin's address in `eu-north-1`, import it first.
   - Copy `terraform output cognito` into the GitHub `dev` environment variables.
2. **Merge**, which deploys backend and frontend. The site asks for sign-in; the API still accepts everyone and uses the single existing library (`PHOTO_ALBUM_AUTH_MODE=local`). The People page answers 403 in this step.
3. Confirm sign-in, upload, edit and download work.
4. **Second apply:** `terraform apply` without the override. The gateway now requires a token and the API switches to `gateway` mode. For a few seconds, requests may fail while the two change.
5. Revoke every existing share link and issue new ones, since the tokens were publicly readable. Media URLs already handed out expire within 6 hours.
6. Add people.

**Rollback:** `terraform apply -var require_sign_in=false`. This reopens the API, and everyone sees the admin's library. Other people's albums stay stored but hidden.

**Done when** owner routes return 401 without a token, a new share link opens in a private window, and all existing features work signed in.

## Phase 2: per-user ownership

### Backend

- Read `sub` and `cognito:groups` from the claims API Gateway validated and passes in the Lambda event (`requestContext.authorizer.jwt.claims`), never from a header. A non-public request without claims is refused.
- The Lambda must stay reachable only through API Gateway, since it trusts those claims.
- `PHOTO_ALBUM_AUTH_MODE=gateway|local`. `local` uses the fixed owner `default`. When unset, Lambda uses `gateway`, so a missing setting closes the API instead of opening it.
- `AlbumRepository`: pass the owner explicitly to `findAll`, `create`, and the trash and preference methods; add `ownerOf(albumId)`. The owner is already stored in the album's `gsi1pk`, so **there is no schema change**.
- One interceptor on `/api/albums/{albumId}/**` checks ownership, so new album routes are covered by default. Some handlers (rename, delete) go straight to the repository, so checking only in `requireAlbum` would miss them.
- Two routes take album ids in the body and need explicit checks: `transfer` (destination) and `from-selection` (every source).
- The worker is unchanged. It has no user, and its context does not scan web configuration.
- `SpaController`: add `/auth/callback`. `OAS.yaml`: bearer scheme, with shared routes marked public.

### Admin: manage users

- "People" screen, shown only to admins: list users, add by email, resend confirmation, disable, enable, remove.
- `/api/admin/users`, restricted to the `admin` group. It calls Cognito's `ListUsers`, `AdminCreateUser`, `AdminDisableUser`, `AdminEnableUser`, `AdminDeleteUser` and `AdminUserGlobalSignOut`.
- **Adding a user does two things:** creates the Cognito user without a password, with the email marked verified and Cognito's own invitation suppressed, then registers the address with SES (`CreateEmailIdentity`), which sends the AWS confirmation email. This order means a duplicate never triggers an email. If SES fails, the new user is deleted.
- Each user shows **Waiting for confirmation** **Link expired** or **Ready**, read from SES. Nobody can receive a code until they are Ready.
- **Resend confirmation** deletes and re-creates the pending SES identity. Never do this to a confirmed one.
- The app cannot email someone before they confirm, and the AWS email does not mention this app. After adding, show the admin a short message to copy: expect an email from Amazon Web Services, click its link, then sign in at the site address.
- **Removing a user** also deletes their SES identity. Never delete the sending domain, the admin's identity, or an address the app did not register (tag the ones it creates).
- The address is trimmed and lower-cased, and shown again after adding: a typo could give a stranger access.
- Reject an email that is already in use. If it is already confirmed in SES, reuse it. An admin cannot disable or remove their own account.
- Disabling blocks new sign-ins and renewals, but an access token already issued lasts up to 1 hour. Shorten its lifetime if that is too long.
- A user who still has albums, deleted ones included, **cannot be removed**, because the albums would be left without an owner. Delete the albums first or turn off their access instead.
- IAM: the API Lambda has its own role with these permissions, limited to this pool, plus SES create, read, tag and delete on identities, with an explicit deny on deleting the sending domain and the first admin's address. The worker does not get them.

### Existing data

**No migration.** The library from before accounts existed keeps the owner `default`, and `PHOTO_ALBUM_DEFAULT_LIBRARY_USER_ID` (the first admin's `sub`, set by Terraform) maps that admin to it. Everyone else's owner key is their own `sub`. If `admin_email` changes, the library follows the new admin.

**Done when** two test users cannot list, read, change, copy from or move into each other's albums, trash or presets.

## Phase 3: later options

Open sign-up (with storage quotas), Google sign-in, account deletion, a content security policy, recipient-only shares.

## Tests

- **Isolation:** user B, unless an admin, gets 404 on every `/api/albums/{albumId}` route of user A. Enumerate routes from Spring's mappings so new ones are included automatically.
- **Claims:** an owner route called without gateway claims is refused, even with an `Authorization` header.
- **Admin:** a normal user gets 403 on every `/api/admin` route; duplicates and self-removal are rejected; a failed SES step leaves no account; resend and remove never touch the sending domain.
- **Repository contract:** owner scoping, run against memory and LocalStack.
- **Lambda:** authenticated, unauthenticated and shared requests through `StreamLambdaHandlerTests`. This proves the claims are readable through the Lambda adapter.
- **Frontend:** the token goes to `/api/` and never to an absolute URL; one renewal on 401.

LocalStack's free edition has no Cognito, so automated tests supply the gateway's claims in the event.

## Risks

| Risk | Handling |
| --- | --- |
| New user misses the AWS email, or its link expires | Status and Resend on the People screen; the admin tells them to expect it and check spam |
| 200 emails a day used up, so codes stop arriving | Refresh tokens keep sign-ins infrequent; alarm on SES send volume; request production access as the group grows |
| Whoever controls the mailbox can sign in | Inherent to emailed codes. Use a strongly protected mailbox for the admin; passkeys are available, but email codes remain a fallback for everyone |
| Email outage locks everyone out | Keep AWS console access as the fallback; consider a second admin |
| Browsers cannot read the gateway's own 401 | Checked live: it carries the CORS headers |
| `<img>` tags cannot send a token | No effect on AWS, where media URLs are signed. Cognito mode with in-memory storage is unsupported |
| Frontend and backend deploy separately on push to `main` | The backend stays in `local` mode until the second apply, so either order works |
| Extra DynamoDB read per album request for ownership | One small key lookup; acceptable |
