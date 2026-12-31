import type { AccessJwk, AccessKeySource } from "../src/admin/access";
import { encodeBase64Url } from "../src/base64url";

/** A throwaway RSA key standing in for the Access team's signing key. */
export interface TestSigner {
  jwk: AccessJwk;
  sign(payload: Record<string, unknown>, header?: Record<string, unknown>): Promise<string>;
}

export async function testSigner(kid = "test-kid"): Promise<TestSigner> {
  // Workers' types return a union for generateKey/exportKey; RSA here is always a pair/JWK.
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const exported = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const jwk: AccessJwk = { kid, kty: "RSA", n: exported.n ?? "", e: exported.e ?? "" };
  return {
    jwk,
    async sign(payload, header = { alg: "RS256", kid, typ: "JWT" }) {
      const encode = (value: unknown) =>
        encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
      const input = `${encode(header)}.${encode(payload)}`;
      const signature = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        pair.privateKey,
        new TextEncoder().encode(input),
      );
      return `${input}.${encodeBase64Url(new Uint8Array(signature))}`;
    },
  };
}

export function staticKeys(...keys: AccessJwk[]): AccessKeySource {
  return { key: async (kid) => keys.find((key) => key.kid === kid) };
}

export const teamDomain = "audiflow.cloudflareaccess.com";
export const aud = "aud-tag-for-tests";
export const nowMs = Date.UTC(2026, 11, 31, 12);
const nowSeconds = nowMs / 1000;

export function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aud: [aud],
    email: "owner@example.com",
    exp: nowSeconds + 3600,
    iat: nowSeconds - 10,
    nbf: nowSeconds - 10,
    iss: `https://${teamDomain}`,
    sub: "user-id",
    ...overrides,
  };
}
