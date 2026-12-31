import { ConfigurationError } from "../env";
import { type FetchLike, githubApi, githubHeaders, toGitHubError } from "./github-api";

// Ported from audiflow-preset-curator (src/publishing/github-app-auth.ts); this Worker
// uses its own GitHub App, installed only on the community repository.

// GitHub allows at most 10 minutes; backdating iat absorbs clock drift.
const issuedAtSkewSeconds = 60;
const lifetimeSeconds = 540;
// Refresh installation tokens this long before GitHub expires them (1 hour).
const refreshMarginMs = 5 * 60 * 1000;

/** RS256 JWT that authenticates as the GitHub App itself. */
export async function createAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSeconds: number,
): Promise<string> {
  const key = await importPrivateKey(privateKeyPem);
  const header = encodeJson({ alg: "RS256", typ: "JWT" });
  const payload = encodeJson({
    iat: nowSeconds - issuedAtSkewSeconds,
    exp: nowSeconds + lifetimeSeconds,
    iss: appId,
  });
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64Url(new Uint8Array(signature))}`;
}

export interface InstallationTokenSource {
  token(): Promise<string>;
}

/** Installation access tokens (1 hour), cached for the life of the provider. */
export class GitHubAppTokenProvider implements InstallationTokenSource {
  private cached: { token: string; expiresAt: number } | undefined;

  constructor(
    private readonly appId: string,
    private readonly installationId: string,
    private readonly privateKeyPem: string,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {}

  async token(): Promise<string> {
    if (this.cached && Date.now() < this.cached.expiresAt - refreshMarginMs) {
      return this.cached.token;
    }
    const jwt = await createAppJwt(this.appId, this.privateKeyPem, Math.floor(Date.now() / 1000));
    const url = `${githubApi}/app/installations/${this.installationId}/access_tokens`;
    const response = await this.fetchFn(url, {
      method: "POST",
      headers: githubHeaders(`Bearer ${jwt}`),
    });
    if (!response.ok) throw await toGitHubError(response, "Create installation token");
    const body = (await response.json()) as { token?: unknown; expires_at?: unknown };
    if (typeof body.token !== "string" || typeof body.expires_at !== "string") {
      throw new Error("Create installation token: unexpected response shape");
    }
    this.cached = { token: body.token, expiresAt: Date.parse(body.expires_at) };
    return body.token;
  }
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  // Secrets pasted on one line keep "\n" as two characters.
  const normalized = pem.replace(/\\n/g, "\n");
  if (normalized.includes("BEGIN RSA PRIVATE KEY")) {
    throw new ConfigurationError(
      "GITHUB_APP_PRIVATE_KEY is PKCS#1; convert it to PKCS#8 with " +
        "`openssl pkcs8 -topk8 -nocrypt -in key.pem -out key-pkcs8.pem`",
    );
  }
  const body = normalized.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

function encodeJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
