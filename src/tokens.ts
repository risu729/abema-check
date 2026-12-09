import { AbemaError, loginWithOneTimePassword, registerDevice } from "./abema.ts";
import { sessionStub } from "./session.ts";

/** Why an account tool cannot run; the owner fixes it by setting a new one-time password. */
export type LoginProblem = "login_not_configured" | "login_password_used" | "login_failed";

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
 * secrets when none is stored. Each password is tried at most once.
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
  if (!(await session.claimPassword(await sha256(env.ABEMA_ONE_TIME_PASSWORD)))) {
    return { problem: "login_password_used" };
  }
  try {
    const token = await loginWithOneTimePassword(
      await deviceToken(env),
      env.ABEMA_USER_ID,
      env.ABEMA_ONE_TIME_PASSWORD,
    );
    await session.saveAccountToken(token);
    console.log(JSON.stringify({ event: "login", outcome: "ok" }));
    return { token };
  } catch (error) {
    console.log(
      JSON.stringify({
        event: "login",
        outcome: "failed",
        status: error instanceof AbemaError ? (error.status ?? null) : null,
      }),
    );
    return { problem: "login_failed" };
  }
};

/** Forgets an account token after ABEMA answered 401 or 403 with it. */
export const forgetAccountToken = async (env: Env, token: string): Promise<void> => {
  await sessionStub(env).forgetAccountToken(token);
};
