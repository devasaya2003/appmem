import { createHash } from "node:crypto";

// Must stay identical to groupId() in api/src/routes/memories.ts so API and agent share one memory per user.
export const userGroupId = (appId: string, userId: string) =>
  `app_${appId.replaceAll("-", "")}__u_${createHash("sha256").update(userId).digest("hex").slice(0, 16)}`;
