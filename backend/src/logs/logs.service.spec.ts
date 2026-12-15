import { join } from 'path';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { LogsService } from './logs.service';
import {
  LogLevel,
  LogType,
  ServiceName,
  SystemLog,
} from './entities/system-log.entity';

/**
 * Fase 4 · P5: los logs del sistema son de plataforma. Solo el super-admin
 * los lee (chequeo explícito, además del permiso `logs.read`).
 *
 * Rediseño de Registros técnicos: respuesta `{ data, meta }`, tope de 200 por
 * página, detalle por id (redactado al leer), rango en las estadísticas y
 * `topErrors`. Las pruebas arman el SQL REAL de TypeORM (sin conectarse) e
 * interceptan la ejecución.
 */
const SUPER_ADMIN = { isSuperAdmin: true };
const NOT_SUPER_ADMIN = { isSuperAdmin: false };

interface Executed {
  sql: string;
  params: unknown[];
}

describe('LogsService', () => {
  let dataSource: DataSource;
  let service: LogsService;
  let executed: Executed[];

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  beforeEach(() => {
    executed = [];
    service = new LogsService(dataSource.getRepository(SystemLog));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function record(builder: SelectQueryBuilder<SystemLog>): void {
    const [sql, params] = builder.getQueryAndParameters();
    executed.push({ sql, params });
  }

  function stubExecution(results: {
    list?: [SystemLog[], number];
    count?: number;
    one?: unknown;
    raw?: (sql: string) => unknown[];
  }): void {
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getManyAndCount')
      .mockImplementation(function (this: SelectQueryBuilder<SystemLog>) {
        record(this);
        return Promise.resolve(results.list ?? [[], 0]);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getCount')
      .mockImplementation(function (this: SelectQueryBuilder<SystemLog>) {
        record(this);
        return Promise.resolve(results.count ?? 0);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(function (this: SelectQueryBuilder<SystemLog>) {
        record(this);
        return Promise.resolve(results.one);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawMany')
      .mockImplementation(function (this: SelectQueryBuilder<SystemLog>) {
        record(this);
        return Promise.resolve(results.raw ? results.raw(this.getQuery()) : []);
      });
  }

  const lastExecuted = (): Executed => executed[executed.length - 1];

  describe('solo super-admin', () => {
    it('getLogs, getLog y getStats -> 403 para quien no es super-admin, sin consultar', async () => {
      stubExecution({});
      const findOne = jest.spyOn(
        dataSource.getRepository(SystemLog),
        'findOne',
      );

      await expect(service.getLogs({}, NOT_SUPER_ADMIN)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        service.getLog('11111111-1111-4111-8111-111111111111', NOT_SUPER_ADMIN),
      ).rejects.toThrow(ForbiddenException);
      await expect(service.getStats(NOT_SUPER_ADMIN)).rejects.toThrow(
        ForbiddenException,
      );

      expect(executed).toHaveLength(0);
      expect(findOne).not.toHaveBeenCalled();
    });
  });

  describe('getLogs', () => {
    it('responde { data, meta } unificado con la bitácora', async () => {
      stubExecution({ list: [[], 45] });

      await expect(
        service.getLogs({ page: 2, limit: 20 }, SUPER_ADMIN),
      ).resolves.toEqual({
        data: [],
        meta: { total: 45, page: 2, limit: 20, totalPages: 3 },
      });
    });

    it('la lista no trae cuerpos, traza ni metadatos (están en el detalle)', async () => {
      stubExecution({});

      await service.getLogs({}, SUPER_ADMIN);

      const { sql } = lastExecuted();
      expect(sql).not.toContain('"requestData"');
      expect(sql).not.toContain('"responseData"');
      expect(sql).not.toContain('"stackTrace"');
      expect(sql).not.toContain('"metadata"');
      expect(sql).toContain('"message"');
    });

    it('filtros parametrizados y orden estable', async () => {
      stubExecution({});

      await service.getLogs(
        {
          level: [LogLevel.ERROR],
          type: LogType.AGENT_TOOL_CALL,
          service: ServiceName.BACKEND,
          statusCode: 500,
          correlationId: 'abc',
        },
        SUPER_ADMIN,
      );

      expect(lastExecuted().params).toEqual([
        LogLevel.ERROR,
        LogType.AGENT_TOOL_CALL,
        ServiceName.BACKEND,
        500,
        'abc',
      ]);
      expect(lastExecuted().sql).toMatch(
        /ORDER BY "log_created_at" DESC, "log_id" DESC/,
      );
    });

    it('level con varios valores filtra con IN (ERROR,FATAL)', async () => {
      stubExecution({});

      await service.getLogs(
        { level: [LogLevel.ERROR, LogLevel.FATAL] },
        SUPER_ADMIN,
      );

      const { sql, params } = lastExecuted();
      expect(sql).toContain('"log"."level" IN ($1, $2)');
      expect(params).toEqual([LogLevel.ERROR, LogLevel.FATAL]);
    });

    it('un level vacío no filtra', async () => {
      stubExecution({});

      await service.getLogs({ level: [] }, SUPER_ADMIN);

      expect(lastExecuted().sql).not.toContain('"log"."level" IN');
    });

    it('la lista redacta message, url y errorMessage como el detalle (emails, RUT, teléfonos, patentes)', async () => {
      const row = {
        id: 'id-1',
        level: LogLevel.ERROR,
        type: LogType.EXCEPTION,
        service: ServiceName.BACKEND,
        message: 'Fallo con ana@correo.cl patente ABCD12',
        method: 'GET',
        url: '/vehicles?plate=ABCD12&rut=12.345.678-5',
        statusCode: 500,
        responseTime: 12,
        errorMessage: 'No se pudo avisar al +56 9 1234 5678',
        correlationId: null,
        ipAddress: null,
        createdAt: new Date('2026-12-08T10:00:00.000Z'),
      } as unknown as SystemLog;
      stubExecution({ list: [[row], 1] });

      const { data } = await service.getLogs({}, SUPER_ADMIN);

      expect(data).toHaveLength(1);
      const [listed] = data;
      expect(listed.message).not.toContain('ana@correo.cl');
      expect(listed.message).not.toContain('ABCD12');
      expect(listed.url).not.toContain('ABCD12');
      expect(listed.url).not.toContain('12.345.678-5');
      expect(listed.errorMessage).not.toContain('1234 5678');
      // Lo que no es dato personal se conserva.
      expect(listed.message).toContain('Fallo con');
      expect(listed.statusCode).toBe(500);
    });

    it('filas sin url ni errorMessage se mantienen (null)', async () => {
      stubExecution({
        list: [
          [
            {
              id: 'id-2',
              message: 'ok',
              url: null,
              errorMessage: null,
            } as unknown as SystemLog,
          ],
          1,
        ],
      });

      const { data } = await service.getLogs({}, SUPER_ADMIN);

      expect(data[0]).toMatchObject({
        message: 'ok',
        url: null,
        errorMessage: null,
      });
    });

    it('búsqueda ILIKE con comodines escapados y término acotado', async () => {
      stubExecution({});

      await service.getLogs(
        { search: '50%_x\\' + 'a'.repeat(300) },
        SUPER_ADMIN,
      );

      const { sql, params } = lastExecuted();
      expect(sql).toMatch(/"log"\."message" ILIKE \$1 ESCAPE '\\'/);
      expect(sql).toMatch(/"log"\."errorMessage" ILIKE \$1 ESCAPE '\\'/);
      const pattern = params[0] as string;
      expect(pattern.startsWith('%50\\%\\_x\\\\a')).toBe(true);
      // 100 caracteres de entrada (+ las barras de escape) y los dos `%`.
      expect(pattern.length).toBeLessThan(120);
    });

    it('endDate sin startDate se aplica', async () => {
      stubExecution({});

      await service.getLogs(
        { endDate: '2026-12-08T23:59:59.000Z' },
        SUPER_ADMIN,
      );

      expect(lastExecuted().sql).toMatch(/"log"\."created_at" <= \$1/);
    });
  });

  describe('getLog', () => {
    const ID = '11111111-1111-4111-8111-111111111111';

    it('404 si no existe', async () => {
      jest
        .spyOn(dataSource.getRepository(SystemLog), 'findOne')
        .mockResolvedValue(null);

      await expect(service.getLog(ID, SUPER_ADMIN)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('devuelve el registro con cuerpos, metadatos y textos redactados al leer', async () => {
      jest
        .spyOn(dataSource.getRepository(SystemLog), 'findOne')
        .mockResolvedValue({
          id: ID,
          level: LogLevel.ERROR,
          type: LogType.HTTP_RESPONSE,
          service: ServiceName.BACKEND,
          message: 'POST /x - 500',
          url: '/visits?email=ana@correo.cl',
          requestData: {
            password: 'secreto',
            rut: '12.345.678-5',
            note: 'ok',
          },
          responseData: { visitorName: 'Juan Pérez' },
          metadata: { plate: 'ABCD12' },
          errorMessage: 'falló con ana@correo.cl',
          stackTrace: 'Error: boom\n at x (file.ts:1:1)',
          createdAt: new Date('2026-12-08T10:00:00.000Z'),
        } as unknown as SystemLog);

      const log = await service.getLog(ID, SUPER_ADMIN);

      expect(log.requestData).toEqual({
        password: '[REDACTED]',
        rut: '***-5',
        note: 'ok',
      });
      expect(log.responseData).toEqual({ visitorName: '[REDACTED]' });
      expect(log.metadata).toEqual({ plate: 'AB**12' });
      expect(log.url).not.toContain('ana@correo.cl');
      expect(log.errorMessage).not.toContain('ana@correo.cl');
      expect(log.stackTrace).toContain('Error: boom');
    });
  });

  describe('getStats', () => {
    it('respeta el rango en TODAS las consultas', async () => {
      stubExecution({});

      await service.getStats(
        SUPER_ADMIN,
        '2026-12-08T00:00:00.000Z',
        '2026-12-08T23:59:59.000Z',
      );

      expect(executed.length).toBeGreaterThanOrEqual(7);
      for (const { sql } of executed) {
        expect(sql).toMatch(/"log"\."created_at" >= \$/);
        expect(sql).toMatch(/"log"\."created_at" <= \$/);
      }
    });

    it('solo endDate: lado abierto, también filtra', async () => {
      stubExecution({});

      await service.getStats(
        SUPER_ADMIN,
        undefined,
        '2026-12-08T23:59:59.000Z',
      );

      for (const { sql } of executed) {
        expect(sql).toMatch(/"log"\."created_at" <= \$/);
        expect(sql).not.toMatch(/"log"\."created_at" >= \$/);
      }
    });

    it('arma totales, tiempos y topErrors (tope 5, redactado, más recientes entre iguales)', async () => {
      stubExecution({
        count: 10,
        one: { avg: '124.6', median: '90.2' },
        raw: (sql) => {
          if (sql.includes('AS "lastAt"')) {
            return [
              {
                message: 'Fallo con ana@correo.cl',
                count: '4',
                lastAt: new Date('2026-12-08T10:30:00.000Z'),
              },
            ];
          }
          if (sql.includes('"log"."level" AS "key"')) {
            return [{ key: 'ERROR', count: '3' }];
          }
          return [{ key: 'X', count: '1' }];
        },
      });

      const stats = await service.getStats(SUPER_ADMIN);

      expect(stats).toMatchObject({
        totalLogs: 10,
        errorCount: 10,
        averageResponseTime: 125,
        medianResponseTime: 90,
        byLevel: { ERROR: 3 },
        byType: { X: 1 },
        byService: { X: 1 },
      });
      expect(stats.topErrors).toHaveLength(1);
      expect(stats.topErrors[0].message).not.toContain('ana@correo.cl');
      expect(stats.topErrors[0]).toMatchObject({
        count: 4,
        lastAt: '2026-12-08T10:30:00.000Z',
      });
      const top = executed.find(({ sql }) => sql.includes('AS "lastAt"'));
      expect(top?.sql).toMatch(/GROUP BY "log"\."message"/);
      expect(top?.sql).toMatch(/LIMIT 5/);
      expect(top?.params).toEqual(
        expect.arrayContaining([[LogLevel.ERROR, LogLevel.FATAL]].flat()),
      );
    });

    it('sin tiempos de respuesta: promedio y mediana en 0', async () => {
      stubExecution({ one: { avg: null, median: null } });

      const stats = await service.getStats(SUPER_ADMIN);

      expect(stats.averageResponseTime).toBe(0);
      expect(stats.medianResponseTime).toBe(0);
      expect(stats.topErrors).toEqual([]);
    });
  });
});
