import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import {
  AuditAction,
  AuditModule,
} from '../../audit/entities/audit-log.entity';
import { Camera } from '../../cameras/entities/camera.entity';
import { errorMessage } from '../../common/utils/error-message.util';
import { Hub, HubType } from '../../hub/entities/hub.entity';

/**
 * Entrance cameras of a kiosk (docs/modulos/kiosco-voz-gpt-live.md §17,
 * "Cámaras de la entrada"). The list lives on the kiosk's `Hub`
 * (`entranceCameraIds`, ordered): the kiosk IS the entrance the visitor is
 * standing at (a fixed web kiosk, or the printed QR of the virtual kiosk), and
 * there is no separate "access" entity in the model (`Hub.config.accessType`
 * is only the door a module opens).
 */

/** Kiosk types that can hold a direct call (a browser with a microphone). */
export const ENTRANCE_CAMERA_KIOSK_TYPES: readonly HubType[] = [
  HubType.WEB_KIOSK,
  HubType.VIRTUAL_KIOSK,
];

/** Most cameras a kiosk can list (the resident switches between them on a phone). */
export const MAX_ENTRANCE_CAMERAS = 6;

/** A camera the resident can watch during the call. */
export interface EntranceCamera {
  id: string;
  name: string;
}

/** A kiosk of the condominium with its entrance cameras (administrator's view). */
export interface EntranceCameraKiosk {
  /** `Hub.id` (uuid). */
  id: string;
  type: HubType;
  location: string;
  active: boolean;
  /** Ordered; only cameras that still exist, are active and belong to the condominium. */
  cameraIds: string[];
}

/** `GET /concierge/entrance-cameras`. */
export interface EntranceCamerasOverview {
  kiosks: EntranceCameraKiosk[];
  /** Active cameras of the condominium the administrator can choose from. */
  cameras: EntranceCamera[];
}

/** Ids, in the given order, of the cameras present in `byId`. */
function keepKnown(
  ids: readonly string[],
  byId: ReadonlyMap<string, Camera>,
): string[] {
  return ids.filter((id) => byId.has(id));
}

@Injectable()
export class EntranceCamerasService {
  private readonly logger = new Logger(EntranceCamerasService.name);

  constructor(
    @InjectRepository(Hub) private readonly hubRepository: Repository<Hub>,
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Cameras of the entrance of the kiosk that started a session
   * (`ConciergeSession.hubId` = `Hub.hubId`), in the administrator's order.
   * Only active cameras of the same condominium. Unknown hub, another
   * condominium or a non-kiosk hub: empty.
   */
  async forSessionHub(
    organizationId: string,
    hubId: string | null,
  ): Promise<EntranceCamera[]> {
    if (!hubId) {
      return [];
    }
    const hub = await this.hubRepository.findOne({
      where: {
        hubId,
        organizationId,
        type: In([...ENTRANCE_CAMERA_KIOSK_TYPES]),
      },
      select: { id: true, entranceCameraIds: true },
    });
    const ids = hub?.entranceCameraIds ?? [];
    if (ids.length === 0) {
      return [];
    }
    const byId = await this.activeCamerasById(organizationId, ids);
    return keepKnown(ids, byId).map((id) => ({
      id,
      name: byId.get(id)?.name ?? '',
    }));
  }

  /**
   * Re-check on EVERY entrance camera request of a direct call (the list was
   * frozen when the call started): is `cameraId` still in the CURRENT list of
   * the kiosk and still an active, existing camera of the condominium? Two
   * indexed single-row reads. No kiosk (`hubId` null): never.
   */
  async isStillEntranceCamera(
    organizationId: string,
    hubId: string | null,
    cameraId: string,
  ): Promise<boolean> {
    if (!hubId) {
      return false;
    }
    const hub = await this.hubRepository.findOne({
      where: {
        hubId,
        organizationId,
        type: In([...ENTRANCE_CAMERA_KIOSK_TYPES]),
      },
      select: { id: true, entranceCameraIds: true },
    });
    if (!(hub?.entranceCameraIds ?? []).includes(cameraId)) {
      return false;
    }
    return this.cameraRepository.exists({
      where: { id: cameraId, organizationId, active: true },
    });
  }

  /** Administrator's view: the condominium's kiosks and the cameras to choose from. */
  async overview(organizationId: string): Promise<EntranceCamerasOverview> {
    const [hubs, cameras] = await Promise.all([
      this.hubRepository.find({
        where: {
          organizationId,
          type: In([...ENTRANCE_CAMERA_KIOSK_TYPES]),
        },
        order: { createdAt: 'ASC' },
      }),
      this.cameraRepository.find({
        where: { organizationId, active: true },
        select: { id: true, name: true },
        order: { name: 'ASC' },
      }),
    ]);
    const byId = new Map(cameras.map((camera) => [camera.id, camera]));
    return {
      kiosks: hubs.map((hub) => this.toKiosk(hub, byId)),
      cameras: cameras.map((camera) => ({ id: camera.id, name: camera.name })),
    };
  }

  /**
   * Replaces the entrance cameras of one kiosk of the condominium. Every id
   * must be an active camera of the same condominium (400 otherwise; the
   * message never says which camera exists elsewhere). Audited (old and new
   * lists).
   */
  async setForKiosk(
    organizationId: string,
    kioskId: string,
    cameraIds: readonly string[],
    actorUserId: string,
  ): Promise<EntranceCameraKiosk> {
    const hub = await this.hubRepository.findOne({
      where: {
        id: kioskId,
        organizationId,
        type: In([...ENTRANCE_CAMERA_KIOSK_TYPES]),
      },
    });
    if (!hub) {
      throw new NotFoundException('Kiosco no encontrado');
    }
    const unique = [...new Set(cameraIds)];
    if (unique.length !== cameraIds.length) {
      throw new BadRequestException('Una cámara no puede repetirse');
    }
    if (unique.length > MAX_ENTRANCE_CAMERAS) {
      throw new BadRequestException(
        `Puedes elegir hasta ${MAX_ENTRANCE_CAMERAS} cámaras`,
      );
    }
    const byId = await this.activeCamerasById(organizationId, unique);
    if (byId.size !== unique.length) {
      throw new BadRequestException(
        'Solo puedes elegir cámaras activas de tu condominio',
      );
    }
    const previous = [...(hub.entranceCameraIds ?? [])];
    await this.hubRepository.update(
      { id: hub.id },
      { entranceCameraIds: unique },
    );
    hub.entranceCameraIds = unique;
    await this.audit(hub, previous, unique, actorUserId);
    return this.toKiosk(hub, byId);
  }

  private toKiosk(
    hub: Hub,
    byId: ReadonlyMap<string, Camera>,
  ): EntranceCameraKiosk {
    return {
      id: hub.id,
      type: hub.type,
      location: hub.location,
      active: hub.active,
      cameraIds: keepKnown(hub.entranceCameraIds ?? [], byId),
    };
  }

  private async activeCamerasById(
    organizationId: string,
    ids: readonly string[],
  ): Promise<Map<string, Camera>> {
    if (ids.length === 0) {
      return new Map();
    }
    const cameras = await this.cameraRepository.find({
      where: { id: In([...ids]), organizationId, active: true },
      select: { id: true, name: true },
    });
    return new Map(cameras.map((camera) => [camera.id, camera]));
  }

  /** Best-effort: a failed audit does not undo the change. */
  private async audit(
    hub: Hub,
    previous: string[],
    next: string[],
    actorUserId: string,
  ): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.UPDATE,
        userId: actorUserId,
        organizationId: hub.organizationId,
        entityType: 'Hub',
        entityId: hub.id,
        entityLabel: hub.location,
        oldValue: { entranceCameraIds: previous },
        newValue: { entranceCameraIds: next },
        description: 'Cámaras de la entrada del kiosco actualizadas',
      });
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo auditar el cambio de cámaras de la entrada (kiosco ${hub.id}): ${errorMessage(error)}`,
      );
    }
  }
}
