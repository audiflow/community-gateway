/**
 * Secrets set with `wrangler secret put`. `wrangler types` does not see them, so they
 * are declared here. Each is optional so the form still renders before setup is done;
 * the service that needs one fails with a ConfigurationError when it is missing.
 */
export interface Secrets {
  TURNSTILE_SECRET_KEY?: string;
  /** Mixed into the IP hash so stored hashes cannot be reversed by hashing every IPv4. */
  IP_HASH_SALT?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_INSTALLATION_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  /** Claude API key for AI triage; without it the AI follow-up logs and does nothing. */
  ANTHROPIC_API_KEY?: string;
  /** HMAC key for the /admin CSRF tokens; without it /admin stays disabled. */
  ADMIN_CSRF_KEY?: string;
}

export type WorkerEnv = Env & Secrets;

/** Setup is incomplete (a secret or var is missing or malformed); retrying will not help. */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function requireSecret(value: string | undefined, name: keyof Secrets): string {
  if (value === undefined || value === "") {
    throw new ConfigurationError(`${name} is not set; run "wrangler secret put ${name}"`);
  }
  return value;
}
