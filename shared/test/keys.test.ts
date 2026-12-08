import { describe, expect, it } from "bun:test";
import { generateKey, hashKey, parsePrefix } from "../src";

describe("keys", () => {
  it("generates agent_<prefix>_<secret> keys whose hash and prefix match", () => {
    const { key, prefix, hash } = generateKey();
    expect(key).toMatch(/^agent_[A-Za-z0-9_-]{8}_[A-Za-z0-9_-]{43}$/);
    expect(parsePrefix(key)).toBe(prefix);
    expect(hashKey(key)).toBe(hash);
    expect(generateKey().key).not.toBe(key);
  });
  it("parsePrefix rejects malformed keys", () => {
    for (const k of ["", "nope", "agent_short_x", `${generateKey().key}x`]) expect(parsePrefix(k)).toBeUndefined();
  });
});
