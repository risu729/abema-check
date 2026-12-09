// Optional secrets that the owner sets in the Cloudflare dashboard to log in
// once (README.md "Login"). They are not declared in cloudflare.config.ts so
// that deployments neither require nor overwrite them.
declare namespace Cloudflare {
  interface Env {
    ABEMA_USER_ID?: string;
    ABEMA_ONE_TIME_PASSWORD?: string;
  }
}
