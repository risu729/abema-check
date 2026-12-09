import {
  AbemaClient,
  AbemaError,
  checkRegion,
  type History,
  loginWithOneTimePassword,
  ON_DEMAND_FREE,
  type Program,
  type RegionCheck,
  registerDevice,
  seriesIdOf,
} from "./abema";

/** KV keys. The report is read by the owner's agent through the Cloudflare API. */
export const keys = {
  deviceId: "device:id",
  deviceToken: "device:token",
  accountToken: "account:token",
  usedPasswordHash: "account:used-password-sha256",
  extraSeries: "series:extra",
  report: "report:latest",
} as const;

const historyWindowDays = 60;

export type LoginStatus = "ok" | "not-configured" | "password-already-used" | "failed" | "expired";

export type EpisodeReport = {
  id: string;
  number: number | null;
  title: string | null;
  season: string | null;
  episodeGroupId: string | null;
  free: boolean;
  /** ISO time the current free period ends, or null when the program is not free. */
  freeEndsAt: string | null;
  onDemandTypes: number[];
};

export type SeriesReport = {
  id: string;
  title: string;
  url: string;
  inMylist: boolean;
  freeBenefitTag: string | null;
  episodes: EpisodeReport[];
};

export type HistoryReport = {
  programId: string;
  seriesId: string;
  seriesTitle: string | null;
  seasonName: string | null;
  title: string | null;
  completed: boolean;
  positionSeconds: number | null;
  durationSeconds: number | null;
  lastViewedAt: string | null;
};

export type Report = {
  generatedAt: string;
  region: { location: string | null; isAllowed: boolean | null };
  login: LoginStatus;
  mylist: string[];
  histories: HistoryReport[];
  series: SeriesReport[];
  errors: string[];
};

const iso = (seconds: number | undefined): string | null =>
  seconds ? new Date(seconds * 1000).toISOString() : null;

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const sha256 = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

export const toEpisodeReport = (program: Program): EpisodeReport => {
  const freeTerm = program.terms?.find((term) => term.onDemandType === ON_DEMAND_FREE);
  const free = program.label?.free === true || freeTerm !== undefined;
  return {
    id: program.id,
    number: program.episode?.number ?? null,
    title: program.episode?.title ?? null,
    season: program.season?.name ?? null,
    episodeGroupId: program.episodeGroupId ?? null,
    free,
    freeEndsAt: free ? iso(freeTerm?.endAt ?? program.freeEndAt) : null,
    onDemandTypes: (program.terms ?? []).flatMap((term) =>
      term.onDemandType === undefined ? [] : [term.onDemandType],
    ),
  };
};

const deviceToken = async (kv: KVNamespace): Promise<string> => {
  const stored = await kv.get(keys.deviceToken);
  if (stored) {
    return stored;
  }
  const deviceId = crypto.randomUUID();
  const token = await registerDevice(deviceId);
  await kv.put(keys.deviceId, deviceId);
  await kv.put(keys.deviceToken, token);
  return token;
};

/**
 * Returns the account token, logging in once with the one-time password from
 * the Worker secrets when no token is stored. A one-time password is used at
 * most once, so a stale secret does not cause repeated failed logins.
 */
const accountToken = async (
  env: Env,
  device: string,
): Promise<{ token?: string; status: LoginStatus }> => {
  const stored = await env.STATE.get(keys.accountToken);
  if (stored) {
    return { token: stored, status: "ok" };
  }
  if (!env.ABEMA_USER_ID || !env.ABEMA_ONE_TIME_PASSWORD) {
    return { status: "not-configured" };
  }
  const passwordHash = await sha256(env.ABEMA_ONE_TIME_PASSWORD);
  if ((await env.STATE.get(keys.usedPasswordHash)) === passwordHash) {
    return { status: "password-already-used" };
  }
  await env.STATE.put(keys.usedPasswordHash, passwordHash);
  try {
    const token = await loginWithOneTimePassword(
      device,
      env.ABEMA_USER_ID,
      env.ABEMA_ONE_TIME_PASSWORD,
    );
    await env.STATE.put(keys.accountToken, token);
    return { token, status: "ok" };
  } catch (error) {
    console.error("ABEMA login failed", describeError(error));
    return { status: "failed" };
  }
};

const toHistoryReport = (
  history: History,
  vods: Map<
    string,
    { title?: string; seriesTitle?: string; seasonName?: string; duration?: number }
  >,
): HistoryReport => {
  const vod = vods.get(history.sourceId);
  return {
    programId: history.sourceId,
    seriesId: seriesIdOf(history.sourceId),
    seriesTitle: vod?.seriesTitle ?? null,
    seasonName: vod?.seasonName ?? null,
    title: vod?.title ?? null,
    completed: history.completed === true,
    positionSeconds: history.position ?? null,
    durationSeconds: vod?.duration ?? null,
    lastViewedAt: history.lastViewingAtMs ? new Date(history.lastViewingAtMs).toISOString() : null,
  };
};

export const collect = async (env: Env, now = new Date()): Promise<Report> => {
  const errors: string[] = [];
  const region: RegionCheck = await checkRegion().catch((error: unknown) => {
    errors.push(`region check: ${describeError(error)}`);
    return {};
  });
  if (region.isAllowed === false) {
    throw new AbemaError(`ABEMA does not allow this location (${region.location ?? "unknown"})`);
  }

  const device = await deviceToken(env.STATE);
  const login = await accountToken(env, device);
  let loginStatus = login.status;

  let mylist: string[] = [];
  let histories: HistoryReport[] = [];
  if (login.token) {
    const account = new AbemaClient(login.token);
    try {
      mylist = (await account.mylist())
        .filter((entry) => entry.contentType === "CONTENT_TYPE_SERIES")
        .map((entry) => entry.contentId);
      const since = now.getTime() - historyWindowDays * 24 * 60 * 60 * 1000;
      const { histories: raw, vods } = await account.histories(since);
      const vodById = new Map(vods.map((vod) => [vod.id, vod]));
      histories = raw.map((history) => toHistoryReport(history, vodById));
    } catch (error) {
      if (error instanceof AbemaError && (error.status === 401 || error.status === 403)) {
        await env.STATE.delete(keys.accountToken);
        loginStatus = "expired";
      }
      errors.push(`account: ${describeError(error)}`);
    }
  }

  const extra = (await env.STATE.get<string[]>(keys.extraSeries, "json")) ?? [];
  const seriesIds = [
    ...new Set([...mylist, ...histories.map((history) => history.seriesId), ...extra]),
  ];
  const catalog = new AbemaClient(device);
  const series: SeriesReport[] = [];
  for (const id of seriesIds) {
    try {
      const info = await catalog.series(id);
      const programs = await catalog.programs(info);
      series.push({
        id,
        title: info.title,
        url: `https://abema.tv/video/title/${id}`,
        inMylist: mylist.includes(id),
        freeBenefitTag: info.freeBenefitTag ?? null,
        episodes: programs.map(toEpisodeReport),
      });
    } catch (error) {
      errors.push(`series ${id}: ${describeError(error)}`);
    }
  }

  return {
    generatedAt: now.toISOString(),
    region: { location: region.location ?? null, isAllowed: region.isAllowed ?? null },
    login: loginStatus,
    mylist,
    histories,
    series,
    errors,
  };
};
