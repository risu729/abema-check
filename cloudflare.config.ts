import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "abema-check",
    compatibilityDate: "2026-12-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    // ABEMA serves Japan only. Run fetch handlers in the Cloudflare data center
    // closest to AWS Tokyo; see src/index.ts for why the cron goes through SELF.
    placement: {
      region: "aws:ap-northeast-1",
    },
    observability: {
      logs: {
        enabled: true,
      },
    },
    triggers: [
      // 07:00, 13:00 and 18:00 JST, before the owner's agent reads the report
      // at 07:13, 13:13 and 18:13 JST.
      triggers.scheduled({
        schedule: "0 22,4,9 * * *",
      }),
    ],
    env: {
      STATE: bindings.kv({
        id: "a8ffc61dbad34b478d7df10f0be86c50",
      }),
      SELF: bindings.worker({
        worker: "abema-check",
      }),
    },
  },
});
