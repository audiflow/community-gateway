import { requireSecret } from "../env";

/**
 * Hashes the client address with a secret salt so the rate-limit table never holds a raw
 * IP; without the salt, every IPv4 address could be hashed and matched in minutes.
 */
export function createIpHasher(salt: string | undefined): (ip: string) => Promise<string> {
  const required = requireSecret(salt, "IP_HASH_SALT");
  return (ip) => sha256Hex(`${required}:${ip}`);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
