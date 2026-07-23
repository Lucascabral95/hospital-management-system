import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { CreateAppointmentSocketDto, GetAppointmentsDto } from "./dto";
import { Prisma } from "@prisma/client";
import { PrismaService } from "src/prisma/prisma.service";

const LIVE_BOARD_WINDOW_DAYS = 30;
const LIVE_BOARD_MAX_RESULTS = 500;
const MAX_SCHEDULE_AHEAD_DAYS = 90;
// Margen para no rechazar turnos "para hoy" por desfases de reloj entre cliente y servidor.
const PAST_GRACE_MS = 15 * 60 * 1000;

@Injectable()
export class RealtimeService {
  constructor(private readonly prisma: PrismaService) {}

  async create(createAppointmentDto: CreateAppointmentSocketDto) {
    // El canal es público: además del rate limit del gateway, validamos la fecha para que
    // no se pueda ensuciar la analítica con turnos en el pasado o ridículamente lejanos.
    if (createAppointmentDto.scheduledAt) {
      const scheduledAt = new Date(createAppointmentDto.scheduledAt);
      const now = Date.now();

      if (Number.isNaN(scheduledAt.getTime())) {
        throw new BadRequestException("scheduledAt must be a valid date");
      }
      if (scheduledAt.getTime() < now - PAST_GRACE_MS) {
        throw new BadRequestException("scheduledAt cannot be in the past");
      }
      if (scheduledAt.getTime() > now + MAX_SCHEDULE_AHEAD_DAYS * 24 * 60 * 60 * 1000) {
        throw new BadRequestException(`scheduledAt cannot be more than ${MAX_SCHEDULE_AHEAD_DAYS} days ahead`);
      }
    }

    const createdAppointment = await this.prisma.appointment.create({
      data: {
        ...createAppointmentDto,
      },
    });

    return createdAppointment;
  }

  async findAll() {
    const since = new Date();
    since.setDate(since.getDate() - LIVE_BOARD_WINDOW_DAYS);

    try {
      const allAppointments = await this.prisma.appointment.findMany({
        where: {
          OR: [{ status: { not: "COMPLETED" } }, { updatedAt: { gte: since } }],
        },
        take: LIVE_BOARD_MAX_RESULTS,
        orderBy: {
          updatedAt: "desc",
        },
        include: {
          patient: {
            select: {
              id: true,
              name: true,
              last_name: true,
              dni: true,
              date_born: true,
              gender: true,
              phone: true,
              email: true,
              country: true,
              createdAt: true,
            },
          },
        },
      });

      return allAppointments;
    } catch (error) {
      throw new NotFoundException(error.message);
    }
  }

  async findOne(id: number): Promise<GetAppointmentsDto> {
    const findOneRealtime = await this.prisma.appointment.findUnique({
      where: {
        id,
      },
    });

    if (!findOneRealtime) {
      throw new NotFoundException(`Appointment with #${id} not found`);
    }

    return findOneRealtime;
  }

  async updateStatusInProgress(id: number) {
    try {
      return await this.prisma.appointment.update({
        where: {
          id,
        },
        data: {
          status: "IN_PROGRESS",
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new NotFoundException(`Appointment with #${id} not found`);
      }
      throw error;
    }
  }

  async updateStatusCompleted(id: number) {
    try {
      return await this.prisma.appointment.update({
        where: {
          id,
        },
        data: {
          status: "COMPLETED",
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new NotFoundException(`Appointment with #${id} not found`);
      }
      throw error;
    }
  }

  async remove(id: number) {
    try {
      const deletedRealtime = await this.prisma.appointment.delete({
        where: {
          id,
        },
      });

      return {
        message: "Realtime deleted successfully",
        deletedRealtime,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new NotFoundException(`Appointment with #${id} not found`);
      }
      throw error;
    }
  }
}
