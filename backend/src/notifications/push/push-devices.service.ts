import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, LessThan, Repository } from 'typeorm';
import { isUniqueViolation } from '../../common/utils/unique-violation.util';
import { errorMessage } from '../../common/utils/error-message.util';
import { PushDevice } from '../entities/push-device.entity';
import {
  AUTH_SECRET_PATTERN,
  P256DH_PATTERN,
  normalizePushEndpoint,
} from './push-endpoint-policy';
import { describeUserAgent } from './user-agent-label';
import type { PushSubscriptionData } from './web-push.client';

/** Equipos activos por usuario. */
export const MAX_PUSH_DEVICES_PER_USER = 10;

/** Rechazos permanentes seguidos (sin ningún envío correcto entre medio) que dan de baja un equipo. */
export const MAX_CONSECUTIVE_PUSH_FAILURES = 8;

/** Días sin actividad (registro o envío correcto) tras los que un equipo se da de baja. */
export const PUSH_DEVICE_INACTIVE_DAYS = 60;

/** 409 al registrar un endpoint que ya es de otro usuario con claves distintas (no dice de quién). */
export const PUSH_ENDPOINT_CONFLICT_MESSAGE =
  'No se pudieron activar los avisos en este equipo. Desactívalos desde el navegador y vuelve a activarlos.';

/** Nombre del cron de bajas por inactividad (ver `scheduled-jobs.boot.spec.ts`). */
export const PUSH_DEVICES_CRON_JOB = 'push-devices.inactive';

/**
 * Equipo tal como lo ve su dueño. NUNCA incluye el endpoint ni las claves de
 * la suscripción: son la capacidad de enviarle avisos.
 */
export interface PushDeviceListItem {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  lastSuccessAt: string | null;
}

/** Equipo devuelto al registrar o al identificar el de ESTE navegador (`current: true`). */
export interface PushDeviceView extends PushDeviceListItem {
  current: boolean;
}

/** Quien registra el equipo. */
export interface PushDeviceOwner {
  id: string;
  /** Condominio actual del usuario (`null`: super administrador). */
  organizationId: string | null;
}

/** Equipo al que se le puede enviar ahora (ver `findDeliverableDevices`). */
export interface DeliverableDevice extends PushSubscriptionData {
  id: string;
  userId: string;
}

interface DeliverableRow {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

@Injectable()
export class PushDevicesService {
  private readonly logger = new Logger(PushDevicesService.name);

  constructor(
    @InjectRepository(PushDevice)
    private readonly devices: Repository<PushDevice>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /**
   * Alta o actualización IDEMPOTENTE por endpoint. Si el endpoint ya existe
   * (incluso dado de baja) la fila se reactiva y se refrescan sus claves.
   *
   * Un endpoint que ya es de OTRO usuario solo se traspasa si `p256dh` y `auth`
   * coinciden exactamente con lo guardado: es la prueba de que quien lo
   * registra tiene la MISMA suscripción (p. ej. la tablet compartida de
   * conserjería cuando entra otra persona). Con claves distintas es 409 sin
   * decir de quién era: conocer un endpoint no basta para quitárselo a su
   * dueño. Tope de equipos activos por usuario.
   */
  async register(
    owner: PushDeviceOwner,
    input: { endpoint: string; p256dh: string; auth: string },
    userAgent: string | undefined,
  ): Promise<PushDeviceView> {
    const endpoint = normalizePushEndpoint(input.endpoint);
    if (
      !P256DH_PATTERN.test(input.p256dh) ||
      !AUTH_SECRET_PATTERN.test(input.auth)
    ) {
      throw new BadRequestException(
        'Las claves de la suscripción no son válidas',
      );
    }
    await this.assertWithinDeviceCap(owner.id, endpoint);

    const fields = {
      userId: owner.id,
      organizationId: owner.organizationId,
      p256dh: input.p256dh,
      auth: input.auth,
      label: describeUserAgent(userAgent),
      lastSeenAt: new Date(),
      consecutiveFailures: 0,
    };

    const saved = await this.upsertByEndpoint(endpoint, fields);
    return toView(saved, endpoint);
  }

  /**
   * Equipos activos del usuario. NO recibe ni marca el endpoint del navegador
   * (iría en la URL): el equipo actual se identifica con `findCurrent`.
   */
  async list(userId: string): Promise<PushDeviceListItem[]> {
    const rows = await this.devices.find({
      where: { userId },
      order: { createdAt: 'ASC' },
    });
    return rows.map((row) => toListItem(row));
  }

  /**
   * El equipo propio que corresponde al endpoint de ESTE navegador (que viaja
   * en el cuerpo, nunca en la URL). 404 si no está registrado a nombre del
   * usuario o está dado de baja.
   */
  async findCurrent(
    userId: string,
    rawEndpoint: string,
  ): Promise<PushDeviceView> {
    const endpoint = normalizePushEndpoint(rawEndpoint);
    const device = await this.devices.findOne({ where: { userId, endpoint } });
    if (!device) {
      throw new NotFoundException('Este equipo no tiene avisos activados');
    }
    return toView(device, endpoint);
  }

  /**
   * Baja por PRUEBA DE POSESIÓN, sin sesión: sirve cuando la sesión venció y el
   * navegador igual debe soltar su suscripción (equipo compartido). Solo da de
   * baja si `p256dh` y `auth` coinciden con lo guardado para ese endpoint; en
   * cualquier otro caso (no existe, ya estaba de baja, claves distintas) no
   * hace nada y no lo dice: no es un oráculo para saber qué endpoints existen.
   * Devuelve si dio de baja un equipo (solo para el log y las pruebas).
   */
  async releaseByPossession(input: {
    endpoint: string;
    p256dh: string;
    auth: string;
  }): Promise<boolean> {
    const endpoint = normalizePushEndpoint(input.endpoint);
    if (
      !P256DH_PATTERN.test(input.p256dh) ||
      !AUTH_SECRET_PATTERN.test(input.auth)
    ) {
      throw new BadRequestException(
        'Las claves de la suscripción no son válidas',
      );
    }
    const device = await this.devices.findOne({ where: { endpoint } });
    if (!device || !sameSubscriptionKeys(device, input.p256dh, input.auth)) {
      return false;
    }
    const result = await this.devices.softDelete({
      id: device.id,
      deletedAt: IsNull(),
    });
    return (result.affected ?? 0) > 0;
  }

  /** Equipo propio (404 si no existe, es de otro o está dado de baja). */
  async findOwned(userId: string, id: string): Promise<PushDevice> {
    const device = await this.devices.findOne({ where: { id, userId } });
    if (!device) {
      throw new NotFoundException('Equipo no encontrado');
    }
    return device;
  }

  /** Baja lógica de un equipo propio (404 si no existe, es de otro o ya estaba dado de baja). */
  async remove(userId: string, id: string): Promise<void> {
    const device = await this.findOwned(userId, id);
    await this.devices.softDelete({ id: device.id });
  }

  /**
   * Equipos a los que SE PUEDE enviar ahora a un usuario. La comprobación va
   * AQUÍ, en el punto de envío, y no en una limpieza aparte: el usuario debe
   * estar activo (no deshabilitado ni eliminado) y el equipo debe ser del
   * condominio DEL AVISO (`organizationId`: el del hecho, que el resolvedor de
   * destinatarios ya comprobó contra la membresía del usuario). Un equipo
   * registrado cuando el usuario estaba en otro condominio no recibe los
   * avisos de este hasta que la app lo vuelva a registrar; uno sin condominio
   * (super administrador) y un aviso sin condominio (`system.errors`) no
   * restringen. Así un usuario con dos membresías o un super administrador
   * dentro de un condominio no se queda sin avisos, y ninguno cruza de
   * condominio.
   */
  async findDeliverableDevices(
    userId: string,
    organizationId: string | null,
  ): Promise<DeliverableDevice[]> {
    const rows = await this.dataSource.query<DeliverableRow[]>(
      `SELECT d.id, d."userId", d.endpoint, d.p256dh, d.auth
         FROM push_devices d
        INNER JOIN "user" u ON u.id = d."userId" AND u."deletedAt" IS NULL
        WHERE d."userId" = $1
          AND d."deletedAt" IS NULL
          AND ($2::uuid IS NULL
               OR d."organizationId" IS NULL
               OR d."organizationId" = $2::uuid)`,
      [userId, organizationId],
    );
    return rows;
  }

  async recordSuccess(id: string): Promise<void> {
    await this.devices.update(
      { id },
      { lastSuccessAt: new Date(), consecutiveFailures: 0 },
    );
  }

  /**
   * Cuenta un rechazo PERMANENTE del servicio de push (400/401/403/413...); al
   * llegar a `MAX_CONSECUTIVE_PUSH_FAILURES` seguidos el equipo se da de baja
   * (queda un log; el usuario lo vuelve a activar al abrir la app). Las fallas
   * transitorias (red, timeout, 5xx, 429) NO llegan acá: una caída del
   * servicio de push o del servidor no debe dar de baja los equipos.
   */
  async recordRejection(id: string): Promise<void> {
    const rows = await this.dataSource.query<Array<{ failures: number }>>(
      `UPDATE push_devices
          SET "consecutiveFailures" = "consecutiveFailures" + 1
        WHERE id = $1 AND "deletedAt" IS NULL
        RETURNING "consecutiveFailures" AS failures`,
      [id],
    );
    const failures = rows[0]?.failures ?? 0;
    if (failures >= MAX_CONSECUTIVE_PUSH_FAILURES) {
      this.logger.warn(
        `Equipo ${id} dado de baja tras ${failures} rechazos seguidos del servicio de push`,
      );
      await this.deactivate(id);
    }
  }

  /** Baja lógica de un equipo (el servicio de push respondió 404/410, o demasiados fallos). */
  async deactivate(id: string): Promise<void> {
    await this.devices.softDelete({ id, deletedAt: IsNull() });
  }

  /**
   * Da de baja los equipos sin actividad en `PUSH_DEVICE_INACTIVE_DAYS`
   * (singleton con `@Cron`: un provider request-scoped lo perdería en
   * silencio). Actividad = registro/refresco del equipo; el borrado físico de
   * los dados de baja lo hace `RetentionService`.
   */
  @Cron(CronExpression.EVERY_DAY_AT_4AM, { name: PUSH_DEVICES_CRON_JOB })
  async deactivateInactiveDevices(): Promise<number> {
    try {
      const cutoff = new Date(
        Date.now() - PUSH_DEVICE_INACTIVE_DAYS * 24 * 60 * 60 * 1000,
      );
      const result = await this.devices.softDelete({
        lastSeenAt: LessThan(cutoff),
        deletedAt: IsNull(),
      });
      const affected = result.affected ?? 0;
      if (affected > 0) {
        this.logger.log(
          `Equipos de avisos dados de baja por inactividad: ${affected}`,
        );
      }
      return affected;
    } catch (error) {
      this.logger.error(
        `No se pudieron dar de baja los equipos inactivos: ${errorMessage(error)}`,
      );
      return 0;
    }
  }

  private async assertWithinDeviceCap(
    userId: string,
    endpoint: string,
  ): Promise<void> {
    const alreadyMine = await this.devices.exist({
      where: { userId, endpoint },
    });
    if (alreadyMine) {
      return;
    }
    const active = await this.devices.count({ where: { userId } });
    if (active >= MAX_PUSH_DEVICES_PER_USER) {
      throw new ConflictException(
        `Ya tienes ${MAX_PUSH_DEVICES_PER_USER} equipos con avisos activados. Quita alguno para agregar otro.`,
      );
    }
  }

  private async upsertByEndpoint(
    endpoint: string,
    fields: Partial<PushDevice> & {
      userId: string;
      p256dh: string;
      auth: string;
    },
  ): Promise<PushDevice> {
    const existing = await this.devices.findOne({
      where: { endpoint },
      withDeleted: true,
    });
    if (existing) {
      return this.revive(existing, fields);
    }
    try {
      return await this.devices.save(
        this.devices.create({ ...fields, endpoint }),
      );
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      // Otro pedido del mismo equipo ganó la inserción: se actualiza esa fila
      // (con la misma regla de propiedad).
      const winner = await this.devices.findOneOrFail({
        where: { endpoint },
        withDeleted: true,
      });
      return this.revive(winner, fields);
    }
  }

  private async revive(
    device: PushDevice,
    fields: Partial<PushDevice> & {
      userId: string;
      p256dh: string;
      auth: string;
    },
  ): Promise<PushDevice> {
    if (
      device.userId !== fields.userId &&
      !sameSubscriptionKeys(device, fields.p256dh, fields.auth)
    ) {
      // Mismo mensaje sin importar de quién sea el endpoint o si está dado de baja.
      throw new ConflictException(PUSH_ENDPOINT_CONFLICT_MESSAGE);
    }
    Object.assign(device, fields, { deletedAt: null });
    return this.devices.save(device);
  }
}

/** Compara en tiempo constante (hash de ambos lados: largo fijo). */
export function sameSubscriptionKeys(
  stored: Pick<PushDevice, 'p256dh' | 'auth'>,
  p256dh: string,
  auth: string,
): boolean {
  const digest = (value: string): Buffer =>
    createHash('sha256').update(value).digest();
  const keysMatch = timingSafeEqual(digest(stored.p256dh), digest(p256dh));
  const authMatches = timingSafeEqual(digest(stored.auth), digest(auth));
  return keysMatch && authMatches;
}

function toListItem(device: PushDevice): PushDeviceListItem {
  return {
    id: device.id,
    label: device.label,
    createdAt: device.createdAt.toISOString(),
    lastSeenAt: device.lastSeenAt.toISOString(),
    lastSuccessAt: device.lastSuccessAt?.toISOString() ?? null,
  };
}

function toView(device: PushDevice, currentEndpoint: string): PushDeviceView {
  return {
    ...toListItem(device),
    current: device.endpoint === currentEndpoint,
  };
}
