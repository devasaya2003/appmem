import { describe, expect, it } from "bun:test";
import { createTokenStore } from "../src/tokenStore";

describe("tokenStore", () => {
  it("returns a stored token until its TTL passes", () => {
    let t = 1000;
    const s = createTokenStore({ ttlMs: 500, now: () => t });
    s.set("app:u1", "tok");
    expect(s.get("app:u1")).toBe("tok");
    t += 501;
    expect(s.get("app:u1")).toBeUndefined();
  });
  it("isolates principals and overwrites with the newest token", () => {
    const s = createTokenStore();
    s.set("app:u1", "a");
    s.set("app:u2", "b");
    s.set("app:u1", "c");
    expect(s.get("app:u1")).toBe("c");
    expect(s.get("app:u2")).toBe("b");
    expect(s.get("app:u3")).toBeUndefined();
  });
  it("evicts the oldest entry past the size cap", () => {
    const s = createTokenStore({ max: 2 });
    s.set("p1", "a");
    s.set("p2", "b");
    s.set("p3", "c");
    expect(s.get("p1")).toBeUndefined();
    expect(s.get("p3")).toBe("c");
  });
});
