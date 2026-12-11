import { AbemaError, loginWithOneTimePassword, registerDevice } from "./abema.ts";
import { sessionStub } from "./session.ts";

/**
 * Why an account tool cannot run. `login_unavailable` is temporary; the others
 * need a new one-time password from the owner.
 */
export type LoginProblem =
  | "login_not_configured"
  | "login_password_used"
  | "login_failed"
  | "login_unavailable";

const sha256 = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

/** The anonymous device token, registering a device on first use. */
export const deviceToken = async (env: Env): Promise<string> => {
  const session = sessionStub(env);
  const stored = await session.device();
  if (stored) {
    return stored.token;
  }
  const id = crypto.randomUUID();
  const token = await registerDevice(id);
  return (await session.saveDevice(id, token)).token;
};

/**
 * The account token, logging in with the one-time password from the Worker
 * secrets when none is stored. Each password is spent only when ABEMA answers
 * the login with a 4xx; a 5xx or network error leaves it for the next call.
 */
export const accountToken = async (
  env: Env,
): Promise<{ token: string } | { problem: LoginProblem }> => {
  const session = sessionStub(env);
  const stored = await session.accountToken();
  if (stored) {
    return { token: stored };
  }
  if (!env.ABEMA_USER_ID || !env.ABEMA_ONE_TIME_PASSWORD) {
    return { problem: "login_not_configured" };
  }
  let device: string;
  try {
    device = await deviceToken(env);
  } catch {
    return { problem: "login_unavailable" };
  }
  const passwordHash = await sha256(env.ABEMA_ONE_TIME_PASSWORD);
  if (!(await session.claimPassword(passwordHash))) {
    // Another call may have just logged in with this password.
    const winner = await session.accountToken();
    return winner ? { token: winner } : { problem: "login_password_used" };
  }
  try {
    const token = await loginWithOneTimePassword(
      device,
      env.ABEMA_USER_ID,
      env.ABEMA_ONE_TIME_PASSWORD,
    );
    await session.saveAccountToken(token);
    console.log(JSON.stringify({ event: "login", outcome: "ok" }));
    return { token };
  } catch (error) {
    const status = error instanceof AbemaError ? error.status : undefined;
    const refused = status !== undefined && status >= 400 && status < 500;
    if (!refused) {
      await session.releasePassword(passwordHash);
    }
    console.log(
      JSON.stringify({
        event: "login",
        outcome: refused ? "refused" : "unavailable",
        status: status ?? null,
      }),
    );
    return { problem: refused ? "login_failed" : "login_unavailable" };
  }
};

/** Forgets an account token after ABEMA answered 401 with it. */
export const forgetAccountToken = async (env: Env, token: string): Promise<void> => {
  await sessionStub(env).forgetAccountToken(token);
};
