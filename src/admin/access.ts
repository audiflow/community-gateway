import { decodeBase64Url } from "../base64url";
import type { TtlCache } from "../cache";
import { ConfigurationError } from "../env";
import type { FetchLike } from "../posting/github-api";

/** Cloudflare Access application in front of /admin; both values come from vars. */
export interface AccessConfig {
  /** e.g. "audiflow.cloudflareaccess.com", without a scheme. */
  teamDomain: string;
  /** The Access application's AUD tag. */
  aud: string;
}

/**
 * Undefined (admin disabled) while either var is empty, so nothing is exposed before
 * Access is set up. A malformed domain is a setup error rather than a silent disable.
 */
export function parseAccessConfig(teamDomain: string, aud: string): AccessConfig | undefined {
  if (teamDomain === "" || aud === "") return undefined;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(teamDomain)) {
    throw new ConfigurationError(
      `ACCESS_TEAM_DOMAIN must be a host name like "team.cloudflareaccess.com", got "${teamDomain}"`,
    );
  }
  return { teamDomain, aud };
}

export interface AccessIdentity {
  email: string;
}

/** Who is calling /admin, or undefined when the request did not come through Access. */
export interface AccessVerifier {
  identify(request: Request): Promise<AccessIdentity | undefined>;
}

export interface AccessJwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
}

/** Signing keys of the Access team; tests use a fake with their own key. */
export interface AccessKeySource {
  key(kid: string): Promise<AccessJwk | undefined>;
}

const jwksTtlMs = 60 * 60 * 1000;
// Access rotates keys every few weeks and publishes the next one early; an unknown kid
// still triggers a reload, but at most this often, so forged kids cannot flood the JWKS.
const unknownKidReloadMs = 60 * 1000;

/** The team's public keys from /cdn-cgi/access/certs, cached for the isolate. */
export class CloudflareAccessKeys implements AccessKeySource {
  constructor(
    private readonly teamDomain: string,
    private readonly cache: TtlCache<readonly AccessJwk[]>,
    private readonly now: () => number,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {}

  async key(kid: string): Promise<AccessJwk | undefined> {
    const found = (await this.keys()).find((key) => key.kid === kid);
    if (found) return found;
    const age = this.cache.ageMs(this.now());
    if (age === undefined || age < unknownKidReloadMs) return undefined;
    this.cache.clear();
    return (await this.keys()).find((key) => key.kid === kid);
  }

  private keys(): Promise<readonly AccessJwk[]> {
    return this.cache.get(this.now(), async () => {
      const url = `https://${this.teamDomain}/cdn-cgi/access/certs`;
      const response = await this.fetchFn(url, { method: "GET" });
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      const body = (await response.json()) as { keys?: unknown };
      const keys = Array.isArray(body.keys) ? body.keys.filter(isRsaJwk) : [];
      if (keys.length === 0) throw new Error(`${url}: no RSA keys`);
      return { value: keys, ttlMs: jwksTtlMs };
    });
  }
}

function isRsaJwk(value: unknown): value is AccessJwk {
  if (typeof value !== "object" || value === null) return false;
  const { kid, kty, n, e } = value as Record<string, unknown>;
  return typeof kid === "string" && kty === "RSA" && typeof n === "string" && typeof e === "string";
}

const assertionHeader = "Cf-Access-Jwt-Assertion";
const clockSkewSeconds = 60;

/**
 * Checks the JWT Access adds to every request it lets through. Checking it here, not
 * only relying on Access, matters because the Worker is also reachable on routes that
 * Access does not cover (another hostname, a preview URL).
 */
export class CloudflareAccessVerifier implements AccessVerifier {
  constructor(
    private readonly config: AccessConfig,
    private readonly keys: AccessKeySource,
    private readonly now: () => number,
  ) {}

  async identify(request: Request): Promise<AccessIdentity | undefined> {
    const token = request.headers.get(assertionHeader);
    if (!token) return undefined;
    const parts = token.split(".");
    if (parts.length !== 3) return undefined;
    const [headerPart = "", payloadPart = "", signaturePart = ""] = parts;
    const header = decodeJson(headerPart);
    if (header?.alg !== "RS256" || typeof header.kid !== "string") return undefined;
    const jwk = await this.keys.key(header.kid);
    if (!jwk) return undefined;
    const signature = decodeBase64Url(signaturePart);
    if (!signature) return undefined;
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      signature,
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    );
    if (!valid) return undefined;
    const payload = decodeJson(payloadPart);
    return payload ? this.checkClaims(payload) : undefined;
  }

  private checkClaims(payload: Record<string, unknown>): AccessIdentity | undefined {
    const nowSeconds = Math.floor(this.now() / 1000);
    const { aud, exp, iat, nbf, iss, email } = payload;
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(this.config.aud)) return undefined;
    if (iss !== `https://${this.config.teamDomain}`) return undefined;
    if (typeof exp !== "number" || exp <= nowSeconds - clockSkewSeconds) return undefined;
    if (typeof iat !== "number" || nowSeconds + clockSkewSeconds < iat) return undefined;
    if (nbf !== undefined && (typeof nbf !== "number" || nowSeconds + clockSkewSeconds < nbf)) {
      return undefined;
    }
    // Service tokens carry no email; /admin is for a person, so they are refused.
    if (typeof email !== "string" || email === "") return undefined;
    return { email };
  }
}

function decodeJson(segment: string): Record<string, unknown> | undefined {
  const bytes = decodeBase64Url(segment);
  if (!bytes) return undefined;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
