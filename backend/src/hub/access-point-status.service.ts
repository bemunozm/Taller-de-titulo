import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { scopeWhere } from '../common/tenant/tenant-context.util';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { doorLabelFor } from '../audit/entity-label';
import { Hub, HubType } from './entities/hub.entity';
import { readHubAccessType, type DoorAccessType } from './hub-access-type';
import { HubGateway } from './hub.gateway';

/** Estado público (sin telemetría) de un acceso físico del condominio. */
export interface AccessPointStatus {
  id: string;
  name: string;
  kind: DoorAccessType;
  connected: boolean;
  /**
   * Conectado: la última vez que reportó. Desconectado: cuándo se cayó.
   * `null` cuando no se sabe de forma fiable (el estado vive en memoria: tras
   * reiniciar el proceso, un módulo que aún no se reconecta no tiene fecha).
   */
  since: string | null;
}

/** Estado público del kiosco/citófono del condominio. */
export interface IntercomConnection {
  connected: boolean;
  since: string | null;
}

/**
 * Estado de conexión de los módulos del portón / puerta y del kiosco, acotado
 * por condominio, para quien administra (`GET /home/admin`). Devuelve SOLO
 * id, nombre, tipo, conectado y desde cuándo: nada de wifi, IP, firmware ni
 * telemetría (eso sigue exclusivo del super-admin en `GET /hubs`).
 *
 * Limitaciones conocidas:
 *  - `connected` y `since` salen de la memoria del proceso (`HubGateway`); las
 *    columnas `Hub.lastSeen/ipAddress/firmwareVersion` no se escriben, así que
 *    no sirven de fuente.
 *  - Los hubs con `accessType = all` (legado, ambos accesos) o sin tipo se
 *    informan como `vehicular` y, sin `location`, con el nombre "Accesos": no
 *    pueden quedar invisibles ni sin alerta de desconexión.
 */
@Injectable()
export class AccessPointStatusService {
  constructor(
    @InjectRepository(Hub) private readonly hubs: Repository<Hub>,
    private readonly gateway: HubGateway,
  ) {}

  async listAccessPoints(ctx: TenantContext): Promise<AccessPointStatus[]> {
    const rows = await this.hubs.find({
      where: scopeWhere({ active: true, type: HubType.PHYSICAL_HUB }, ctx),
      select: { id: true, hubId: true, location: true, config: true },
      order: { location: 'ASC', id: 'ASC' },
    });
    const points: AccessPointStatus[] = [];
    for (const row of rows) {
      const accessType = readHubAccessType(row.config);
      // `all` (legado: maneja ambos accesos) o sin tipo no pueden quedar
      // invisibles: se informan como portón vehicular.
      const kind: DoorAccessType =
        accessType === 'pedestrian' ? 'pedestrian' : 'vehicular';
      const typed = accessType === 'vehicular' || accessType === 'pedestrian';
      const connection = this.gateway.getConnectionState(row.hubId);
      points.push({
        id: row.id,
        name:
          row.location?.trim() ||
          (typed ? doorLabelFor(kind) : null) ||
          'Accesos',
        kind,
        connected: connection.connected,
        since: connection.since ? connection.since.toISOString() : null,
      });
    }
    return points;
  }

  /**
   * Kiosco/citófono del condominio (hubs activos `web-kiosk`). `null` si el
   * condominio no tiene ninguno. Con varios, "conectado" = alguno conectado y
   * `since` = el más reciente de los que informan.
   */
  async getIntercom(ctx: TenantContext): Promise<IntercomConnection | null> {
    const rows = await this.hubs.find({
      where: scopeWhere({ active: true, type: HubType.WEB_KIOSK }, ctx),
      select: { id: true, hubId: true },
    });
    if (rows.length === 0) {
      return null;
    }
    const states = rows.map((row) =>
      this.gateway.getConnectionState(row.hubId),
    );
    const connectedStates = states.filter((state) => state.connected);
    const pool = connectedStates.length > 0 ? connectedStates : states;
    const times = pool
      .map((state) => state.since?.getTime())
      .filter((time): time is number => typeof time === 'number');
    return {
      connected: connectedStates.length > 0,
      since:
        times.length > 0 ? new Date(Math.max(...times)).toISOString() : null,
    };
  }
}
