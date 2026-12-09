import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  OutageTracker,
  type OutageReading,
} from '../common/monitoring/outage-tracker';
import { errorMessage } from '../common/utils/error-message.util';
import { NotificationsService } from '../notifications/notifications.service';
import { Hub, HubType } from './entities/hub.entity';
import { readHubAccessType, type HubAccessType } from './hub-access-type';
import { HubGateway } from './hub.gateway';

/** Nombre del cron (lo exige el test de arranque de crons). */
export const GATE_MODULE_MONITOR_CRON_JOB = 'monitor.gate-modules';

/** Un módulo sin conexión se avisa recién cuando lleva este tiempo seguido caído. */
export const GATE_MODULE_OFFLINE_GRACE_MS = 3 * 60 * 1000;

/** Un mismo módulo no vuelve a avisar dentro de esta ventana. */
export const GATE_MODULE_DEDUPE_SECONDS = 30 * 60;

const ACCESS_LABELS: Readonly<Record<HubAccessType, string>> = {
  vehicular: 'del portón',
  pedestrian: 'de la puerta peatonal',
  all: 'de los accesos',
};

interface ModuleInfo {
  hubId: string;
  organizationId: string;
  location: string;
  accessType: HubAccessType;
}

/**
 * Avisa `gate-module.offline` (a administración) cuando un módulo físico que
 * abre el portón o la puerta lleva más de 3 minutos sin conexión.
 *
 * Señal fiable: la conexión por socket del módulo con el servidor
 * (`HubGateway.isHubConnected`), que el firmware mantiene con heartbeat cada
 * 60 s. Solo se vigilan los módulos ACTIVOS, de un condominio y con
 * `accessType` (los que reciben órdenes de apertura), y solo después de haberlos
 * VISTO conectados desde que arrancó este servidor: un módulo recién
 * provisionado que nunca se conectó no "perdió" nada, y tras un reinicio del
 * servidor los módulos tienen unos minutos para reconectarse sin que nadie
 * reciba un aviso (el conteo parte de cero). Si el servidor se reinicia con un
 * módulo ya caído, no se vuelve a avisar hasta que se conecte y vuelva a caer.
 *
 * Una caída = un aviso (`OutageTracker`). Singleton con `@Cron`.
 */
@Injectable()
export class GateModuleMonitor {
  private readonly logger = new Logger(GateModuleMonitor.name);
  private readonly tracker = new OutageTracker(GATE_MODULE_OFFLINE_GRACE_MS);
  /** Módulos vistos conectados desde que arrancó este proceso. */
  private readonly seenOnline = new Set<string>();
  private running = false;

  constructor(
    @InjectRepository(Hub) private readonly hubs: Repository<Hub>,
    private readonly gateway: HubGateway,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: GATE_MODULE_MONITOR_CRON_JOB })
  async handleCron(): Promise<void> {
    await this.check();
  }

  /** Una pasada del monitor. Nunca lanza. Devuelve cuántos avisos intentó. */
  async check(now: number = Date.now()): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      const modules = await this.loadModules();
      const readings = new Map<string, OutageReading>();
      for (const module of modules) {
        if (this.gateway.isHubConnected(module.hubId)) {
          this.seenOnline.add(module.hubId);
          readings.set(module.hubId, 'up');
        } else if (this.seenOnline.has(module.hubId)) {
          readings.set(module.hubId, 'down');
        }
      }
      const byHub = new Map(modules.map((module) => [module.hubId, module]));
      const due = this.tracker.observe(readings, now);
      for (const hubId of due) {
        const module = byHub.get(hubId);
        if (module) {
          await this.notifyOffline(module);
        }
      }
      return due.length;
    } catch (error) {
      this.logger.error(
        `No se pudo revisar la conexión de los módulos del portón: ${errorMessage(error)}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async loadModules(): Promise<ModuleInfo[]> {
    const rows = await this.hubs.find({
      where: { active: true, type: HubType.PHYSICAL_HUB },
      select: {
        hubId: true,
        organizationId: true,
        location: true,
        config: true,
      },
    });
    const modules: ModuleInfo[] = [];
    for (const row of rows) {
      const accessType = readHubAccessType(row.config);
      if (!row.organizationId || !accessType) {
        continue;
      }
      modules.push({
        hubId: row.hubId,
        organizationId: row.organizationId,
        location: row.location,
        accessType,
      });
    }
    return modules;
  }

  private async notifyOffline(module: ModuleInfo): Promise<void> {
    await this.notifications.notify({
      eventKey: 'gate-module.offline',
      recipients: { organizationId: module.organizationId },
      message: `El módulo ${ACCESS_LABELS[module.accessType]} (${module.location}) lleva más de 3 minutos sin conexión. Si hace falta abrir, hazlo a mano.`,
      data: { hubId: module.hubId, accessType: module.accessType },
      dedupe: {
        key: `gate-module-offline:${module.hubId}`,
        windowSeconds: GATE_MODULE_DEDUPE_SECONDS,
      },
    });
  }
}
