import {
  WebSocketGateway,
  SubscribeMessage,
  MessageBody,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
} from "@nestjs/websockets";
import { RealtimeService } from "./realtime.service";
import { Server, Socket } from "socket.io";
import { BeforeApplicationShutdown, Logger, UseGuards, UsePipes, ValidationPipe } from "@nestjs/common";
import { CreateAppointmentSocketDto } from "./dto";
import { envs } from "src/config/envs";
import { WsJwtGuard } from "./guards/ws-jwt.guard";
import { WsThrottlerGuard } from "./guards/ws-throttler.guard";
import { extractWsToken } from "./guards/ws-token";
import { AccessTokenVerifier } from "src/auth/services/access-token-verifier.service";
import { AppointmentsService } from "src/appointments/appointments.service";
import { RescheduleAppointmentDto } from "src/appointments/dto";
import { NotificationsService } from "src/notifications/notifications.service";

const STAFF_ROOM = "staff";

@WebSocketGateway({
  cors: {
    origin: envs.corsOrigins,
    credentials: true,
    methods: ["GET", "POST", "DELETE", "PATCH"],
    allowedHeaders: ["Content-Type", "Authorization"],
  },
  transports: ["websocket"],
  allowUpgrades: false,
  perMessageDeflate: false,
})
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }),
)
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect, BeforeApplicationShutdown {
  private readonly logger = new Logger("AppintmentsGateway");

  constructor(
    private readonly realtimeService: RealtimeService,
    private readonly appointmentsService: AppointmentsService,
    private readonly notificationsService: NotificationsService,
    private readonly accessTokenVerifier: AccessTokenVerifier,
  ) {}

  // Los sockets con token válido (staff) se unen al room "staff": todos los eventos de turnos
  // se emiten sólo a ese room. Los visitantes anónimos de la página pública quedan conectados
  // (pueden pedir un turno) pero no reciben datos operativos en tiempo real.
  async handleConnection(client: Socket) {
    this.logger.log("Client connected", client.id);

    const token = extractWsToken(client);
    if (!token) return;

    try {
      const payload = await this.accessTokenVerifier.verifyAccess(token);
      client.data.user = payload;
      await client.join(STAFF_ROOM);
    } catch {
      // Token inválido/vencido: sigue conectado como anónimo (flujo público).
    }
  }

  handleDisconnect(client: Socket) {
    this.logger.log("Client disconnected", client.id);
  }

  @WebSocketServer() server: Server;

  // Corre antes de que Nest cierre el server HTTP (y, con él, el de Socket.IO vía el IoAdapter),
  // así que todavía hay tiempo de avisar a los clientes y desconectarlos antes de que
  // PrismaService se desconecte en onApplicationShutdown.
  beforeApplicationShutdown() {
    if (!this.server) return;
    this.server.emit("server:shutdown");
    this.server.disconnectSockets(true);
  }

  // Public on purpose: the unauthenticated patient page (/appointments/patient) requests appointments this way.
  // Rate-limited per IP: the global ThrottlerGuard only applies to HTTP, not to WS messages.
  @UseGuards(WsThrottlerGuard)
  @SubscribeMessage("createAppointment")
  async create(@MessageBody() createRealtimeDto: CreateAppointmentSocketDto) {
    const createdAppointment = await this.realtimeService.create(createRealtimeDto);
    this.server.to(STAFF_ROOM).emit("createdAppointments", createdAppointment);

    if (createdAppointment.doctorId) {
      this.notificationsService
        .notifyDoctorOfAppointment(
          createdAppointment.doctorId,
          createdAppointment.id,
          "Nuevo turno agendado",
          `Se agendó un nuevo turno de ${createdAppointment.specialty} para el ${new Date(
            createdAppointment.scheduledAt,
          ).toLocaleString("es-AR")}.`,
        )
        .catch(() => this.logger.warn("Could not notify doctor of new appointment"));
    }

    return createdAppointment;
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage("getAppointments")
  async findAll(@ConnectedSocket() socket: Socket) {
    const results = await this.realtimeService.findAll();
    socket.emit("getAppointments", results);

    return results;
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage("updateStatusInProgress")
  async updateStatusInProgress(@MessageBody() id: number) {
    const updated = await this.realtimeService.updateStatusInProgress(id);
    this.server.to(STAFF_ROOM).emit("updatedAppointmentStatusInProgress", updated.id);

    return updated;
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage("updateStatusCompleted")
  async updateStatusCompleted(@MessageBody() id: number) {
    const updated = await this.realtimeService.updateStatusCompleted(id);
    this.server.to(STAFF_ROOM).emit("updatedAppointmentStatusCompleted", updated.id);

    return updated;
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage("removeAppointment")
  async remove(@MessageBody() id: number) {
    const result = await this.realtimeService.remove(id);
    this.server.to(STAFF_ROOM).emit("deletedAppointment", id);

    return result;
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage("cancelAppointment")
  async cancel(@MessageBody() id: number) {
    const updated = await this.appointmentsService.cancel(id);
    this.server.to(STAFF_ROOM).emit("cancelledAppointment", updated.id);

    return updated;
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage("rescheduleAppointment")
  async reschedule(@MessageBody() payload: { id: number } & RescheduleAppointmentDto) {
    const updated = await this.appointmentsService.reschedule(payload.id, payload.scheduledAt);
    this.server.to(STAFF_ROOM).emit("rescheduledAppointment", updated);

    return updated;
  }
}
