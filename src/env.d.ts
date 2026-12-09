// Secrets and variables are optional at deploy: /mcp fails closed (503) until the
// owner sets the Access ones, and account tools answer `login_required` until a
// one-time password is set. A deploy never depends on a credential being present.
declare namespace Cloudflare {
  interface Env {
    ACCESS_ISSUER?: string;
    ACCESS_AUDIENCE?: string;
    /** JSON array of Access principals allowed to call MCP, such as `["user:<sub>"]`. */
    ALLOWED_PRINCIPALS?: string;
    /** User ID that ABEMA's account management page issues for another device. */
    ABEMA_USER_ID?: string;
    /** One-time password issued with ABEMA_USER_ID. Used at most once. */
    ABEMA_ONE_TIME_PASSWORD?: string;
  }
}
