import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AbemaClient,
  BudgetExceeded,
  Limiter,
  generateApplicationKeySecret,
  seriesIdOf,
  type Series,
} from "../src/abema.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("generateApplicationKeySecret", () => {
  // Expected values come from `_generate_aks` in yt-dlp 2026.12.6
  // (yt_dlp/extractor/abematv.py) with the same device ID and time.
  it.each([
    [1796821854, "r5wKV5PeeT_F2k8zVwk3VPiAK0VXcPsy53O0ajeFPXY"],
    [1767225599, "GnjfJBzyrKsIqTjx4uuy9gre0IVRU3Cc7bFW8FkuC0Y"],
  ])("matches yt-dlp at %i", async (seconds, expected) => {
    await expect(
      generateApplicationKeySecret(
        "00000000-0000-4000-8000-000000000000",
        new Date(seconds * 1000),
      ),
    ).resolves.toBe(expected);
  });
});

describe("AbemaClient.programs", () => {
  it("reads every season and page", async () => {
    const requested: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requested.push(`${url.searchParams.get("seasonId")}@${url.searchParams.get("offset")}`);
      const season = url.searchParams.get("seasonId");
      const offset = Number(url.searchParams.get("offset"));
      const count = season === "1-2_s1" && offset === 0 ? 40 : season === "1-2_s1" ? 2 : 1;
      return Response.json({
        programs: Array.from({ length: count }, (_, index) => ({
          id: `${season}_p${offset + index + 1}`,
        })),
      });
    });
    const series: Series = {
      id: "1-2",
      title: "Example",
      version: "7",
      seasons: [{ id: "1-2_s1" }, { id: "1-2_s2" }],
    };

    const { programs, complete } = await new AbemaClient("token").programs(series);

    expect(programs).toHaveLength(43);
    expect(complete).toBe(true);
    expect(requested).toStrictEqual(["1-2_s1@0", "1-2_s1@40", "1-2_s2@0"]);
  });

  it("returns what it has when the budget runs out", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ programs: Array.from({ length: 40 }, (_, index) => ({ id: `p${index}` })) }),
    );
    const series: Series = { id: "1-2", title: "Example", version: "7" };

    const result = await new AbemaClient("token", new Limiter(2, 4)).programs(series);

    expect(result.programs).toHaveLength(80);
    expect(result.complete).toBe(false);
  });

  it("throws when the budget runs out before any page", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ programs: [] }));
    const series: Series = { id: "1-2", title: "Example", version: "7" };
    const limiter = new Limiter(1, 4);
    await limiter.run(async () => undefined);

    await expect(new AbemaClient("token", limiter).programs(series)).rejects.toBeInstanceOf(
      BudgetExceeded,
    );
  });
});

describe("Limiter", () => {
  it("keeps at most the given number in flight and refuses past the budget", async () => {
    const limiter = new Limiter(5, 2);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    };
    const results = await Promise.allSettled(Array.from({ length: 7 }, () => limiter.run(task)));
    expect(peak).toBe(2);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(5);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(2);
  });
});

describe("seriesIdOf", () => {
  it("drops the season and program parts", () => {
    expect(seriesIdOf("25-175_s2_p7")).toBe("25-175");
  });
});
