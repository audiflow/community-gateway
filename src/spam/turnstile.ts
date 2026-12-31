import { requireSecret } from "../env";
import type { FetchLike } from "../posting/github-api";

/** Bot check for a submitted form; the handler sees only this, so tests use a fake. */
export interface HumanVerifier {
  /** False when the token is invalid, expired or already used. Throws when unreachable. */
  verify(token: string, remoteIp: string | undefined): Promise<boolean>;
}

/** Turnstile could not be asked; the poster should retry, not be told they are a bot. */
export class HumanCheckUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HumanCheckUnavailableError";
  }
}

export const siteverifyUrl = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export class TurnstileVerifier implements HumanVerifier {
  private readonly secret: string;

  constructor(
    secret: string | undefined,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {
    this.secret = requireSecret(secret, "TURNSTILE_SECRET_KEY");
  }

  async verify(token: string, remoteIp: string | undefined): Promise<boolean> {
    const form = new FormData();
    form.set("secret", this.secret);
    form.set("response", token);
    if (remoteIp) form.set("remoteip", remoteIp);
    let response: Response;
    try {
      response = await this.fetchFn(siteverifyUrl, { method: "POST", body: form });
    } catch (error) {
      throw new HumanCheckUnavailableError(`Turnstile siteverify failed: ${String(error)}`);
    }
    if (!response.ok) {
      throw new HumanCheckUnavailableError(`Turnstile siteverify: HTTP ${response.status}`);
    }
    const body = (await response.json()) as { success?: unknown; "error-codes"?: unknown };
    if (body.success === true) return true;
    // A wrong secret is our setup error, not the poster's; surface it instead of a bot verdict.
    const codes = Array.isArray(body["error-codes"]) ? body["error-codes"].map(String) : [];
    if (codes.includes("invalid-input-secret") || codes.includes("missing-input-secret")) {
      throw new HumanCheckUnavailableError(`Turnstile rejected the secret: ${codes.join(",")}`);
    }
    return false;
  }
}
