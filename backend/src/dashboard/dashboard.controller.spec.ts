import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import {
  AUDITABLE_KEY,
  type AuditableOptions,
} from '../audit/decorators/auditable.decorator';
import type { AuditCaptureRequest } from '../audit/audit-capture';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { redactPersonalData } from '../common/privacy/pii-redaction';
import { handlerMetadata } from '../test-utils/handler-metadata';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { DashboardController } from './dashboard.controller';
import type { DashboardService } from './dashboard.service';
import { MetricsRangeQueryDto } from './dto/metrics-range-query.dto';
import type { DashboardMetricsService } from './metrics/metrics.service';

const CTX: TenantContext = {
  organizationId: '11111111-1111-4111-8111-111111111111',
  isSuperAdmin: false,
};

describe('DashboardController — métricas', () => {
  const getOverview = jest.fn().mockResolvedValue({ ok: 'overview' });
  const getResponseTimeExport = jest.fn().mockResolvedValue({ rows: [] });
  const controller = new DashboardController(
    {} as DashboardService,
    {
      getOverview,
      getResponseTimeExport,
    } as unknown as DashboardMetricsService,
    {
      getContext: jest.fn().mockResolvedValue(CTX),
    } as unknown as TenantContextService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('overview pasa from/to y el condominio del actor al servicio', async () => {
    const result = await controller.getMetricsOverview({
      from: '2026-12-01T00:00:00-03:00',
      to: '2026-12-08T00:00:00-03:00',
    });

    expect(result).toEqual({ ok: 'overview' });
    expect(getOverview).toHaveBeenCalledWith(
      '2026-12-01T00:00:00-03:00',
      '2026-12-08T00:00:00-03:00',
      CTX,
    );
  });

  it('el detalle exportable usa el mismo servicio y rango', async () => {
    await controller.getResponseTimeDetailed(
      {
        from: '2026-12-01T00:00:00-03:00',
        to: '2026-12-08T00:00:00-03:00',
      },
      {},
    );

    expect(getResponseTimeExport).toHaveBeenCalledWith(
      '2026-12-01T00:00:00-03:00',
      '2026-12-08T00:00:00-03:00',
      CTX,
    );
  });

  describe('la exportación de tiempos de respuesta queda en la auditoría', () => {
    const RANGE = {
      from: '2026-12-01T03:00:00.000Z',
      to: '2026-12-08T03:00:00.000Z',
      timezone: 'America/Santiago',
    };

    it('está declarada como exportación de detecciones, con descripción fija y sin guardar la respuesta', () => {
      expect(
        handlerMetadata(
          DashboardController,
          'getResponseTimeDetailed',
          AUDITABLE_KEY,
        ),
      ).toEqual({
        module: AuditModule.DETECTIONS,
        action: AuditAction.DATA_EXPORT,
        description: 'Exportación de tiempos de respuesta',
        captureResponse: false,
      } satisfies AuditableOptions);
    });

    it('deja el rango y los totales como newValue (nunca las filas ni las patentes)', async () => {
      getResponseTimeExport.mockResolvedValue({
        range: RANGE,
        rows: [
          { attemptId: 'a1', plateMasked: 'AB**12' },
          { attemptId: 'a2', plateMasked: 'CD**34' },
        ],
        total: 7000,
        truncated: true,
      });
      const request: AuditCaptureRequest = {};

      const result = await controller.getResponseTimeDetailed(
        { from: '2026-12-01T00:00:00-03:00', to: '2026-12-08T00:00:00-03:00' },
        request,
      );

      expect(result).toMatchObject({ total: 7000 });
      expect(request.auditNewValue).toEqual({
        range: RANGE,
        rowCount: 2,
        total: 7000,
        truncated: true,
      });
      expect(JSON.stringify(request.auditNewValue)).not.toContain('AB**12');
    });

    it('el newValue sobrevive a la redacción del interceptor', async () => {
      getResponseTimeExport.mockResolvedValue({
        range: RANGE,
        rows: [],
        total: 0,
        truncated: false,
      });
      const request: AuditCaptureRequest = {};

      await controller.getResponseTimeDetailed(
        { from: '2026-12-01T00:00:00-03:00', to: '2026-12-08T00:00:00-03:00' },
        request,
      );

      expect(redactPersonalData(request.auditNewValue)).toEqual({
        range: RANGE,
        rowCount: 0,
        total: 0,
        truncated: false,
      });
    });

    it('si la exportación falla, no deja newValue (el interceptor registra el fallo)', async () => {
      getResponseTimeExport.mockRejectedValue(new Error('rango inválido'));
      const request: AuditCaptureRequest = {};

      await expect(
        controller.getResponseTimeDetailed({ from: 'x', to: 'y' }, request),
      ).rejects.toThrow('rango inválido');
      expect(request.auditNewValue).toBeUndefined();
    });
  });

  it.each(['getMetricsOverview', 'getResponseTimeDetailed'] as const)(
    '%s exige el permiso admin.dashboard',
    (method) => {
      const handler: unknown = Object.getOwnPropertyDescriptor(
        DashboardController.prototype,
        method,
      )?.value;
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler as object)).toEqual([
        'admin.dashboard',
      ]);
    },
  );

  describe('validación del query (ValidationPipe como en main.ts)', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const run = (value: unknown) =>
      pipe.transform(value, { type: 'query', metatype: MetricsRangeQueryDto });

    it('acepta ISO con zona', async () => {
      await expect(
        run({ from: '2026-12-01T00:00:00-03:00', to: '2026-12-08T00:00:00Z' }),
      ).resolves.toBeInstanceOf(MetricsRangeQueryDto);
    });

    it('from y to son obligatorios, con mensaje en español', async () => {
      const error: unknown = await run({}).catch((e: unknown) => e);
      const body = (error as BadRequestException).getResponse() as {
        message: string[];
      };
      expect(body.message).toEqual(
        expect.arrayContaining([
          'from es obligatorio (fecha ISO 8601 con zona)',
          'to es obligatorio (fecha ISO 8601 con zona)',
        ]),
      );
    });

    it.each([
      '2026-12-01',
      '2026-12-01T00:00:00',
      '2026-02-31T00:00:00Z',
      'ayer',
    ])('rechaza %s (sin hora y zona o calendario imposible)', async (bad) => {
      await expect(
        run({ from: bad, to: '2026-12-08T00:00:00Z' }),
      ).rejects.toBeDefined();
    });

    it('rechaza parámetros desconocidos', async () => {
      await expect(
        run({
          from: '2026-12-01T00:00:00Z',
          to: '2026-12-08T00:00:00Z',
          period: 'today',
        }),
      ).rejects.toBeDefined();
    });
  });
});
