import type { AuthFn } from "eve/channels/auth";
import type { TokenStore } from "./tokenStore";

type Deps = { resolveKey: (bearer: string) => Promise<{ appId: string } | null>; tokenStore: TokenStore };

/** App API key + x-user-id (trusted only because the key is valid). Returning null makes eve answer 401. */
export const createAuth = ({ resolveKey, tokenStore }: Deps): AuthFn<Request> =>
  async (request) => {
    const bearer = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    const userId = request.headers.get("x-user-id")?.trim();
    if (!bearer || !userId || userId.length > 256) return null;
    const key = await resolveKey(bearer);
    if (!key) return null;
    const principalId = `${key.appId}:${userId}`;
    const userToken = request.headers.get("x-user-token");
    if (userToken) tokenStore.set(principalId, userToken);
    return {
      authenticator: "appmem",
      issuer: "appmem",
      principalType: "user",
      principalId,
      subject: userId,
      attributes: { tenantId: key.appId, userId },
    };
  };
