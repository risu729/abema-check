import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import testConfig from "../test/wrangler.jsonc";

const worker = JSON.parse(
  readFileSync(".cloudflare/output/v1/workers/default/worker.config.json", "utf8"),
);

// The current Vitest pool reads Wrangler configuration. Fail the build if its
// runtime fixture drifts from the cf configuration that will be deployed.
assert.equal(worker.name, testConfig.name);
assert.equal(worker.compatibilityDate, testConfig.compatibility_date);
assert.deepEqual(worker.compatibilityFlags ?? [], testConfig.compatibility_flags ?? []);
assert.equal(worker.workersDev, testConfig.workers_dev);
assert.equal(worker.previewUrls, testConfig.preview_urls);
assert.deepEqual(worker.observability, testConfig.observability);
assert.deepEqual(worker.placement, testConfig.placement);
assert.deepEqual(
  worker.triggers
    .filter((trigger) => trigger.type === "scheduled")
    .map((trigger) => trigger.schedule),
  testConfig.triggers.crons,
);
assert.deepEqual(
  worker.env,
  Object.fromEntries([
    ...testConfig.kv_namespaces.map((namespace) => [
      namespace.binding,
      { type: "kv", id: namespace.id },
    ]),
    ...testConfig.services.map((service) => [
      service.binding,
      { type: "worker", worker: service.service },
    ]),
  ]),
);
console.log("Validated production and test runtime configuration parity.");
