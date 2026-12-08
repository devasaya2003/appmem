import { createHash, randomBytes } from "node:crypto";

// SHA-256 is enough: keys are 256-bit random, not human passwords.
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** Key format: agent_<8 char prefix>_<43 char secret>. Prefix is for lookup only. */
export function generateKey() {
  const prefix = randomBytes(6).toString("base64url").slice(0, 8);
  const key = `agent_${prefix}_${randomBytes(32).toString("base64url")}`;
  return { key, prefix, hash: hashKey(key) };
}

export const parsePrefix = (key: string) => /^agent_([A-Za-z0-9_-]{8})_[A-Za-z0-9_-]{43}$/.exec(key)?.[1];
