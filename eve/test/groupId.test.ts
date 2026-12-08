import { createHash } from "node:crypto";
import { describe, expect, it } from "bun:test";
import { userGroupId } from "../src/groupId";

describe("userGroupId", () => {
  it("matches the api's group id scheme", () => {
    const app = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const h = createHash("sha256").update("user_1").digest("hex").slice(0, 16);
    expect(userGroupId(app, "user_1")).toBe(`app_aaaaaaaabbbbccccddddeeeeeeeeeeee__u_${h}`);
  });
  it("differs per user and per tenant", () => {
    expect(userGroupId("a-a", "u1")).not.toBe(userGroupId("a-a", "u2"));
    expect(userGroupId("a-a", "u1")).not.toBe(userGroupId("b-b", "u1"));
  });
});
