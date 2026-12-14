import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { GracefulShutdownService } from './graceful-shutdown.service';

/** Tope de la consulta a la BD: una BD que no responde cuenta como caída. */
export const HEALTH_DB_TIMEOUT_MS = 2_000;

/**
 * Cuánto se reutiliza el resultado de la última consulta a la BD. Es una ruta
 * pública: sin esto, quien la golpee en bucle haría una consulta por petición.
 */
export const HEALTH_RESULT_TTL_MS = 2_000;

export interface HealthBody {
  status: 'ok';
}

/**
 * `GET /api/v1/health`: salud del backend para el healthcheck del despliegue.
 *
 * Pública y sin datos: responde 200 `{ status: 'ok' }` si el proceso atiende y
 * la base de datos contesta una consulta trivial, o 503
 * `{ status: 'unavailable' }` en cualquier otro caso (BD caída o sin responder,
 * apagado ordenado en curso). Hacia afuera hay solo esos dos estados: el motivo
 * del apagado se distingue únicamente en los logs. La consulta a la BD se
 * comparte: una sola en vuelo y su resultado se reutiliza `HEALTH_RESULT_TTL_MS`.
 * Sin `@Auditable` ni `@RateLimit`: lo consulta el orquestador cada pocos
 * segundos.
 */
@ApiTags('Salud')
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);
  private inFlight: Promise<boolean> | null = null;
  private last: { ok: boolean; at: number } | null = null;
  private shutdownLogged = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly shutdown: GracefulShutdownService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Salud del servicio',
    description:
      'Sin autenticación. 200 si el servicio y la base de datos responden; 503 si no.',
  })
  @ApiResponse({ status: 200, description: 'Servicio y base de datos al día' })
  @ApiResponse({
    status: 503,
    description: 'Base de datos sin responder o apagado en curso',
  })
  async check(): Promise<HealthBody> {
    if (this.shutdown.isShuttingDown()) {
      if (!this.shutdownLogged) {
        this.shutdownLogged = true;
        this.logger.log('Salud: apagado ordenado en curso, se responde 503');
      }
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    if (!(await this.databaseResponds())) {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    return { status: 'ok' };
  }

  /** Resultado reciente o la consulta ya en vuelo; solo si no hay ninguno lanza una nueva. */
  private databaseResponds(): Promise<boolean> {
    if (this.last && Date.now() - this.last.at < HEALTH_RESULT_TTL_MS) {
      return Promise.resolve(this.last.ok);
    }
    this.inFlight ??= this.probeDatabase()
      .then((ok) => {
        this.last = { ok, at: Date.now() };
        return ok;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  /** Nunca rechaza: cualquier fallo o demora cuenta como "no responde". */
  private async probeDatabase(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), HEALTH_DB_TIMEOUT_MS);
    });
    try {
      const outcome = await Promise.race([
        this.dataSource.query('SELECT 1').then(() => 'ok' as const),
        timeout,
      ]);
      return outcome === 'ok';
    } catch (error) {
      // Solo la clase: el mensaje del driver puede traer host o usuario.
      this.logger.warn(
        `La consulta de salud a la base de datos falló (${error instanceof Error ? error.name : 'error'})`,
      );
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
