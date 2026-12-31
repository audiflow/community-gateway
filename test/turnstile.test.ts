import { describe, expect, it } from "vitest";
import {
  HumanCheckUnavailableError,
  siteverifyUrl,
  TurnstileVerifier,
} from "../src/spam/turnstile";

function fakeFetch(response: Response | Error) {
  const calls: { url: string; form: FormData }[] = [];
  const fetchFn = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, form: init.body as FormData });
    if (response instanceof Error) throw response;
    return response;
  };
  return { calls, fetchFn };
}

describe("TurnstileVerifier", () => {
  it("posts the secret, token and IP to siteverify", async () => {
    const { calls, fetchFn } = fakeFetch(Response.json({ success: true }));
    const verifier = new TurnstileVerifier("test-value", fetchFn);
    expect(await verifier.verify("token-1", "203.0.113.7")).toBe(true);
    expect(calls[0]?.url).toBe(siteverifyUrl);
    expect(calls[0]?.form.get("secret")).toBe("test-value");
    expect(calls[0]?.form.get("response")).toBe("token-1");
    expect(calls[0]?.form.get("remoteip")).toBe("203.0.113.7");
  });

  it("returns false for a rejected token", async () => {
    const { fetchFn } = fakeFetch(
      Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] }),
    );
    expect(await new TurnstileVerifier("s", fetchFn).verify("t", undefined)).toBe(false);
  });

  it("treats a rejected secret as unavailable, not as a bot", async () => {
    const { fetchFn } = fakeFetch(
      Response.json({ success: false, "error-codes": ["invalid-input-secret"] }),
    );
    await expect(new TurnstileVerifier("s", fetchFn).verify("t", undefined)).rejects.toBeInstanceOf(
      HumanCheckUnavailableError,
    );
  });

  it("reports network and HTTP failures as unavailable", async () => {
    const down = fakeFetch(new TypeError("network down"));
    await expect(new TurnstileVerifier("s", down.fetchFn).verify("t", undefined)).rejects.toThrow(
      HumanCheckUnavailableError,
    );
    const error = fakeFetch(new Response("oops", { status: 500 }));
    await expect(new TurnstileVerifier("s", error.fetchFn).verify("t", undefined)).rejects.toThrow(
      /HTTP 500/,
    );
  });

  it("requires the secret", () => {
    expect(() => new TurnstileVerifier(undefined)).toThrow(/TURNSTILE_SECRET_KEY/);
  });
});
