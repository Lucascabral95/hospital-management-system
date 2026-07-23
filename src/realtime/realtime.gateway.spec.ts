import { Test, TestingModule } from "@nestjs/testing";
import { RealtimeGateway } from "./realtime.gateway";
import { RealtimeService } from "./realtime.service";
import { WsJwtGuard } from "./guards/ws-jwt.guard";
import { AccessTokenVerifier } from "src/auth/services/access-token-verifier.service";
import { AppointmentsService } from "src/appointments/appointments.service";
import { NotificationsService } from "src/notifications/notifications.service";
import { CreateAppointmentSocketDto } from "./dto";
import { Server, Socket } from "socket.io";

describe("RealtimeGateway", () => {
  let gateway: RealtimeGateway;
  let service: RealtimeService;
  let appointmentsService: AppointmentsService;

  const mockRealtimeService = {
    create: jest.fn(),
    findAll: jest.fn(),
    updateStatusInProgress: jest.fn(),
    updateStatusCompleted: jest.fn(),
    remove: jest.fn(),
  };

  const mockAppointmentsService = {
    cancel: jest.fn(),
    reschedule: jest.fn(),
  };

  const mockNotificationsService = {
    notifyDoctorOfAppointment: jest.fn().mockResolvedValue(null),
  };

  const mockAccessTokenVerifier = {
    verifyAccess: jest.fn(),
  };

  // Emisor del room "staff": this.server.to("staff").emit(...)
  const mockRoomEmitter = {
    emit: jest.fn(),
  };

  // Mock del servidor WebSocket (this.server)
  const mockServer = {
    emit: jest.fn(),
    to: jest.fn().mockReturnValue(mockRoomEmitter),
  };

  // Mock del socket cliente (client)
  const mockSocket = {
    emit: jest.fn(),
    id: "mock-client-id",
    join: jest.fn(),
    data: {} as Record<string, unknown>,
    handshake: { auth: {} as Record<string, unknown>, headers: {} as Record<string, unknown> },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RealtimeGateway,
        { provide: RealtimeService, useValue: mockRealtimeService },
        { provide: AppointmentsService, useValue: mockAppointmentsService },
        { provide: NotificationsService, useValue: mockNotificationsService },
        WsJwtGuard,
        { provide: AccessTokenVerifier, useValue: mockAccessTokenVerifier },
      ],
    }).compile();

    gateway = module.get<RealtimeGateway>(RealtimeGateway);
    service = module.get<RealtimeService>(RealtimeService);
    appointmentsService = module.get<AppointmentsService>(AppointmentsService);

    // Asignamos el mock del servidor a la propiedad del gateway
    gateway.server = mockServer as unknown as Server;

    // Estado limpio del socket entre tests
    mockSocket.data = {};
    mockSocket.handshake = { auth: {}, headers: {} };

    // Silenciar el logger para no ensuciar la consola
    jest.spyOn(gateway["logger"], "log").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("should be defined", () => {
    expect(gateway).toBeDefined();
  });

  describe("handleConnection", () => {
    it("should log connection", async () => {
      const spy = jest.spyOn(gateway["logger"], "log");
      await gateway.handleConnection(mockSocket as unknown as Socket);
      expect(spy).toHaveBeenCalledWith("Client connected", mockSocket.id);
    });

    it("should not join the staff room when there is no token (anonymous public page)", async () => {
      await gateway.handleConnection(mockSocket as unknown as Socket);

      expect(mockAccessTokenVerifier.verifyAccess).not.toHaveBeenCalled();
      expect(mockSocket.join).not.toHaveBeenCalled();
    });

    it("should join the staff room when the handshake token is valid", async () => {
      const payload = { id: 1, full_name: "Dr. House", email: "h@x.com", role: "DOCTOR", is_active: true };
      mockSocket.handshake.auth = { token: "valid-token" };
      mockAccessTokenVerifier.verifyAccess.mockResolvedValue(payload);

      await gateway.handleConnection(mockSocket as unknown as Socket);

      expect(mockAccessTokenVerifier.verifyAccess).toHaveBeenCalledWith("valid-token");
      expect(mockSocket.data.user).toEqual(payload);
      expect(mockSocket.join).toHaveBeenCalledWith("staff");
    });

    it("should stay anonymous (and not throw) when the token is invalid or expired", async () => {
      mockSocket.handshake.auth = { token: "bad-token" };
      mockAccessTokenVerifier.verifyAccess.mockRejectedValue(new Error("Invalid or expired token"));

      await expect(gateway.handleConnection(mockSocket as unknown as Socket)).resolves.toBeUndefined();
      expect(mockSocket.join).not.toHaveBeenCalled();
    });
  });

  describe("handleDisconnect", () => {
    it("should log disconnection", () => {
      const spy = jest.spyOn(gateway["logger"], "log");
      gateway.handleDisconnect(mockSocket as unknown as Socket);
      expect(spy).toHaveBeenCalledWith("Client disconnected", mockSocket.id);
    });
  });

  describe("create", () => {
    it("should create appointment, emit event and notify the assigned doctor", async () => {
      const dto: CreateAppointmentSocketDto = { patientsId: 1, doctorId: 2, specialty: "Cardiology" } as any;
      const created = { id: 1, ...dto, scheduledAt: new Date() };

      mockRealtimeService.create.mockResolvedValue(created);

      const result = await gateway.create(dto);

      expect(service.create).toHaveBeenCalledWith(dto);
      // Verifica que emita sólo al room de staff (no a sockets anónimos)
      expect(mockServer.to).toHaveBeenCalledWith("staff");
      expect(mockRoomEmitter.emit).toHaveBeenCalledWith("createdAppointments", created);
      expect(mockNotificationsService.notifyDoctorOfAppointment).toHaveBeenCalledWith(
        2,
        1,
        expect.any(String),
        expect.any(String),
      );
      expect(result).toEqual(created);
    });

    it("should not attempt to notify when the appointment has no doctor assigned", async () => {
      const dto: CreateAppointmentSocketDto = { patientsId: 1 } as any;
      const created = { id: 1, ...dto, doctorId: null };

      mockRealtimeService.create.mockResolvedValue(created);

      await gateway.create(dto);

      expect(mockNotificationsService.notifyDoctorOfAppointment).not.toHaveBeenCalled();
    });
  });

  describe("findAll", () => {
    it("should return all appointments and emit to specific socket", async () => {
      const appointments = [{ id: 1 }];
      mockRealtimeService.findAll.mockResolvedValue(appointments);

      const result = await gateway.findAll(mockSocket as unknown as Socket);

      expect(service.findAll).toHaveBeenCalled();
      // Verifica que emita solo al socket que lo pidió
      expect(mockSocket.emit).toHaveBeenCalledWith("getAppointments", appointments);
      expect(result).toEqual(appointments);
    });
  });

  describe("updateStatusInProgress", () => {
    it("should update status and emit event", async () => {
      const id = 1;
      const updated = { id, status: "IN_PROGRESS" };
      mockRealtimeService.updateStatusInProgress.mockResolvedValue(updated);

      const result = await gateway.updateStatusInProgress(id);

      expect(mockServer.to).toHaveBeenCalledWith("staff");
      expect(mockRoomEmitter.emit).toHaveBeenCalledWith("updatedAppointmentStatusInProgress", id);
      expect(service.updateStatusInProgress).toHaveBeenCalledWith(id);
      expect(result).toEqual(updated);
    });
  });

  describe("updateStatusCompleted", () => {
    it("should update status and emit event", async () => {
      const id = 1;
      const updated = { id, status: "COMPLETED" };
      mockRealtimeService.updateStatusCompleted.mockResolvedValue(updated);

      const result = await gateway.updateStatusCompleted(id);

      expect(mockServer.to).toHaveBeenCalledWith("staff");
      expect(mockRoomEmitter.emit).toHaveBeenCalledWith("updatedAppointmentStatusCompleted", id);
      expect(service.updateStatusCompleted).toHaveBeenCalledWith(id);
      expect(result).toEqual(updated);
    });
  });

  describe("remove", () => {
    it("should remove appointment and emit event", async () => {
      const id = 1;
      const response = { message: "Deleted", deletedRealtime: { id } };
      mockRealtimeService.remove.mockResolvedValue(response);

      const result = await gateway.remove(id);

      expect(mockServer.to).toHaveBeenCalledWith("staff");
      expect(mockRoomEmitter.emit).toHaveBeenCalledWith("deletedAppointment", id);
      expect(service.remove).toHaveBeenCalledWith(id);
      expect(result).toEqual(response);
    });
  });

  describe("cancel", () => {
    it("should cancel appointment and emit event", async () => {
      const id = 1;
      const updated = { id, status: "CANCELLED" };
      mockAppointmentsService.cancel.mockResolvedValue(updated);

      const result = await gateway.cancel(id);

      expect(appointmentsService.cancel).toHaveBeenCalledWith(id);
      expect(mockServer.to).toHaveBeenCalledWith("staff");
      expect(mockRoomEmitter.emit).toHaveBeenCalledWith("cancelledAppointment", id);
      expect(result).toEqual(updated);
    });
  });

  describe("reschedule", () => {
    it("should reschedule appointment and emit event", async () => {
      const payload = { id: 1, scheduledAt: "2026-08-02T11:00:00.000Z" };
      const updated = { id: 1, status: "SCHEDULED", scheduledAt: payload.scheduledAt };
      mockAppointmentsService.reschedule.mockResolvedValue(updated);

      const result = await gateway.reschedule(payload);

      expect(appointmentsService.reschedule).toHaveBeenCalledWith(payload.id, payload.scheduledAt);
      expect(mockServer.to).toHaveBeenCalledWith("staff");
      expect(mockRoomEmitter.emit).toHaveBeenCalledWith("rescheduledAppointment", updated);
      expect(result).toEqual(updated);
    });
  });
});
