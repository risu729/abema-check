import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "abema-check",
    entrypoint,
    compatibilityDate: "2026-12-01",
    domains: ["abema-check.takuk.me"],
    // ABEMA serves Japan only. Fetch handlers run in the Cloudflare data center
    // closest to AWS Tokyo, which ABEMA's region check sees as JP (README.md).
    placement: {
      region: "aws:ap-northeast-1",
    },
    exports: {
      Session: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      SESSION: bindings.durableObject({ worker: "abema-check", exportName: "Session" }),
    },
    // Equal to cf's default while domains are set. Kept explicit so that removing
    // the domain can never expose workers.dev; only the Custom Domain may serve.
    workersDev: false,
    previewUrls: false,
    observability: {
      enabled: true,
      headSamplingRate: 1,
    },
  },
});
