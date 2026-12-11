import { env, exports } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authenticate } from "../src/access.ts";
import { episodeSummary, handleMcp, isFree, REQUEST_BUDGET } from "../src/mcp.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

async function keys() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const sign = (claims: Record<string, unknown>, options: { audience?: string } = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(env.ACCESS_ISSUER!)
      .setAudience(options.audience ?? env.ACCESS_AUDIENCE!)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  return { verify: createLocalJWKSet({ keys: [jwk] }), sign };
}
const withToken = (token: string) =>
  new Request("https://fuyugomori.takuk.me/mcp", {
    method: "POST",
    headers: { "cf-access-jwt-assertion": token },
  });

describe("Access authentication", () => {
  it("accepts an allowed app token and refuses everything else", async () => {
    const { verify, sign } = await keys();
    expect(
      await authenticate(
        withToken(await sign({ type: "app", sub: "synthetic-owner" })),
        env,
        verify,
      ),
    ).toBe("user:synthetic-owner");
    await expect(
      authenticate(withToken(await sign({ type: "app", sub: "someone-else" })), env, verify),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      authenticate(withToken(await sign({ type: "org", sub: "synthetic-owner" })), env, verify),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      authenticate(
        withToken(await sign({ type: "app", sub: "synthetic-owner" }, { audience: "other" })),
        env,
        verify,
      ),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      authenticate(withToken("x"), { ...env, ALLOWED_PRINCIPALS: "[]" }, verify),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("exports only the handler and the Durable Object class", async () => {
    // workerd treats every named export of the entry module as an entrypoint.
    expect(Object.keys(await import("../src/index.ts")).toSorted()).toStrictEqual([
      "Session",
      "default",
    ]);
  });

  it("serves only /mcp on the Custom Domain, behind Access", async () => {
    const worker = exports.default;
    const status = async (url: string, init: RequestInit = {}) =>
      (await worker.fetch(new Request(url, init))).status;
    expect(await status("https://fuyugomori.takuk.me/mcp", { method: "POST" })).toBe(401);
    expect(
      await status("https://fuyugomori.takuk.me/mcp", {
        method: "POST",
        headers: { origin: "https://evil.example.invalid" },
      }),
    ).toBe(403);
    expect(await status("https://fuyugomori.takuk.me/mcp", { method: "PUT" })).toBe(405);
    expect(await status("https://fuyugomori.takuk.me/")).toBe(404);
    expect(await status("https://fuyugomori.example.invalid/mcp", { method: "POST" })).toBe(404);
    const response = await worker.fetch(new Request("https://fuyugomori.takuk.me/"));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: { code: "not_found" } });
  });
});

describe("episodes", () => {
  it("is free only inside a free term", () => {
    const now = 1_800_000_000;
    expect(isFree({ terms: [{ onDemandType: 3, startAt: now - 10, endAt: now + 10 }] }, now)).toBe(
      true,
    );
    expect(isFree({ terms: [{ onDemandType: 3, startAt: now - 20, endAt: now - 10 }] }, now)).toBe(
      false,
    );
    expect(isFree({ terms: [{ onDemandType: 1, startAt: now - 10, endAt: now + 10 }] }, now)).toBe(
      false,
    );
    expect(isFree({ label: { free: true } }, now)).toBe(true);
    expect(isFree({ terms: [], label: { free: true } }, now)).toBe(true);
    expect(
      episodeSummary({ id: "1-2_s1_p3", episode: { number: 3 }, freeEndAt: 1_800_000_000 }),
    ).toMatchObject({ programId: "1-2_s1_p3", number: 3, freeEndAt: "2027-01-15T08:00:00.000Z" });
  });
});

// Synthetic one-time passwords for the fake ABEMA below.
const SYNTHETIC_OTP_1 = "synthetic-1";
const SYNTHETIC_OTP_2 = "synthetic-2";

type Fake = {
  requests: string[];
  loginStatus: number;
  accountStatus: number;
};

/** A fake ABEMA: every outbound fetch from the Worker lands here. */
function fakeAbema(): Fake {
  const fake: Fake = { requests: [], loginStatus: 200, accountStatus: 200 };
  const now = Math.floor(Date.now() / 1000);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    fake.requests.push(`${request.method} ${url.host}${url.pathname}`);
    const auth = request.headers.get("authorization");
    if (url.pathname === "/v1/users") return Response.json({ token: "device-token" });
    if (url.pathname === "/v1/auth/oneTimePassword") {
      const body = await request.json<{ userId: string; password: string }>();
      if (auth !== "bearer device-token" || body.userId !== "owner")
        return new Response(null, { status: 400 });
      return fake.loginStatus === 200
        ? Response.json({ token: "account-token" })
        : new Response(null, { status: fake.loginStatus });
    }
    if (url.pathname === "/v1/search/modules") {
      const query = url.searchParams.get("query")!;
      return Response.json({
        modules: [
          { id: "spot", items: { spot: {} } },
          {
            id: "package",
            items: {
              content: {
                results: [
                  {
                    contentId: "173-10",
                    contentType: 3,
                    contentData: {
                      videoSeries: {
                        title: `${query} restart`,
                        label: { someFree: true },
                        contentLabels: [{ viewingTypeContentLabel: { name: "最新話無料" } }],
                      },
                    },
                  },
                  { contentId: "173-10_s1_p1", contentType: 1, contentData: {} },
                ],
              },
            },
          },
        ],
      });
    }
    const series = /^\/v1\/video\/series\/([^/]+)$/.exec(url.pathname);
    if (series) {
      if (series[1] === "0-0") return new Response(null, { status: 404 });
      return Response.json({
        id: series[1],
        title: `Series ${series[1]}`,
        version: "v1",
        seasons: [{ id: `${series[1]}_s1`, name: "Season 1" }],
      });
    }
    if (/^\/v1\/video\/series\/[^/]+\/programs$/.test(url.pathname)) {
      const seasonId = url.searchParams.get("seasonId");
      return Response.json({
        programs: [
          {
            id: `${seasonId}_p1`,
            episode: { number: 1 },
            terms: [{ onDemandType: 3, startAt: now - 60, endAt: now + 3600 }],
            freeEndAt: now + 3600,
          },
          { id: `${seasonId}_p2`, episode: { number: 2 }, terms: [{ onDemandType: 1 }] },
        ],
      });
    }
    if (url.host === "api.p-c3-e.abema-tv.com") {
      if (auth !== "bearer account-token" || fake.accountStatus !== 200)
        return new Response(null, {
          status: fake.accountStatus === 200 ? 401 : fake.accountStatus,
        });
      if (url.pathname === "/v1/mylist")
        return Response.json({
          mylist: [{ contentId: "173-10", contentType: "CONTENT_TYPE_SERIES" }],
        });
      if (url.pathname === "/v1/video/viewing/histories")
        return Response.json({
          histories: [
            {
              type: 1,
              sourceId: "173-10_s1_p2",
              position: 300,
              lastViewingAtMs: 1_800_000_000_000,
              completed: false,
            },
          ],
          dataSet: {
            vods: [
              {
                id: "173-10_s1_p2",
                title: "#2",
                seriesTitle: "Series",
                seasonName: "Season 1",
                duration: 1440,
              },
            ],
          },
          paging: { next: "cursor-2" },
        });
    }
    return new Response(null, { status: 599 });
  });
  return fake;
}

async function connect(extra: Partial<Env> = {}) {
  const client = new Client({ name: "synthetic-agent", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("https://fuyugomori.takuk.me/mcp"), {
    fetch: async (url, init) =>
      handleMcp(new Request(url, init), { ...env, ...extra }, "user:synthetic-owner"),
  });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: result.isError === true,
      data: JSON.parse((result.content as { text: string }[])[0]!.text),
    };
  };
  return { client, call };
}

describe("MCP tools", () => {
  it("searches and reads series in batches within the request budget", async () => {
    const fake = fakeAbema();
    const { client, call } = await connect();
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name).sort()).toEqual([
        "get_mylist",
        "get_series",
        "get_viewing_history",
        "search_series",
      ]);

      const search = await call("search_series", { queries: ["魔法少女", "探偵"], limit: 3 });
      expect(search.data.results).toEqual([
        {
          query: "魔法少女",
          hits: [
            {
              seriesId: "173-10",
              title: "魔法少女 restart",
              label: { someFree: true },
              contentLabels: ["最新話無料"],
            },
          ],
        },
        expect.objectContaining({ query: "探偵" }),
      ]);

      const read = await call("get_series", { seriesIds: ["173-10", "0-0"] });
      expect(read.data.series[0]).toMatchObject({
        seriesId: "173-10",
        title: "Series 173-10",
        seasons: ["Season 1"],
        episodeCount: 2,
        freeCount: 1,
        episodes: [{ programId: "173-10_s1_p1", number: 1, free: true }],
      });
      expect(read.data.series[1]).toEqual({ seriesId: "0-0", error: "not_found" });

      // Each series takes two requests here, so a large batch stops at the budget.
      const ids = Array.from({ length: REQUEST_BUDGET }, (_, index) => `9-${index}`);
      const before = fake.requests.length;
      const big = await call("get_series", { seriesIds: ids });
      expect(fake.requests.length - before).toBeLessThanOrEqual(REQUEST_BUDGET);
      expect(big.data.series.length + big.data.notRead.length).toBe(ids.length);
      expect(big.data.notRead.length).toBeGreaterThan(0);

      const invalid = await client.callTool({
        name: "get_series",
        arguments: { seriesIds: ["../x"] },
      });
      expect(invalid.isError).toBe(true);
      // The device registers once and is reused.
      expect(fake.requests.filter((request) => request.endsWith("/v1/users"))).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("logs in once per one-time password and asks for a new one when it expires", async () => {
    const fake = fakeAbema();
    const unset = await connect();
    try {
      expect(await unset.call("get_mylist")).toEqual({
        isError: true,
        data: { error: { code: "login_not_configured" } },
      });
    } finally {
      await unset.client.close();
    }

    const { client, call } = await connect({
      ABEMA_USER_ID: "owner",
      ABEMA_ONE_TIME_PASSWORD: SYNTHETIC_OTP_1,
    });
    try {
      expect((await call("get_mylist")).data).toEqual({
        mylist: [{ seriesId: "173-10", contentType: "CONTENT_TYPE_SERIES" }],
      });
      const history = await call("get_viewing_history");
      expect(history.data).toEqual({
        entries: [
          {
            programId: "173-10_s1_p2",
            seriesId: "173-10",
            seriesTitle: "Series",
            season: "Season 1",
            title: "#2",
            positionSeconds: 300,
            durationSeconds: 1440,
            completed: false,
            lastViewedAt: "2027-01-15T08:00:00.000Z",
            free: false,
            freeEndAt: null,
          },
        ],
        next: "cursor-2",
      });
      expect(fake.requests.filter((request) => request.endsWith("/oneTimePassword"))).toHaveLength(
        1,
      );

      fake.accountStatus = 401;
      expect((await call("get_mylist")).data).toEqual({ error: { code: "login_expired" } });
      // The same password is not tried again.
      expect((await call("get_mylist")).data).toEqual({ error: { code: "login_password_used" } });
      expect(fake.requests.filter((request) => request.endsWith("/oneTimePassword"))).toHaveLength(
        1,
      );
    } finally {
      await client.close();
    }

    // A 5xx does not spend the password; a 4xx does.
    fake.accountStatus = 200;
    fake.loginStatus = 503;
    const wrong = await connect({
      ABEMA_USER_ID: "owner",
      ABEMA_ONE_TIME_PASSWORD: SYNTHETIC_OTP_2,
    });
    try {
      expect((await wrong.call("get_mylist")).data).toEqual({
        error: { code: "login_unavailable" },
      });
      fake.loginStatus = 400;
      expect((await wrong.call("get_mylist")).data).toEqual({ error: { code: "login_failed" } });
      expect((await wrong.call("get_mylist")).data).toEqual({
        error: { code: "login_password_used" },
      });
      fake.loginStatus = 200;
      expect((await wrong.call("get_mylist")).data).toEqual({
        error: { code: "login_password_used" },
      });
    } finally {
      await wrong.client.close();
    }
  });

  it("shares one request budget across a JSON-RPC batch", async () => {
    const fake = fakeAbema();
    const ids = Array.from({ length: REQUEST_BUDGET }, (_, index) => `8-${index}`);
    const call = (id: number) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "get_series", arguments: { seriesIds: ids } },
    });
    const initialize = await handleMcp(
      new Request("https://fuyugomori.takuk.me/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "t", version: "1" },
          },
        }),
      }),
      env,
      "user:synthetic-owner",
    );
    const protocol = initialize.headers.get("mcp-protocol-version") ?? "2025-06-18";
    const before = fake.requests.length;
    const response = await handleMcp(
      new Request("https://fuyugomori.takuk.me/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": protocol,
        },
        body: JSON.stringify([call(1), call(2)]),
      }),
      env,
      "user:synthetic-owner",
    );
    // The legacy batch path answers over SSE: one `data:` line per message or batch.
    const replies = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .flatMap((line) => JSON.parse(line.slice(5)) as { id: number } | { id: number }[]);
    expect(replies.map((reply) => reply.id).sort()).toEqual([1, 2]);
    const abemaRequests = fake.requests
      .slice(before)
      .filter((request) => request.includes("/v1/video/series/"));
    expect(abemaRequests.length).toBeLessThanOrEqual(REQUEST_BUDGET);
    expect(abemaRequests.length).toBeGreaterThan(REQUEST_BUDGET / 2);
  });
});
