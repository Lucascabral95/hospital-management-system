import { Socket } from "socket.io";

// Token JWT del handshake: primero en `auth.token` (lo que manda el frontend), si no, header Authorization.
export function extractWsToken(client: Socket): string | undefined {
  const authToken = client.handshake.auth?.token as string | undefined;
  if (authToken) return authToken;

  const header = client.handshake.headers?.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);

  return undefined;
}
