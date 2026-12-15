import { IsIn, IsOptional } from 'class-validator';
import { SessionStatus } from '../entities/concierge-session.entity';

/**
 * Estados con los que se puede cerrar una sesión: los terminales. `active`
 * no cierra nada (dejaría una sesión "terminada" activa). Los clientes envían
 * `completed` (vigilia-hub) o `completed | cancelled | timeout` (kiosko).
 */
export const END_SESSION_FINAL_STATUSES = [
  SessionStatus.COMPLETED,
  SessionStatus.CANCELLED,
  SessionStatus.TIMEOUT,
] as const;

export class EndSessionDto {
  @IsOptional()
  @IsIn(END_SESSION_FINAL_STATUSES)
  finalStatus?: SessionStatus;
}

export class EndSessionResponseDto {
  sessionId: string;
  status: SessionStatus;
  duration: number; // en segundos
  visitCreated: boolean;
}
