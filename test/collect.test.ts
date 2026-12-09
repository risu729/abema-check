import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { collect, keys, toEpisodeReport } from "../src/collect";

type Route = (url: URL, init?: RequestInit) => Response | undefined;

const mockAbema = (route: Route): string[] => {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    const response = route(url, init);
    if (!response) {
      return new Response("not found", { status: 404 });
    }
    return response;
  });
  return calls;
};

const baseRoutes: Route = (url) => {
  switch (url.pathname) {
    case "/v1/ip/check":
      return Response.json({ isAllowed: true, location: "JP" });
    case "/v1/users":
      return Response.json({ token: "device-token" });
    case "/v1/auth/oneTimePassword":
      return Response.json({ token: "account-token" });
    case "/v1/mylist":
      return Response.json({ mylist: [{ contentId: "1-2", contentType: "CONTENT_TYPE_SERIES" }] });
    case "/v1/video/viewing/histories":
      return Response.json({
        histories: [
          {
            sourceId: "3-4_s1_p2",
            completed: false,
            position: 300,
            lastViewingAtMs: Date.UTC(2026, 11, 8),
          },
        ],
        dataSet: {
          vods: [{ id: "3-4_s1_p2", title: "第2話", seriesTitle: "Other", duration: 1420 }],
        },
        paging: {},
      });
    case "/v1/video/series/1-2":
    case "/v1/video/series/3-4":
      return Response.json({
        id: url.pathname.split("/").at(-1),
        title: "Title",
        version: "1",
        seasons: [],
      });
    case "/v1/video/series/1-2/programs":
    case "/v1/video/series/3-4/programs":
      return Response.json({
        programs: [
          { id: "x_s1_p1", label: { free: true }, terms: [{ onDemandType: 3, endAt: 1830265200 }] },
          { id: "x_s1_p2", label: {}, terms: [{ onDemandType: 1, endAt: 1830265200 }] },
        ],
      });
    default:
      return undefined;
  }
};

beforeEach(async () => {
  for (const key of Object.values(keys)) {
    await env.STATE.delete(key);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("toEpisodeReport", () => {
  it("reports the end of a free term", () => {
    expect(
      toEpisodeReport({
        id: "25-175_s2_p2",
        episode: { number: 2 },
        label: { free: true },
        terms: [{ onDemandType: 3, endAt: 1796898600 }],
      }),
    ).toMatchObject({ free: true, freeEndsAt: "2026-12-10T10:30:00.000Z", number: 2 });
  });

  it("reports Premium programs as not free", () => {
    expect(
      toEpisodeReport({
        id: "25-175_s2_p8",
        label: {},
        terms: [{ onDemandType: 1, endAt: 1796875200 }],
      }),
    ).toMatchObject({ free: false, freeEndsAt: null, onDemandTypes: [1] });
  });
});

describe("collect", () => {
  it("collects free status without an account", async () => {
    const calls = mockAbema(baseRoutes);

    const report = await collect(env, new Date(Date.UTC(2026, 11, 9)));

    expect(report.login).toBe("not-configured");
    expect(report.series).toStrictEqual([]);
    expect(calls).not.toContain("GET /v1/mylist");
  });

  it("logs in once and reports my list, history and their series", async () => {
    const calls = mockAbema(baseRoutes);
    const configured = { ...env, ABEMA_USER_ID: "user", ABEMA_ONE_TIME_PASSWORD: "otp" };

    const report = await collect(configured, new Date(Date.UTC(2026, 11, 9)));

    expect(report.login).toBe("ok");
    expect(report.mylist).toStrictEqual(["1-2"]);
    expect(report.histories).toMatchObject([
      { seriesId: "3-4", completed: false, positionSeconds: 300 },
    ]);
    expect(report.series.map((series) => [series.id, series.inMylist])).toStrictEqual([
      ["1-2", true],
      ["3-4", false],
    ]);
    expect(report.series[0]?.episodes.map((episode) => episode.free)).toStrictEqual([true, false]);
    await expect(env.STATE.get(keys.accountToken)).resolves.toBe("account-token");

    await collect(configured, new Date(Date.UTC(2026, 11, 9)));
    expect(calls.filter((call) => call === "POST /v1/auth/oneTimePassword")).toHaveLength(1);
  });

  it("does not reuse a one-time password after a failed login", async () => {
    const calls = mockAbema((url, init) =>
      url.pathname === "/v1/auth/oneTimePassword"
        ? new Response("bad", { status: 400 })
        : baseRoutes(url, init),
    );
    const configured = { ...env, ABEMA_USER_ID: "user", ABEMA_ONE_TIME_PASSWORD: "otp" };

    await expect(collect(configured)).resolves.toMatchObject({ login: "failed" });
    await expect(collect(configured)).resolves.toMatchObject({ login: "password-already-used" });
    expect(calls.filter((call) => call === "POST /v1/auth/oneTimePassword")).toHaveLength(1);
  });

  it("stops outside Japan", async () => {
    mockAbema((url, init) =>
      url.pathname === "/v1/ip/check"
        ? Response.json({ isAllowed: false, location: "US" })
        : baseRoutes(url, init),
    );

    await expect(collect(env)).rejects.toThrow("does not allow this location (US)");
  });
});
