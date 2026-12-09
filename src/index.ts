import { Hono } from "hono";
import { HttpError, authenticate } from "./access.ts";
import { handleMcp } from "./mcp.ts";

export { Session } from "./session.ts";

// Not exported: workerd treats every named export of the entry module as an entrypoint.
const HOST = "fuyugomori.takuk.me";

const app = new Hono<{ Bindings: Env }>();

app.use(async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
});

// Serve only the Custom Domain over HTTPS on its default port.
app.use(async (c, next) => {
  const url = new URL(c.req.url);
  if (url.protocol !== "https:" || url.hostname !== HOST || url.port) {
    throw new HttpError(404, "not_found");
  }
  await next();
});

app.on(["POST", "GET", "DELETE"], "/mcp", async (c) => {
  const origin = c.req.header("origin");
  if (origin !== undefined && origin !== `https://${HOST}`) {
    throw new HttpError(403, "origin_not_allowed");
  }
  const principal = await authenticate(c.req.raw, c.env);
  return handleMcp(c.req.raw, c.env, principal);
});

app.all("/mcp", () => {
  throw new HttpError(405, "method_not_allowed");
});

app.notFound(() => {
  throw new HttpError(404, "not_found");
});

app.onError((error, c) => {
  const status = error instanceof HttpError ? error.status : 500;
  const code = error instanceof HttpError ? error.message : "internal_error";
  if (!(error instanceof HttpError)) {
    console.error(JSON.stringify({ event: "error", name: error.name }));
  }
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  return c.json({ error: { code } }, status as 400);
});

export default app satisfies ExportedHandler<Env>;
