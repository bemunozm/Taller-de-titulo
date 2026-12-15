import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'node:crypto';
import { type DataSource, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import {
  AuditAction,
  AuditModule,
} from '../../audit/entities/audit-log.entity';
import { errorMessage } from '../../common/utils/error-message.util';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import { findCondominiumName } from './condominium-name';
import { VirtualHubStateCache } from './virtual-hub-state-cache';
import { VisitorGateway } from './visitor.gateway';

/** Estado del acceso virtual de un condominio, tal como lo ve su administrador. */
export interface VirtualAccessStatus {
  /** Nombre público del condominio (el mismo de `POST /concierge/visitor/sessions`). */
  condominiumName: string;
  enabled: boolean;
  /** Token que codifica el QR del afiche; `null` si está deshabilitado o nunca se activó. */
  accessToken: string | null;
  /** Cuándo se creó el acceso virtual del condominio; `null` si nunca se activó. */
  createdAt: string | null;
  /** Última rotación del token (ISO 8601); `null` si nunca se rotó. */
  rotatedAt: string | null;
}

type VirtualAccessOperation = 'enable' | 'rotate' | 'disable';

const POSTGRES_UNIQUE_VIOLATION = '23505';

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const code: unknown = (error.driverError as { code?: unknown } | undefined)
    ?.code;
  return code === POSTGRES_UNIQUE_VIOLATION;
}

function newAccessToken(): string {
  return randomBytes(16).toString('base64url');
}

/**
 * Gestión del acceso virtual (kiosco virtual) por el administrador del
 * condominio: un `Hub` `virtual-kiosk` por condominio con su
 * `publicAccessToken`.
 *
 *  - `enable`: crea el hub si no existe o lo reactiva con un token NUEVO;
 *    idempotente (si ya está activo, no cambia nada).
 *  - `rotate`: token nuevo; el afiche anterior y TODAS las sesiones de
 *    visitante vigentes dejan de servir al instante (la huella del token
 *    cambia y se invalida la caché del guard); además se cortan sus sockets
 *    `/visitor` y sus llamadas de voz en curso.
 *  - `disable`: desactivación lógica (`active = false`); se borra el token para
 *    que reactivar no reviva el afiche ni las sesiones previas.
 *
 * Cada cambio se audita (quién, cuándo, qué operación): NUNCA el token, ni en
 * la auditoría ni en los logs.
 */
@Injectable()
export class VirtualAccessService {
  private readonly logger = new Logger(VirtualAccessService.name);

  constructor(
    @InjectRepository(Hub) private readonly hubRepository: Repository<Hub>,
    private readonly stateCache: VirtualHubStateCache,
    private readonly auditService: AuditService,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly visitorGateway: VisitorGateway,
  ) {}

  async getStatus(organizationId: string): Promise<VirtualAccessStatus> {
    return this.toStatus(organizationId, await this.findHub(organizationId));
  }

  async enable(
    organizationId: string,
    actorUserId: string,
  ): Promise<VirtualAccessStatus> {
    const existing = await this.findHub(organizationId);
    if (existing?.active && existing.publicAccessToken) {
      return this.toStatus(organizationId, existing);
    }

    const now = new Date();
    let hub: Hub;
    let created = false;
    if (existing) {
      existing.active = true;
      existing.publicAccessToken = newAccessToken();
      existing.publicAccessTokenRotatedAt = now;
      hub = await this.hubRepository.save(existing);
    } else {
      try {
        hub = await this.hubRepository.save(
          this.hubRepository.create({
            hubId: `vk-${organizationId}`,
            type: HubType.VIRTUAL_KIOSK,
            organizationId,
            secretHash: null,
            location: 'Acceso virtual (QR impreso)',
            description: null,
            active: true,
            config: null,
            publicAccessToken: newAccessToken(),
            publicAccessTokenRotatedAt: null,
          }),
        );
        created = true;
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
        // Carrera con otro `enable` del mismo condominio: gana el primero.
        const winner = await this.findHub(organizationId);
        if (!winner) {
          throw error;
        }
        return this.toStatus(organizationId, winner);
      }
    }
    this.stateCache.invalidate(hub.hubId);
    await this.audit(
      created ? AuditAction.CREATE : AuditAction.UPDATE,
      'enable',
      hub,
      actorUserId,
    );
    return this.toStatus(organizationId, hub);
  }

  async rotate(
    organizationId: string,
    actorUserId: string,
  ): Promise<VirtualAccessStatus> {
    const hub = await this.findHub(organizationId);
    if (!hub?.active) {
      // Rotar un acceso inexistente o deshabilitado no tiene sentido: primero se activa.
      return this.toStatus(organizationId, hub);
    }
    hub.publicAccessToken = newAccessToken();
    hub.publicAccessTokenRotatedAt = new Date();
    const saved = await this.hubRepository.save(hub);
    this.revokeSessions(saved.hubId, 'rotate');
    await this.audit(AuditAction.UPDATE, 'rotate', saved, actorUserId);
    return this.toStatus(organizationId, saved);
  }

  async disable(
    organizationId: string,
    actorUserId: string,
  ): Promise<VirtualAccessStatus> {
    const hub = await this.findHub(organizationId);
    if (!hub?.active) {
      return this.toStatus(organizationId, hub);
    }
    hub.active = false;
    hub.publicAccessToken = null;
    const saved = await this.hubRepository.save(hub);
    this.revokeSessions(saved.hubId, 'disable');
    await this.audit(AuditAction.UPDATE, 'disable', saved, actorUserId);
    return this.toStatus(organizationId, saved);
  }

  /**
   * The previous poster stops working NOW: the guard cache forgets the hub (so
   * every HTTP request re-reads it), and the visitor sockets and voice calls of
   * that hub are cut (`VisitorGateway.revokeHub` -> `LiveCallRegistry`).
   */
  private revokeSessions(
    hubId: string,
    operation: VirtualAccessOperation,
  ): void {
    this.stateCache.invalidate(hubId);
    try {
      this.visitorGateway.revokeHub(hubId, operation);
    } catch (error) {
      this.logger.error(
        `No se pudieron cortar los sockets del acceso virtual ${hubId}: ${errorMessage(error)}`,
      );
    }
  }

  private findHub(organizationId: string): Promise<Hub | null> {
    return this.hubRepository.findOne({
      where: { organizationId, type: HubType.VIRTUAL_KIOSK },
    });
  }

  private async toStatus(
    organizationId: string,
    hub: Hub | null,
  ): Promise<VirtualAccessStatus> {
    // Sin nombre (organización inexistente) se devuelve '': el campo siempre es string.
    const condominiumName =
      (await findCondominiumName(this.dataSource, organizationId)) ?? '';
    if (!hub) {
      return {
        condominiumName,
        enabled: false,
        accessToken: null,
        createdAt: null,
        rotatedAt: null,
      };
    }
    return {
      condominiumName,
      enabled: hub.active && hub.publicAccessToken !== null,
      accessToken: hub.active ? hub.publicAccessToken : null,
      createdAt: hub.createdAt.toISOString(),
      rotatedAt: hub.publicAccessTokenRotatedAt?.toISOString() ?? null,
    };
  }

  /** Auditoría best-effort: un fallo al registrar no deshace el cambio ya hecho. */
  private async audit(
    action: AuditAction,
    operation: VirtualAccessOperation,
    hub: Hub,
    actorUserId: string,
  ): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.DIGITAL_CONCIERGE,
        action,
        userId: actorUserId,
        organizationId: hub.organizationId,
        entityId: hub.id,
        entityType: 'VirtualAccess',
        entityLabel: 'Acceso virtual',
        newValue: { operation, hubId: hub.hubId, active: hub.active },
        description: `Acceso virtual del condominio: ${operation}`,
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo auditar la operación ${operation} del acceso virtual (hub ${hub.hubId}): ${errorMessage(error)}`,
      );
    }
  }
}
