import { describe, expect, it } from "vitest";

// Generates a throwaway key pair per test; no real key is used anywhere.
import { createAppJwt, GitHubAppTokenProvider } from "../src/posting/github-app-auth";

async function generatePem(): Promise<{ pem: string; publicKey: CryptoKey }> {
  // Workers' types return a union for generateKey/exportKey; RSA here is always a pair/DER.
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
  const der = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
  );
  const body = btoa(String.fromCharCode(...der)).replace(/(.{64})/g, "$1\n");
  return {
    pem: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`,
    publicKey: pair.publicKey,
  };
}

function decodeSegment(segment: string): unknown {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
}

function base64UrlToBytes(segment: string): Uint8Array {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

describe("createAppJwt", () => {
  it("signs an RS256 JWT issued by the app that verifies with the public key", async () => {
    const { pem, publicKey } = await generatePem();
    const jwt = await createAppJwt("5260661", pem, 1_800_000_000);
    const [header, payload, signature] = jwt.split(".");

    expect(decodeSegment(header ?? "")).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decodeSegment(payload ?? "")).toEqual({
      iat: 1_800_000_000 - 60,
      exp: 1_800_000_000 + 540,
      iss: "5260661",
    });
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      base64UrlToBytes(signature ?? ""),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    expect(valid).toBe(true);
  });

  it("accepts a key whose newlines were stored as \\n", async () => {
    const { pem } = await generatePem();
    const escaped = pem.replace(/\n/g, "\\n");
    await expect(createAppJwt("1", escaped, 1_800_000_000)).resolves.toMatch(/^ey/);
  });

  it("explains a PKCS#1 key instead of failing obscurely", async () => {
    const pkcs1 = "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----";
    await expect(createAppJwt("1", pkcs1, 1)).rejects.toThrow(/PKCS#8/);
  });
});

describe("GitHubAppTokenProvider", () => {
  it("exchanges the JWT for an installation token and caches it", async () => {
    const { pem } = await generatePem();
    const calls: string[] = [];
    const fetchFn = async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
      return new Response(JSON.stringify({ token: "ghs_test", expires_at: expiresAt }), {
        status: 201,
      });
    };
    const provider = new GitHubAppTokenProvider("5260661", "169871165", pem, fetchFn);

    expect(await provider.token()).toBe("ghs_test");
    expect(await provider.token()).toBe("ghs_test");
    expect(calls).toEqual([
      "POST https://api.github.com/app/installations/169871165/access_tokens",
    ]);
  });

  it("reports a rejected exchange with its status", async () => {
    const { pem } = await generatePem();
    const fetchFn = async () => new Response("Bad credentials", { status: 401 });
    const provider = new GitHubAppTokenProvider("1", "2", pem, fetchFn);
    await expect(provider.token()).rejects.toMatchObject({ status: 401 });
  });
});
