import { Specialty } from "@prisma/client";
import { IsDate, IsEnum, IsNumber, IsOptional, IsPositive } from "class-validator";

// DTO del canal público (página de pacientes). No incluye `status` a propósito:
// el servidor siempre crea el turno como PENDING (default de Prisma) — si el cliente
// pudiera elegirlo, cualquiera podría inyectar COMPLETED/NO_SHOW y falsear la analítica.
export class CreateAppointmentSocketDto {
  @IsNumber()
  @IsPositive()
  patientsId: number;

  @IsNumber()
  @IsPositive()
  @IsOptional()
  doctorId?: number;

  @IsEnum(Specialty)
  @IsOptional()
  specialty: Specialty;

  @IsDate()
  @IsOptional()
  scheduledAt?: Date;
}
