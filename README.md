# fuyugomori

An unofficial, read-only MCP server for ABEMA. It answers each tool call by
calling the endpoints that the ABEMA web player uses, so the owner's agent can
see which episodes are free and until when, the owner's My List and viewing
history. It keeps no report and runs no schedule; the agent decides what to
record.

One Cloudflare Worker serves `https://fuyugomori.takuk.me/mcp` (MCP Streamable
HTTP, stateless) behind Cloudflare Access. It answers current-protocol requests
with JSON and 2025-era requests with SSE when the client accepts it, as the MCP
SDK's stateless fallback does. It has no `workers.dev` URL, preview URL or other
path.

## Tools

| Tool | Input | Returns | ABEMA requests |
| --- | --- | --- | --- |
| `search_series` | `queries` (titles), `limit` (1–20, default 5) | per query: series ID, title, `label` (`free` = every episode free, `someFree`), badges such as 全話無料 | one per query |
| `get_series` | `seriesIds`, `episodes` (`free` default, `all`, `none`) | title, seasons, episode count, free count, episodes with `free`, `freeEndAt`, `endAt` | one, plus one per season and 40 episodes |
| `get_mylist` | none | series IDs in the owner's My List | one |
| `get_viewing_history` | `next` (optional) | 20 entries, newest first, with position, duration, `completed`, and `next` | one |

`search_series` and `get_series` take many titles or IDs per call. One HTTP
request to the Worker sends at most 40 requests to ABEMA (`REQUEST_BUDGET` in
[`src/mcp.ts`](src/mcp.ts)), shared by every tool call in it including a
JSON-RPC batch, within the 50 subrequests that Workers Free allows per
invocation, and at most four at a time. What does not fit comes back in
`notSearched` or `notRead`, for the next call. A series whose episode list runs
out of budget part way comes back with `complete: false`.

An episode is free when it has a term with `onDemandType` 3 that covers the
current time, or, without terms, when its `label.free` is true. Premium-only
episodes have `onDemandType` 1. These values were compared with the episode
pages on 2026-12-09. A viewing history entry means the episode was opened, not
that it was finished.

## Running in Japan

ABEMA serves Japan only. The Worker sets `placement.region` to
`aws:ap-northeast-1`, so its fetch handler runs in the Cloudflare data center
closest to AWS Tokyo; on 2026-12-09 that was NRT, and ABEMA's
`GET https://api.abema.io/v1/ip/check?device=android` answered `JP`. Placement
moves only fetch handlers
([Placement](https://developers.cloudflare.com/workers/configuration/placement/)),
so every ABEMA request is made from the fetch handler. The `Session` Durable
Object only stores values and makes no request.

## Session

The `Session` Durable Object (SQLite storage, one instance) keeps:

- the anonymous device: on first use the Worker registers a device
  (`POST https://api.abema.io/v1/users`) and keeps its token, which does not
  expire (`exp` 2147483647). `search_series` and `get_series` use it.
- the account token for `get_mylist` and `get_viewing_history`, and the
  SHA-256 of the last one-time password tried.

A Durable Object rather than Workers KV, because KV is eventually consistent:
a one-time password marked as used in one location could be tried again from
another within a minute.

## Login

The ABEMA account has no password: the web signs in with a code sent by email.
The Worker signs in with the user ID and one-time password that ABEMA's account
management page issues for signing in on another device
(`POST https://api.abema.io/v1/auth/oneTimePassword`).

1. Choose the one-time password (ABEMA takes a string of 6 to 10 characters)
   and keep it in the password manager. The user ID is on ABEMA's account
   management page.
2. In GitHub, set the `production` environment secrets `ABEMA_USER_ID` and
   `ABEMA_ONE_TIME_PASSWORD`. Do not add them in the Cloudflare dashboard: a
   dashboard change makes the next CI deploy fail (see
   [AGENTS.md](AGENTS.md#deployment)).
3. Run the `Worker Deploy` workflow by hand and wait for it to finish. It
   uploads the secrets that are set with the new version; an unset secret keeps
   the Worker's current value.
4. On ABEMA, open the account management page, choose to issue a one-time
   password and enter the same string. It is valid for 10 minutes.
5. Within those 10 minutes, call an account tool: it logs in and stores the
   token in the `Session` Durable Object. Each one-time password is spent once
   ABEMA answers the login with a 4xx; a 5xx or network error leaves it for
   the next call.

Account tools answer these errors. All but `login_unavailable` need a new
one-time password (steps 1 to 5):

| Code | Meaning |
| --- | --- |
| `login_not_configured` | the secrets are not set |
| `login_unavailable` | ABEMA could not be reached for the login; try again later |
| `login_failed` | ABEMA refused the one-time password |
| `login_expired` | ABEMA answered 401 with the stored token, which is now deleted |
| `login_password_used` | the secret holds a one-time password already spent |

A 403 keeps the stored token, since ABEMA's region block also answers 403.

## Access

Cloudflare Access covers the whole host with the owner policy, and the Worker
verifies the Access JWT (`Cf-Access-Jwt-Assertion`: issuer, audience, RS256,
`type: "app"`) against `ACCESS_ISSUER`, `ACCESS_AUDIENCE` and the principal
allowlist `ALLOWED_PRINCIPALS` (a JSON array such as `["user:<sub>"]`). Until
those are set, `/mcp` answers 503. The Access application and the deploy token
are managed in [risu729/infra](https://github.com/risu729/infra)
(`docs/fuyugomori-activation.md`).

## Terms of use

ABEMA publishes no API. Article 8(3) of the
[terms of use](https://abema.tv/about/terms) forbids reverse engineering, and
Article 8(2) allows ABEMA to suspend an account that breaks the terms. The owner
accepted that risk on 2026-12-09 for these read-only requests. Keep the server
read-only, keep the request budget and concurrency limit, and call it only when
the owner's agent needs the data.

## Sources

- The device registration and `applicationKeySecret` follow `_generate_aks`
  and `_get_device_token`, and the one-time password login follows
  `_perform_login`, in yt-dlp 2026.12.6 `yt_dlp/extractor/abematv.py`
  ([PyPI](https://pypi.org/project/yt-dlp/2026.12.6/)).
- The search (`GET https://api.p-c3-e.abema-tv.com/v1/search/modules`), My List
  and viewing history endpoints and their parameters are the ones the ABEMA web
  app called on 2026-12-09. Search works with the anonymous device token.

## Development

See [AGENTS.md](AGENTS.md#development).
