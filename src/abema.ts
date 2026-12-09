// Client for the ABEMA endpoints that the web player uses. ABEMA publishes no
// API; see README.md for the endpoints, their sources and the terms of use.

const API_ORIGIN = "https://api.abema.io";
const USER_API_ORIGIN = "https://api.p-c3-e.abema-tv.com";

// Shared key used to derive applicationKeySecret, from yt-dlp's AbemaTV
// extractor (`_SECRETKEY` in yt_dlp/extractor/abematv.py, yt-dlp 2026.12.6).
const SECRET_KEY =
  "v+Gjs=25Aw5erR!J8ZuvRrCx*rGswhB&qdHd_SYerEWdU&a?3DzN9BRbp5KwY4hEmcj5#fykMjJ=AuWz5GSMY-d@H7DMEh3M@9n2G552Us$$k9cD=3TxwWe86!x#Zyhe";

const encoder = new TextEncoder();

const base64Url = (bytes: ArrayBuffer): string => {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

/**
 * Derives the applicationKeySecret that `POST /v1/users` requires, following
 * `_generate_aks` in yt-dlp's AbemaTV extractor. The value depends on the
 * device ID and on the next full UTC hour.
 */
export const generateApplicationKeySecret = async (
  deviceId: string,
  now: Date = new Date(),
): Promise<string> => {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(SECRET_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const nextHour = (Math.floor(now.getTime() / 1000 / 3600) + 1) * 3600;
  const hour = new Date(nextHour * 1000);

  let digest = await crypto.subtle.sign("HMAC", key, encoder.encode(SECRET_KEY));
  const mixRepeat = async (count: number): Promise<void> => {
    for (let index = 0; index < count; index++) {
      digest = await crypto.subtle.sign("HMAC", key, digest);
    }
  };
  const mixTwist = async (nonce: string): Promise<void> => {
    digest = await crypto.subtle.sign("HMAC", key, encoder.encode(base64Url(digest) + nonce));
  };

  await mixRepeat(hour.getUTCMonth() + 1);
  await mixTwist(deviceId);
  await mixRepeat(hour.getUTCDate() % 5);
  await mixTwist(String(nextHour));
  await mixRepeat(hour.getUTCHours() % 5);
  return base64Url(digest);
};

export class AbemaError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "AbemaError";
    this.status = status;
  }
}

const browserHeaders = {
  origin: "https://abema.tv",
  referer: "https://abema.tv/",
};

const requestJson = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new AbemaError(
      `${init.method ?? "GET"} ${new URL(url).pathname} returned ${response.status}`,
      response.status,
    );
  }
  return response.json<T>();
};

/** Registers a device and returns its token (an anonymous ABEMA user). */
export const registerDevice = async (deviceId: string): Promise<string> => {
  const body = await requestJson<{ token?: string }>(`${API_ORIGIN}/v1/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      deviceId,
      applicationKeySecret: await generateApplicationKeySecret(deviceId),
    }),
  });
  if (!body.token) {
    throw new AbemaError("POST /v1/users returned no token");
  }
  return body.token;
};

/**
 * Logs the device in to an account with the user ID and one-time password
 * that the account management page issues for signing in on another device
 * (yt-dlp `_perform_login`).
 */
export const loginWithOneTimePassword = async (
  deviceToken: string,
  userId: string,
  password: string,
): Promise<string> => {
  const body = await requestJson<{ token?: string }>(`${API_ORIGIN}/v1/auth/oneTimePassword`, {
    method: "POST",
    headers: {
      ...browserHeaders,
      authorization: `bearer ${deviceToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ userId, password }),
  });
  if (!body.token) {
    throw new AbemaError("POST /v1/auth/oneTimePassword returned no token");
  }
  return body.token;
};

export type RegionCheck = { isAllowed?: boolean; location?: string };

export const checkRegion = (): Promise<RegionCheck> =>
  requestJson<RegionCheck>(`${API_ORIGIN}/v1/ip/check?device=android`);

export type Term = { onDemandType?: number; startAt?: number; endAt?: number };

export type Program = {
  id: string;
  episode?: { number?: number; title?: string };
  season?: { id?: string; name?: string };
  label?: { free?: boolean; newest?: boolean };
  freeEndAt?: number;
  endAt?: number;
  terms?: Term[];
  episodeGroupId?: string;
};

export type Series = {
  id: string;
  title: string;
  version: string;
  label?: Record<string, boolean>;
  freeBenefitTag?: string;
  seasons?: { id: string; name?: string; sequence?: number }[];
};

export type MylistEntry = { contentId: string; contentType: string };

export type History = {
  type?: number;
  sourceId: string;
  position?: number;
  lastViewingAtMs?: number;
  completed?: boolean;
};

export type HistoryVod = {
  id: string;
  title?: string;
  seriesTitle?: string;
  seasonName?: string;
  duration?: number;
};

export class AbemaClient {
  readonly #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  private get<T>(origin: string, path: string): Promise<T> {
    return requestJson<T>(`${origin}${path}`, {
      headers: { ...browserHeaders, authorization: `bearer ${this.#token}` },
    });
  }

  series(seriesId: string): Promise<Series> {
    return this.get(API_ORIGIN, `/v1/video/series/${encodeURIComponent(seriesId)}`);
  }

  /** Lists every program of a series, one season at a time. Without `seasonId` only the first season is returned. */
  async programs(series: Series): Promise<Program[]> {
    const pageSize = 40;
    const seasonIds = series.seasons?.length
      ? series.seasons.map((season) => season.id)
      : [undefined];
    const programs: Program[] = [];
    for (const seasonId of seasonIds) {
      for (let offset = 0; ; offset += pageSize) {
        const query = new URLSearchParams({
          seriesVersion: series.version,
          offset: String(offset),
          order: "seq",
          limit: String(pageSize),
        });
        if (seasonId) {
          query.set("seasonId", seasonId);
        }
        const page = await this.get<{ programs?: Program[] }>(
          API_ORIGIN,
          `/v1/video/series/${encodeURIComponent(series.id)}/programs?${query}`,
        );
        const batch = page.programs ?? [];
        programs.push(...batch);
        if (batch.length < pageSize) {
          break;
        }
      }
    }
    return programs;
  }

  async mylist(): Promise<MylistEntry[]> {
    const body = await this.get<{ mylist?: MylistEntry[] }>(USER_API_ORIGIN, "/v1/mylist");
    return body.mylist ?? [];
  }

  /** Reads viewing history, newest first, until `since` (milliseconds) or `maxPages`. */
  async histories(
    since: number,
    maxPages = 25,
  ): Promise<{ histories: History[]; vods: HistoryVod[] }> {
    const histories: History[] = [];
    const vods: HistoryVod[] = [];
    let next: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const query = next ? `?next=${encodeURIComponent(next)}` : "";
      const body = await this.get<{
        histories?: History[] | null;
        dataSet?: { vods?: HistoryVod[] | null };
        paging?: { next?: string };
      }>(USER_API_ORIGIN, `/v1/video/viewing/histories${query}`);
      const batch = body.histories ?? [];
      histories.push(...batch);
      vods.push(...(body.dataSet?.vods ?? []));
      next = body.paging?.next;
      const oldest = batch.at(-1)?.lastViewingAtMs ?? 0;
      if (!next || batch.length === 0 || oldest < since) {
        break;
      }
    }
    return {
      histories: histories.filter((history) => (history.lastViewingAtMs ?? 0) >= since),
      vods,
    };
  }
}

/** `onDemandType` values seen on programs: 3 is free to watch, 1 is Premium only. */
export const ON_DEMAND_FREE = 3;

/** Series ID of a program ID such as `25-175_s2_p7`. */
export const seriesIdOf = (programId: string): string => programId.split("_")[0] ?? programId;
