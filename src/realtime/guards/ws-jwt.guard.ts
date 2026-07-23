import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { WsException } from "@nestjs/websockets";
import { Socket } from "socket.io";
import { AccessTokenVerifier } from "src/auth/services/access-token-verifier.service";
import { extractWsToken } from "./ws-token";

@Injectable()
export class WsJwtGuard implements CanActivate {
  constructor(private readonly accessTokenVerifier: AccessTokenVerifier) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const client = context.switchToWs().getClient<Socket>();
    const token = extractWsToken(client);

    if (!token) {
      throw new WsException("Missing authentication token");
    }

    try {
      const payload = await this.accessTokenVerifier.verifyAccess(token);
      client.data.user = payload;
    } catch (error) {
      throw new WsException(error instanceof UnauthorizedException ? error.message : "Invalid or expired token");
    }

    return true;
  }
}
