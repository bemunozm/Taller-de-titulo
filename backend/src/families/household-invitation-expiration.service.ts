import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { householdInvitationAuditSnapshot } from '../audit/audit-snapshots';
import {
  HouseholdInvitationsService,
  INVITATION_EXPIRATION_DAYS,
} from './household-invitations.service';

/**
 * Nombre del cron: con nombre, `scheduled-jobs.boot.spec.ts` comprueba que
 * quedó registrado (un `@Cron` en un provider no estático se descarta en
 * silencio). Este servicio solo depende de providers estáticos.
 */
export const HOUSEHOLD_INVITATION_EXPIRATION_CRON_JOB =
  'household-invitations.expire';

/**
 * Barrido horario: una solicitud de invitación `pending` por más de
 * `INVITATION_EXPIRATION_DAYS` días pasa a `expired`, se avisa al titular
 * (`HouseholdInvitationsService.expireStale`) y cada una queda en la auditoría
 * (`FAMILIES` / `INVITATION_EXPIRE`, sin actor: la hace el sistema).
 */
@Injectable()
export class HouseholdInvitationExpirationService {
  private readonly logger = new Logger(
    HouseholdInvitationExpirationService.name,
  );

  constructor(
    private readonly invitationsService: HouseholdInvitationsService,
    private readonly auditService: AuditService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, {
    name: HOUSEHOLD_INVITATION_EXPIRATION_CRON_JOB,
  })
  async expireStaleInvitations(): Promise<void> {
    try {
      const expired = await this.invitationsService.expireStale();
      for (const invitation of expired) {
        await this.recordAudit(invitation);
      }
      if (expired.length > 0) {
        this.logger.log(
          `${expired.length} solicitud(es) de invitación vencieron (más de ${INVITATION_EXPIRATION_DAYS} días sin respuesta)`,
        );
      }
    } catch (error) {
      this.logger.error(
        'No se pudo vencer las solicitudes de invitación',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async recordAudit(invitation: {
    id: string;
    organizationId: string;
    familyId: string;
    requestedById: string | null;
  }): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.FAMILIES,
        action: AuditAction.INVITATION_EXPIRE,
        entityType: 'HouseholdInvitation',
        entityId: invitation.id,
        organizationId: invitation.organizationId,
        newValue: householdInvitationAuditSnapshot({
          id: invitation.id,
          organizationId: invitation.organizationId,
          familyId: invitation.familyId,
          requestedById: invitation.requestedById,
          status: 'expired',
        }),
        description: 'Solicitud de invitación vencida por falta de respuesta',
      });
    } catch (error) {
      this.logger.error(
        `No se pudo registrar en la auditoría el vencimiento de ${invitation.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
