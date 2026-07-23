import { ExecutionContext } from "@nestjs/common";
import { WsException } from "@nestjs/websockets";
import { Socket } from "socket.io";
import { envs } from "src/config/envs";
import { WsThrottlerGuard } from "./ws-throttler.guard";

describe("WsThrottlerGuard", () => {
  let guard: WsThrottlerGuard;

  const buildContext = (socket: Partial<Socket>): ExecutionContext =>
    ({
      switchToWs: () => ({
        getClient: () => socket,
      }),
    }) as unknown as ExecutionContext;

  const socketForIp = (ip: string): Partial<Socket> =>
    ({
      id: `socket-${ip}`,
      handshake: { address: ip, headers: {}, auth: {} },
    }) as unknown as Socket;

  beforeEach(() => {
    guard = new WsThrottlerGuard();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("should allow requests under the per-minute limit", () => {
    const context = buildContext(socketForIp("10.0.0.1"));

    for (let i = 0; i < envs.wsCreateLimitMin; i++) {
      expect(guard.canActivate(context)).toBe(true);
    }
  });

  it("should throw WsException once the per-minute limit is exceeded", () => {
    const context = buildContext(socketForIp("10.0.0.2"));

    for (let i = 0; i < envs.wsCreateLimitMin; i++) {
      guard.canActivate(context);
    }

    expect(() => guard.canActivate(context)).toThrow(WsException);
  });

  it("should track limits independently per IP", () => {
    const contextA = buildContext(socketForIp("10.0.0.3"));
    const contextB = buildContext(socketForIp("10.0.0.4"));

    for (let i = 0; i < envs.wsCreateLimitMin; i++) {
      guard.canActivate(contextA);
    }

    expect(() => guard.canActivate(contextA)).toThrow(WsException);
    expect(guard.canActivate(contextB)).toBe(true);
  });

  it("should reset the per-minute window after it expires", () => {
    jest.useFakeTimers();
    const context = buildContext(socketForIp("10.0.0.5"));

    for (let i = 0; i < envs.wsCreateLimitMin; i++) {
      guard.canActivate(context);
    }
    expect(() => guard.canActivate(context)).toThrow(WsException);

    jest.setSystemTime(Date.now() + 61_000);

    expect(guard.canActivate(context)).toBe(true);
  });

  it("should throw WsException once the daily limit is exceeded", () => {
    jest.useFakeTimers();
    const context = buildContext(socketForIp("10.0.0.6"));

    for (let i = 0; i < envs.wsCreateLimitDay; i++) {
      guard.canActivate(context);
      // Avanzamos 61s entre requests para no pisar el límite por minuto.
      jest.setSystemTime(Date.now() + 61_000);
    }

    expect(() => guard.canActivate(context)).toThrow(WsException);
  });

  it("should use the first x-forwarded-for value when present", () => {
    const socket = {
      id: "socket-proxy",
      handshake: {
        address: "127.0.0.1",
        headers: { "x-forwarded-for": "203.0.113.9, 10.1.1.1" },
        auth: {},
      },
    } as unknown as Socket;
    const proxiedContext = buildContext(socket);
    const directContext = buildContext(socketForIp("203.0.113.9"));

    for (let i = 0; i < envs.wsCreateLimitMin; i++) {
      guard.canActivate(proxiedContext);
    }

    // La IP real del cliente quedó limitada aunque el proxy cambie de address.
    expect(() => guard.canActivate(directContext)).toThrow(WsException);
  });

  it("should fall back to the socket id when there is no address", () => {
    const socket = {
      id: "fallback-id",
      handshake: { address: "", headers: {}, auth: {} },
    } as unknown as Socket;

    expect(guard.canActivate(buildContext(socket))).toBe(true);
  });
});
