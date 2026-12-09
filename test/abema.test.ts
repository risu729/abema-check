import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AbemaClient,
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

    const programs = await new AbemaClient("token").programs(series);

    expect(programs).toHaveLength(43);
    expect(requested).toStrictEqual(["1-2_s1@0", "1-2_s1@40", "1-2_s2@0"]);
  });
});

describe("seriesIdOf", () => {
  it("drops the season and program parts", () => {
    expect(seriesIdOf("25-175_s2_p7")).toBe("25-175");
  });
});
