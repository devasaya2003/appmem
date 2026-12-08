import { afterEach, describe, expect, it } from "bun:test";
import { decryptSecret, encryptSecret } from "../src";

const HEX = "00".repeat(31) + "01";
const B64 = Buffer.alloc(32, 7).toString("base64");
const saved = process.env.APPMEM_ENCRYPTION_KEY;
afterEach(() => { process.env.APPMEM_ENCRYPTION_KEY = saved; });

describe("secret encryption", () => {
  it("round-trips with a hex or base64 key and never stores plaintext", () => {
    for (const k of [HEX, B64]) {
      process.env.APPMEM_ENCRYPTION_KEY = k;
      const blob = encryptSecret("super-secret");
      expect(blob).not.toContain("super-secret");
      expect(decryptSecret(blob)).toBe("super-secret");
    }
  });
  it("uses a random IV per call", () => {
    process.env.APPMEM_ENCRYPTION_KEY = HEX;
    expect(encryptSecret("x")).not.toBe(encryptSecret("x"));
  });
  it("rejects tampered ciphertext and the wrong key", () => {
    process.env.APPMEM_ENCRYPTION_KEY = HEX;
    const blob = encryptSecret("s");
    const parts = blob.split(":");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
    expect(() => decryptSecret("garbage")).toThrow();
    process.env.APPMEM_ENCRYPTION_KEY = B64;
    expect(() => decryptSecret(blob)).toThrow();
  });
  it("throws a clear error when the key is missing or not 32 bytes", () => {
    for (const bad of [undefined, "", "short", "zz".repeat(32), Buffer.alloc(16).toString("base64")]) {
      if (bad === undefined) delete process.env.APPMEM_ENCRYPTION_KEY; else process.env.APPMEM_ENCRYPTION_KEY = bad;
      expect(() => encryptSecret("x")).toThrow(/APPMEM_ENCRYPTION_KEY/);
    }
  });
});
