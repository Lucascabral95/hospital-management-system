import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { WsException } from "@nestjs/websockets";
import { Socket } from "socket.io";
import { envs } from "src/config/envs";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
// Techo arbitrario para barrer buckets expirados y no crecer en memoria sin límite.
const SWEEP_THRESHOLD = 5000;

interface Bucket {
  minuteCount: number;
  minuteResetAt: number;
  dayCount: number;
  dayResetAt: number;
}

// El ThrottlerGuard global de @nestjs/throttler sólo aplica a contexto HTTP — los mensajes
// WebSocket lo esquivan. Este guard rate-limita por IP el createAppointment público.
@Injectable()
export class WsThrottlerGuard implements CanActivate {
  private readonly buckets = new Map<string, Bucket>();

  canActivate(context: ExecutionContext): boolean {
    const client = context.switchToWs().getClient<Socket>();
    const ip = this.extractIp(client);
    const now = Date.now();

    this.sweep(now);

    let bucket = this.buckets.get(ip);
    if (!bucket) {
      bucket = { minuteCount: 0, minuteResetAt: now + MINUTE_MS, dayCount: 0, dayResetAt: now + DAY_MS };
      this.buckets.set(ip, bucket);
    }
    if (now >= bucket.minuteResetAt) {
      bucket.minuteCount = 0;
      bucket.minuteResetAt = now + MINUTE_MS;
    }
    if (now >= bucket.dayResetAt) {
      bucket.dayCount = 0;
      bucket.dayResetAt = now + DAY_MS;
    }

    bucket.minuteCount += 1;
    bucket.dayCount += 1;

    if (bucket.minuteCount > envs.wsCreateLimitMin || bucket.dayCount > envs.wsCreateLimitDay) {
      throw new WsException("Too many appointment requests, please try again later");
    }

    return true;
  }

  private extractIp(client: Socket): string {
    const forwarded = client.handshake.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.length > 0) {
      return forwarded.split(",")[0].trim();
    }
    return client.handshake.address || client.id;
  }

  private sweep(now: number): void {
    if (this.buckets.size < SWEEP_THRESHOLD) return;
    for (const [ip, bucket] of this.buckets) {
      if (now >= bucket.dayResetAt) this.buckets.delete(ip);
    }
  }
}
