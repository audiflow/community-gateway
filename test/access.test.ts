import { describe, expect, it } from "vitest";
import {
  type AccessJwk,
  CloudflareAccessKeys,
  CloudflareAccessVerifier,
  parseAccessConfig,
} from "../src/admin/access";
import { TtlCache } from "../src/cache";
import { ConfigurationError } from "../src/env";
import { aud, claims, nowMs, staticKeys, teamDomain, testSigner } from "./access-jwt";

function request(token?: string): Request {
  const headers: Record<string, string> = token ? { "Cf-Access-Jwt-Assertion": token } : {};
  return new Request("https://gateway.example/admin", { headers });
}

describe("parseAccessConfig", () => {
  it("disables admin while either var is empty", () => {
    expect(parseAccessConfig("", "")).toBeUndefined();
    expect(parseAccessConfig(teamDomain, "")).toBeUndefined();
    expect(parseAccessConfig("", aud)).toBeUndefined();
    expect(parseAccessConfig(teamDomain, aud)).toEqual({ teamDomain, aud });
  });

  it("rejects a domain with a scheme or path", () => {
    expect(() => parseAccessConfig(`https://${teamDomain}`, aud)).toThrow(ConfigurationError);
    expect(() => parseAccessConfig("team/path", aud)).toThrow(ConfigurationError);
  });
});

describe("CloudflareAccessVerifier", () => {
  async function setup() {
    const signer = await testSigner();
    const verifier = new CloudflareAccessVerifier(
      { teamDomain, aud },
      staticKeys(signer.jwk),
      () => nowMs,
    );
    return { signer, verifier };
  }

  it("accepts a valid Access JWT and returns the email", async () => {
    const { signer, verifier } = await setup();
    const token = await signer.sign(claims());
    expect(await verifier.identify(request(token))).toEqual({ email: "owner@example.com" });
  });

  it("accepts aud as a single string", async () => {
    const { signer, verifier } = await setup();
    const token = await signer.sign(claims({ aud }));
    expect(await verifier.identify(request(token))).toEqual({ email: "owner@example.com" });
  });

  it("refuses a missing or malformed header", async () => {
    const { verifier } = await setup();
    expect(await verifier.identify(request())).toBeUndefined();
    expect(await verifier.identify(request("not-a-jwt"))).toBeUndefined();
    expect(await verifier.identify(request("a.b.c"))).toBeUndefined();
  });

  it.each([
    ["the wrong aud", { aud: ["another-app"] }],
    ["an expired token", { exp: nowMs / 1000 - 3600 }],
    ["a token issued in the future", { iat: nowMs / 1000 + 3600 }],
    ["a token not valid yet", { nbf: nowMs / 1000 + 3600 }],
    ["another issuer", { iss: "https://evil.cloudflareaccess.com" }],
    ["a service token without email", { email: undefined }],
    ["a missing exp", { exp: undefined }],
  ])("refuses %s", async (_name, overrides) => {
    const { signer, verifier } = await setup();
    expect(await verifier.identify(request(await signer.sign(claims(overrides))))).toBeUndefined();
  });

  it("refuses a token signed by another key with the same kid", async () => {
    const { verifier } = await setup();
    const forger = await testSigner();
    expect(await verifier.identify(request(await forger.sign(claims())))).toBeUndefined();
  });

  it("refuses other algorithms and unknown kids", async () => {
    const { signer, verifier } = await setup();
    const none = await signer.sign(claims(), { alg: "none", kid: "test-kid" });
    expect(await verifier.identify(request(none))).toBeUndefined();
    const hs = await signer.sign(claims(), { alg: "HS256", kid: "test-kid" });
    expect(await verifier.identify(request(hs))).toBeUndefined();
    const unknown = await signer.sign(claims(), { alg: "RS256", kid: "other" });
    expect(await verifier.identify(request(unknown))).toBeUndefined();
  });
});

describe("CloudflareAccessKeys", () => {
  it("caches the team's JWKS and reloads for an unknown kid at most once a minute", async () => {
    const signer = await testSigner("k1");
    const urls: string[] = [];
    let keys: AccessJwk[] = [signer.jwk];
    const fetchFn = async (url: string) => {
      urls.push(url);
      return Response.json({ keys, public_cert: { kid: "k1", cert: "..." } });
    };
    let now = 0;
    const source = new CloudflareAccessKeys(teamDomain, new TtlCache(), () => now, fetchFn);

    expect(await source.key("k1")).toEqual(signer.jwk);
    expect(await source.key("k1")).toEqual(signer.jwk);
    expect(urls).toEqual([`https://${teamDomain}/cdn-cgi/access/certs`]);

    keys = [signer.jwk, { ...signer.jwk, kid: "k2" }];
    expect(await source.key("k2")).toBeUndefined();
    expect(urls).toHaveLength(1);
    now = 61_000;
    expect(await source.key("k2")).toMatchObject({ kid: "k2" });
    expect(urls).toHaveLength(2);
  });

  it("fails when the JWKS is unreachable", async () => {
    const source = new CloudflareAccessKeys(
      teamDomain,
      new TtlCache(),
      () => 0,
      async () => new Response("", { status: 500 }),
    );
    await expect(source.key("k1")).rejects.toThrow(/HTTP 500/);
  });
});
