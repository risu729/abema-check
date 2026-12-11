import { DurableObject } from "cloudflare:workers";

/**
 * Stores the ABEMA session: the anonymous device and the account token that a
 * one-time password login returns. It makes no outbound request, so every
 * call to ABEMA stays in the placed Worker (Tokyo) rather than wherever this
 * object runs. One instance, named `default`, serves the whole Worker.
 */
export class Session extends DurableObject<Env> {
  #get(key: string): string | undefined {
    const value = this.ctx.storage.kv.get(key);
    return typeof value === "string" ? value : undefined;
  }

  device(): { id: string; token: string } | null {
    const id = this.#get("device:id");
    const token = this.#get("device:token");
    return id && token ? { id, token } : null;
  }

  /** Keeps the first device stored; a concurrent registration gets that one back. */
  saveDevice(id: string, token: string): { id: string; token: string } {
    const existing = this.device();
    if (existing) {
      return existing;
    }
    this.ctx.storage.kv.put("device:id", id);
    this.ctx.storage.kv.put("device:token", token);
    return { id, token };
  }

  accountToken(): string | null {
    return this.#get("account:token") ?? null;
  }

  /**
   * Records a one-time password (by its SHA-256) as used and returns true, or
   * returns false when it was used before. Each password is tried at most once,
   * so a stale secret never causes repeated failed logins.
   */
  claimPassword(sha256: string): boolean {
    if (this.#get("account:used-password-sha256") === sha256) {
      return false;
    }
    this.ctx.storage.kv.put("account:used-password-sha256", sha256);
    return true;
  }

  /** Undoes claimPassword when ABEMA could not be asked, so the password can be tried again. */
  releasePassword(sha256: string): void {
    if (this.#get("account:used-password-sha256") === sha256) {
      this.ctx.storage.kv.delete("account:used-password-sha256");
    }
  }

  saveAccountToken(token: string): void {
    this.ctx.storage.kv.put("account:token", token);
  }

  /** Forgets an account token that ABEMA rejected, only if it is still the stored one. */
  forgetAccountToken(token: string): void {
    if (this.#get("account:token") === token) {
      this.ctx.storage.kv.delete("account:token");
    }
  }
}

export const sessionStub = (env: Env): DurableObjectStub<Session> =>
  // cf types the binding without its class; the config binds it to Session.
  (env.SESSION as DurableObjectNamespace as DurableObjectNamespace<Session>).getByName("default");
