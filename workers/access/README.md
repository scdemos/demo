# Demo access worker

Gives people access to the scdemos demo site. Replaces the n8n "BBirrd Demo Access Request" workflow.

The sign-up app is `tools/access/access.html`, opened from da.live
(`https://da.live/app/scdemos/demo/tools/access/access`), linked from the demo docs nav (**Get demo access**).
The person signs in with their Adobe account and enters their GitHub username.

## Routes (`demo.bbird.live/access/*`)

| Route | Body | Result |
|---|---|---|
| `POST /access/whoami` | | `{ email, name }` of the signed-in user |
| `POST /access/request` | `{ githubUser }` | `{ email, steps: [{ step, ok, … }] }` |
| `POST /access/status` | `{ githubUser }` | `{ github: "active" \| "pending" \| "none" }`, read only: has the GitHub user accepted the invitation |

Every call needs the caller's own Adobe IMS token (`Authorization: Bearer …`, the DA SDK session).
The worker validates it with IMS and takes the email and name from the profile, never from the request.
Only emails on `ALLOWED_EMAIL_DOMAINS` (`adobe.com`, as in CloneIt) may call; anyone else gets `403 user_not_allowed`.

## Use it from another app

Another app can sign people up with the person's own IMS token, the same way the access page does. How, and
how to let a new app in: [`workers/API.md`](../API.md).

## What `/request` does

1. **GitHub:** checks the user exists and adds them to `GITHUB_TEAM` (`sc-team`, the demo's GitHub group) in `GITHUB_ORG` (`scdemos`).
   People who aren't in the org yet get an invitation email (`state: pending`).
2. **Admin Console** (User Management API, `ADMIN_ORG_ID` = CAS Hub): creates the user as a Federated ID
   (kept if it exists) and adds them to `ADMIN_GROUP` (`da-demosite-authors`). That group has read on
   `CONFIG` and `/demo/+**` in the DA permissions sheet (`da.live/config#/scdemos/`). Write on the demo site is
   kept for `da-demosite-admins`: everyone else works in their own demo, made with CloneIt.

Each step is reported; one failing doesn't stop the other, and submitting again is safe.

CloneIt then gives each demo's requester write on `/<site>/CONFIG` and `/<site>/**`.

## Setup

Merging to `main` deploys the worker (`.github/workflows/deploy-access.yaml`). The workflow also sets the
worker's secrets in Cloudflare from these **GitHub repository secrets** (Settings › Secrets and variables › Actions):

| Repository secret | Worker secret | What |
|---|---|---|
| `UMAPI_CLIENT_ID` | `UMAPI_CLIENT_ID` | Client ID of the Developer Console project in CAS Hub with the User Management API (OAuth server-to-server) |
| `UMAPI_CLIENT_SECRET` | `UMAPI_CLIENT_SECRET` | Its client secret |
| `ACCESS_GITHUB_TEAM_TOKEN` | `GITHUB_TEAM_TOKEN` | Fine-grained token, resource owner scdemos, organization permission Members: Read and write (or classic `admin:org`) |

The existing `CLOUDFLARE_API_TOKEN` secret deploys it. After changing a secret, run the workflow again
(Actions › Deploy Access Worker › Run workflow).

## Tests

```bash
cd workers/access && npm install && npm test
```
