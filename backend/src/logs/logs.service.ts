import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type SelectQueryBuilder } from 'typeorm';
import {
  SystemLog,
  LogLevel,
  LogType,
  ServiceName,
} from './entities/system-log.entity';
import { CreateSystemLogDto } from './dto/create-system-log.dto';
import { GetLogsQueryDto } from './dto/get-logs-query.dto';
import { assertPlatformSuperAdmin } from '../common/tenant/tenant-context.util';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { errorMessage } from '../common/utils/error-message.util';
import { containsPattern } from '../common/utils/like-pattern.util';
import { scrubPiiInText } from '../common/privacy/pii-mask';
import { redactPersonalData } from '../common/privacy/pii-redaction';

/** Quién lee los logs del sistema: solo importa si es super-admin (P5). */
export type SystemLogReader = Pick<TenantContext, 'isSuperAdmin'>;

const SYSTEM_LOGS_FORBIDDEN_MESSAGE =
  'Los logs del sistema son de la plataforma: solo el super-admin los lee';

/** Respuesta paginada unificada con la bitácora de auditoría. */
export interface SystemLogPage {
  data: SystemLog[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

export interface SystemLogStats {
  totalLogs: number;
  /** Registros de nivel ERROR o FATAL en el rango. */
  errorCount: number;
  /** Promedio del tiempo de respuesta en ms (0 si ningún registro lo trae). */
  averageResponseTime: number;
  /** Mediana del tiempo de respuesta en ms (0 si ningún registro lo trae). */
  medianResponseTime: number;
  byLevel: Record<string, number>;
  byType: Record<string, number>;
  byService: Record<string, number>;
  /** Los errores (ERROR/FATAL) más repetidos del rango, por mensaje. */
  topErrors: { message: string; count: number; lastAt: string }[];
}

const ERROR_LEVELS: readonly LogLevel[] = [LogLevel.ERROR, LogLevel.FATAL];

/** Cuántos errores frecuentes devuelve `getStats`. */
const TOP_ERRORS_LIMIT = 5;

/** Columnas de la lista: sin cuerpos de request/response, traza ni metadatos. */
const SYSTEM_LOG_LIST_COLUMNS = [
  'log.id',
  'log.level',
  'log.type',
  'log.service',
  'log.message',
  'log.method',
  'log.url',
  'log.statusCode',
  'log.responseTime',
  'log.errorMessage',
  'log.correlationId',
  'log.ipAddress',
  'log.createdAt',
];

/**
 * Los tres textos libres que la lista y el detalle comparten (`message`,
 * `url`, `errorMessage`) con emails, RUT, teléfonos y patentes enmascarados:
 * la misma redacción al leer en ambos, para que la lista no muestre lo que el
 * detalle oculta.
 */
function redactListedText<
  T extends Pick<SystemLog, 'message' | 'url' | 'errorMessage'>,
>(log: T): T {
  return {
    ...log,
    message: log.message ? scrubPiiInText(log.message) : log.message,
    url: log.url ? scrubPiiInText(log.url) : log.url,
    errorMessage: log.errorMessage
      ? scrubPiiInText(log.errorMessage)
      : log.errorMessage,
  };
}

function errorStackOf(error: unknown): string | undefined {
  return error instanceof Error ? error.stack : undefined;
}

@Injectable()
export class LogsService {
  private readonly logger = new Logger(LogsService.name);

  constructor(
    @InjectRepository(SystemLog)
    private readonly systemLogRepository: Repository<SystemLog>,
  ) {}

  /**
   * Crea un nuevo log de sistema de forma asíncrona
   * No bloquea la ejecución principal
   */
  async log(createLogDto: CreateSystemLogDto): Promise<void> {
    try {
      const log = this.systemLogRepository.create(createLogDto);
      await this.systemLogRepository.save(log);
    } catch (error) {
      // No queremos que un error al guardar logs rompa la aplicación
      this.logger.error(
        `Failed to save system log: ${errorMessage(error)}`,
        errorStackOf(error),
      );
    }
  }

  /**
   * Helper: Log de solicitud HTTP
   */
  async logHttpRequest(data: {
    service: ServiceName;
    method: string;
    url: string;
    requestData?: unknown;
    correlationId?: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<void> {
    await this.log({
      level: LogLevel.INFO,
      type: LogType.HTTP_REQUEST,
      service: data.service,
      message: `${data.method} ${data.url}`,
      method: data.method,
      url: data.url,
      requestData: data.requestData,
      correlationId: data.correlationId,
      ipAddress: data.ipAddress,
      userAgent: data.userAgent,
    });
  }

  /**
   * Helper: Log de respuesta HTTP
   */
  async logHttpResponse(data: {
    service: ServiceName;
    method: string;
    url: string;
    statusCode: number;
    responseTime: number;
    responseData?: unknown;
    correlationId?: string;
  }): Promise<void> {
    const level =
      data.statusCode >= 500
        ? LogLevel.ERROR
        : data.statusCode >= 400
          ? LogLevel.WARN
          : LogLevel.INFO;

    await this.log({
      level,
      type: LogType.HTTP_RESPONSE,
      service: data.service,
      message: `${data.method} ${data.url} - ${data.statusCode} (${data.responseTime}ms)`,
      method: data.method,
      url: data.url,
      statusCode: data.statusCode,
      responseTime: data.responseTime,
      responseData: data.responseData,
      correlationId: data.correlationId,
    });
  }

  /**
   * Helper: Log de error HTTP
   */
  async logHttpError(data: {
    service: ServiceName;
    method: string;
    url: string;
    error: Error;
    correlationId?: string;
    requestData?: unknown;
  }): Promise<void> {
    await this.log({
      level: LogLevel.ERROR,
      type: LogType.EXCEPTION,
      service: data.service,
      message: `HTTP Error: ${data.method} ${data.url}`,
      method: data.method,
      url: data.url,
      errorMessage: data.error.message,
      stackTrace: data.error.stack,
      correlationId: data.correlationId,
      requestData: data.requestData,
    });
  }

  /**
   * Helper: Log de comunicación con MediaMTX
   */
  async logMediaMTX(data: {
    action: string;
    success: boolean;
    details?: Record<string, unknown>;
    error?: Error;
    correlationId?: string;
  }): Promise<void> {
    await this.log({
      level: data.success ? LogLevel.INFO : LogLevel.ERROR,
      type: LogType.MEDIAMTX_API,
      service: ServiceName.MEDIAMTX,
      message: `MediaMTX: ${data.action} - ${data.success ? 'Success' : 'Failed'}`,
      metadata: data.details,
      errorMessage: data.error?.message,
      stackTrace: data.error?.stack,
      correlationId: data.correlationId,
    });
  }

  /**
   * Helper: Log de comunicación con Worker Python
   */
  async logWorkerAPI(data: {
    action: string;
    cameraId?: string;
    success: boolean;
    details?: Record<string, unknown>;
    error?: Error;
    correlationId?: string;
  }): Promise<void> {
    await this.log({
      level: data.success ? LogLevel.INFO : LogLevel.ERROR,
      type: LogType.WORKER_API,
      service: ServiceName.WORKER_PYTHON,
      message: `Worker: ${data.action} - ${data.success ? 'Success' : 'Failed'}`,
      metadata: { cameraId: data.cameraId, ...data.details },
      errorMessage: data.error?.message,
      stackTrace: data.error?.stack,
      correlationId: data.correlationId,
    });
  }

  /**
   * Helper: Log de detección de vehículos
   */
  async logDetection(data: {
    cameraId: string;
    licensePlate?: string;
    confidence?: number;
    processingTime?: number;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.log({
      level: LogLevel.INFO,
      type: LogType.DETECTION,
      service: ServiceName.WORKER_PYTHON,
      message: `Detection: ${data.licensePlate || 'No plate'} (${data.confidence ? (data.confidence * 100).toFixed(1) : 0}%)`,
      responseTime: data.processingTime,
      metadata: {
        cameraId: data.cameraId,
        licensePlate: data.licensePlate,
        confidence: data.confidence,
        ...data.metadata,
      },
    });
  }

  /**
   * Rango de fechas común a la lista y a las estadísticas: cada extremo se
   * aplica por separado (`endDate` sin `startDate` también filtra).
   */
  private applyRange(
    queryBuilder: SelectQueryBuilder<SystemLog>,
    startDate?: string,
    endDate?: string,
  ): void {
    if (startDate) {
      queryBuilder.andWhere('log.createdAt >= :startDate', {
        startDate: new Date(startDate),
      });
    }
    if (endDate) {
      queryBuilder.andWhere('log.createdAt <= :endDate', {
        endDate: new Date(endDate),
      });
    }
  }

  /**
   * Obtener logs con filtros y paginación. Los logs del sistema son de
   * plataforma (no tienen condominio): solo el super-admin los lee, con
   * chequeo explícito además del permiso `logs.read` (Fase 4 · P5).
   *
   * La lista NO trae los cuerpos de request/response, la traza ni los
   * metadatos (pesados y con datos del cliente): están en `getLog`.
   */
  async getLogs(
    query: GetLogsQueryDto,
    reader: SystemLogReader,
  ): Promise<SystemLogPage> {
    assertPlatformSuperAdmin(reader, SYSTEM_LOGS_FORBIDDEN_MESSAGE);
    const {
      page = 1,
      limit = 50,
      search,
      startDate,
      endDate,
      ...filters
    } = query;

    const queryBuilder = this.systemLogRepository
      .createQueryBuilder('log')
      .select(SYSTEM_LOG_LIST_COLUMNS);

    if (filters.level && filters.level.length > 0) {
      queryBuilder.andWhere('log.level IN (:...levels)', {
        levels: filters.level,
      });
    }

    if (filters.type) {
      queryBuilder.andWhere('log.type = :type', { type: filters.type });
    }

    if (filters.service) {
      queryBuilder.andWhere('log.service = :service', {
        service: filters.service,
      });
    }

    if (filters.statusCode) {
      queryBuilder.andWhere('log.statusCode = :statusCode', {
        statusCode: filters.statusCode,
      });
    }

    if (filters.correlationId) {
      queryBuilder.andWhere('log.correlationId = :correlationId', {
        correlationId: filters.correlationId,
      });
    }

    const pattern = containsPattern(search);
    if (pattern) {
      queryBuilder.andWhere(
        "(log.message ILIKE :search ESCAPE '\\' OR log.url ILIKE :search ESCAPE '\\' OR log.errorMessage ILIKE :search ESCAPE '\\')",
        { search: pattern },
      );
    }

    this.applyRange(queryBuilder, startDate, endDate);

    const [data, total] = await queryBuilder
      .orderBy('log.createdAt', 'DESC')
      .addOrderBy('log.id', 'DESC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getManyAndCount();

    return {
      data: data.map(redactListedText),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Detalle de un registro técnico (solo super-admin). Los cuerpos de
   * request/response, los metadatos, el mensaje de error y la traza se
   * devuelven redactados al leer: defensa adicional sobre lo que cada
   * productor haya guardado (RUT, teléfono, email y patente enmascarados;
   * nombres de personas, imágenes y secretos omitidos; textos recortados).
   */
  async getLog(id: string, reader: SystemLogReader): Promise<SystemLog> {
    assertPlatformSuperAdmin(reader, SYSTEM_LOGS_FORBIDDEN_MESSAGE);
    const log = await this.systemLogRepository.findOne({ where: { id } });
    if (!log) {
      throw new NotFoundException('Registro técnico no encontrado');
    }
    return {
      ...redactListedText(log),
      requestData: redactPersonalData(log.requestData),
      responseData: redactPersonalData(log.responseData),
      metadata: redactPersonalData(log.metadata) as SystemLog['metadata'],
      stackTrace: log.stackTrace
        ? scrubPiiInText(log.stackTrace)
        : log.stackTrace,
    };
  }

  /**
   * Obtener estadísticas de logs del rango pedido (solo super-admin, ver
   * getLogs). Un extremo ausente deja ese lado abierto.
   */
  async getStats(
    reader: SystemLogReader,
    startDate?: string,
    endDate?: string,
  ): Promise<SystemLogStats> {
    assertPlatformSuperAdmin(reader, SYSTEM_LOGS_FORBIDDEN_MESSAGE);
    const base = (): SelectQueryBuilder<SystemLog> => {
      const queryBuilder = this.systemLogRepository.createQueryBuilder('log');
      this.applyRange(queryBuilder, startDate, endDate);
      return queryBuilder;
    };

    const [total, byLevel, byType, byService, errorCount, timing, topErrors] =
      await Promise.all([
        base().getCount(),
        this.getGroupedCount(base(), 'level'),
        this.getGroupedCount(base(), 'type'),
        this.getGroupedCount(base(), 'service'),
        base()
          .andWhere('log.level IN (:...errorLevels)', {
            errorLevels: ERROR_LEVELS,
          })
          .getCount(),
        base()
          .select('AVG(log.responseTime)', 'avg')
          .addSelect(
            'PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY log.responseTime)',
            'median',
          )
          .andWhere('log.responseTime IS NOT NULL')
          .getRawOne<{ avg: string | null; median: string | null }>(),
        base()
          .select('log.message', 'message')
          .addSelect('COUNT(*)', 'count')
          .addSelect('MAX(log.createdAt)', 'lastAt')
          .andWhere('log.level IN (:...errorLevels)', {
            errorLevels: ERROR_LEVELS,
          })
          .groupBy('log.message')
          .orderBy('count', 'DESC')
          .addOrderBy('MAX(log.createdAt)', 'DESC')
          .limit(TOP_ERRORS_LIMIT)
          .getRawMany<{
            message: string;
            count: string;
            lastAt: Date | string;
          }>(),
      ]);

    return {
      totalLogs: total,
      errorCount,
      averageResponseTime: timing?.avg ? Math.round(parseFloat(timing.avg)) : 0,
      medianResponseTime: timing?.median
        ? Math.round(parseFloat(timing.median))
        : 0,
      byLevel,
      byType,
      byService,
      topErrors: topErrors.map((row) => ({
        message: scrubPiiInText(row.message),
        count: parseInt(row.count, 10),
        lastAt: new Date(row.lastAt).toISOString(),
      })),
    };
  }

  private async getGroupedCount(
    queryBuilder: SelectQueryBuilder<SystemLog>,
    field: 'level' | 'type' | 'service',
  ): Promise<Record<string, number>> {
    const results = await queryBuilder
      .select(`log.${field}`, 'key')
      .addSelect('COUNT(*)', 'count')
      .groupBy(`log.${field}`)
      .getRawMany<{ key: string; count: string }>();
    return results.reduce<Record<string, number>>((acc, { key, count }) => {
      acc[key] = parseInt(count, 10);
      return acc;
    }, {});
  }

  // Fase 4 · P7.R: la limpieza de `system_logs` (antes un cron de las 3 AM
  // con 30 días fijos) la hace `RetentionService` (privacy/), por lotes, con
  // `RETENTION_SYSTEM_LOGS_DAYS` y el dry-run de la retención: un solo cron.
}
