import { decodeBase64Url, encodeBase64Url } from "../base64url";

// Long enough to read and edit a draft; a stale page just needs a reload.
const maxAgeSeconds = 2 * 60 * 60;
const clockSkewSeconds = 60;

/**
 * Form tokens for /admin: "<issued at>.<HMAC-SHA256(key, email, issued at)>". Tied to the
 * Access identity, so a token taken from one session is useless in another, and checked
 * alongside Origin because Access cookies would otherwise ride along on a forged post.
 */
export class CsrfTokens {
  private key: Promise<CryptoKey> | undefined;

  constructor(private readonly secret: string) {}

  async issue(email: string, nowMs: number): Promise<string> {
    const issuedAt = Math.floor(nowMs / 1000);
    const mac = await crypto.subtle.sign("HMAC", await this.hmacKey(), message(email, issuedAt));
    return `${issuedAt}.${encodeBase64Url(new Uint8Array(mac))}`;
  }

  async check(token: string, email: string, nowMs: number): Promise<boolean> {
    const match = /^(\d{1,12})\.([A-Za-z0-9_-]+)$/.exec(token);
    if (!match) return false;
    const issuedAt = Number(match[1]);
    const nowSeconds = Math.floor(nowMs / 1000);
    if (nowSeconds + clockSkewSeconds < issuedAt) return false;
    if (maxAgeSeconds < nowSeconds - issuedAt) return false;
    const mac = decodeBase64Url(match[2] ?? "");
    if (!mac) return false;
    // verify() compares in constant time, unlike comparing two strings.
    return crypto.subtle.verify("HMAC", await this.hmacKey(), mac, message(email, issuedAt));
  }

  private hmacKey(): Promise<CryptoKey> {
    this.key ??= crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(this.secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
    return this.key;
  }
}

function message(email: string, issuedAt: number): Uint8Array {
  return new TextEncoder().encode(`admin-csrf:v1\n${email}\n${issuedAt}`);
}
