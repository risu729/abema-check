import { collect, keys } from "./collect";

// Placement only moves fetch handlers
// (https://developers.cloudflare.com/workers/configuration/placement/), and
// ABEMA serves Japan only. The cron trigger therefore calls this Worker's own
// fetch handler through the SELF service binding, so the collection runs near
// the placement region in Japan. The Worker has no workers.dev URL or route,
// so the fetch handler is reachable only through that binding.
const runPath = "/internal/run";

const run = async (env: Env): Promise<Response> => {
  const report = await collect(env);
  await env.STATE.put(keys.report, JSON.stringify(report));
  console.log(
    JSON.stringify({
      message: "ABEMA report stored",
      login: report.login,
      region: report.region,
      series: report.series.length,
      histories: report.histories.length,
      errors: report.errors,
    }),
  );
  return Response.json({
    login: report.login,
    series: report.series.length,
    errors: report.errors.length,
  });
};

export default {
  async fetch(request, env): Promise<Response> {
    if (request.method === "POST" && new URL(request.url).pathname === runPath) {
      return run(env);
    }
    return new Response("Not Found", { status: 404 });
  },
  async scheduled(_controller, env): Promise<void> {
    const response = await env.SELF.fetch(`https://abema-check.internal${runPath}`, {
      method: "POST",
    });
    if (!response.ok) {
      throw new Error(`ABEMA collection returned ${response.status}: ${await response.text()}`);
    }
  },
} satisfies ExportedHandler<Env>;
