# ABEMA Check

Collects what the owner's anime records need from ABEMA: which episodes are free
and until when, the owner's my list, and recent viewing history. A Cloudflare
Worker stores the result as one JSON report in Workers KV. The owner's agent
reads it three times a day, updates the records in the owner's notes repository
and tells the owner about free periods that end soon. This Worker never writes
anywhere else.

## Behavior

A cron trigger runs at 07:00, 13:00 and 18:00 JST (`0 22,4,9 * * *` UTC).

1. It checks the location with `GET https://api.abema.io/v1/ip/check?device=android`
   and stops when ABEMA does not allow it. ABEMA serves Japan only.
2. It registers one anonymous device on first use (`POST /v1/users`) and keeps
   the device token in KV. That token does not expire (`exp` 2147483647).
3. With an account token in KV it reads the my list
   (`GET https://api.p-c3-e.abema-tv.com/v1/mylist`) and the viewing history of
   the last 60 days (`GET https://api.p-c3-e.abema-tv.com/v1/video/viewing/histories`,
   20 per page, `?next=` from `paging.next`). Each history entry has `completed`,
   so a partly watched episode is told apart from a finished one.
4. For every series in the my list, in that history, or in the KV key
   `series:extra` (a JSON array of series IDs that the agent maintains), it reads
   the series (`GET https://api.abema.io/v1/video/series/{id}`) and its programs
   one season at a time (`GET .../programs?seriesVersion=&offset=&order=seq&limit=40&seasonId=`;
   without `seasonId` only the first season is returned).
5. It stores the report under `report:latest`.

An episode is free when its `label.free` is true or it has a term with
`onDemandType` 3; that term's `endAt` is when the free period ends. Premium-only
episodes have `onDemandType` 1. These values were compared with the episode
pages on 2026-12-09.

### Running in Japan

The Worker sets `placement.region` to `aws:ap-northeast-1`, so its fetch handler
runs in the Cloudflare data center closest to AWS Tokyo and ABEMA sees a
Japanese address. Placement moves only fetch handlers
([Placement](https://developers.cloudflare.com/workers/configuration/placement/)),
so the cron handler calls the Worker's own fetch handler through the `SELF`
service binding. The Worker has no `workers.dev` URL, preview URL or route.

## Report

`report:latest` holds a JSON object:

| Field | Content |
| --- | --- |
| `generatedAt` | ISO time of the run |
| `region` | `location` and `isAllowed` from the location check |
| `login` | `ok`, `not-configured`, `failed`, `password-already-used` or `expired` |
| `mylist` | series IDs in the my list |
| `histories` | `programId`, `seriesId`, titles, `completed`, `positionSeconds`, `durationSeconds`, `lastViewedAt` |
| `series` | `id`, `title`, `url`, `inMylist`, `freeBenefitTag` and `episodes` (`id`, `number`, `title`, `season`, `episodeGroupId`, `free`, `freeEndsAt`, `onDemandTypes`) |
| `errors` | errors that did not stop the run |

## Login

The ABEMA account has no password: the web signs in with a code sent by email.
The Worker signs in once with the user ID and one-time password that ABEMA's
account management page issues for signing in on another device
(`POST https://api.abema.io/v1/auth/oneTimePassword`), and keeps the account
token in KV under `account:token`.

1. On ABEMA, open the account management page and issue the ID and one-time
   password for another device.
2. In the Cloudflare dashboard, open the `abema-check` Worker, then
   Settings → Variables and Secrets, and add the secrets `ABEMA_USER_ID` and
   `ABEMA_ONE_TIME_PASSWORD`. Adding a secret deploys a new version.
3. The next run logs in. A one-time password is tried only once: the Worker
   stores its SHA-256 and reports `password-already-used` afterwards, so a
   failed or expired password needs a new one.

When ABEMA rejects the stored token, the Worker deletes it and reports
`expired`; issue a new one-time password to log in again. Without a login the
Worker still reports free availability for `series:extra`.

## Terms of use

ABEMA publishes no API. Article 8(3) of the
[terms of use](https://abema.tv/about/terms) forbids reverse engineering, and
Article 8(2) allows ABEMA to suspend an account that breaks the terms. The owner
accepted that risk on 2026-12-09 for these read-only requests. Keep the Worker
read-only and to three runs a day.

## Sources

- The device registration and `applicationKeySecret` follow `_generate_aks`
  and `_get_device_token`, and the one-time password login follows
  `_perform_login`, in yt-dlp 2026.12.6 `yt_dlp/extractor/abematv.py`
  ([PyPI](https://pypi.org/project/yt-dlp/2026.12.6/)).
- The my list and viewing history endpoints and the `next` paging parameter
  are the ones the ABEMA web app called on 2026-12-09.

## Development

See [AGENTS.md](AGENTS.md#development).
