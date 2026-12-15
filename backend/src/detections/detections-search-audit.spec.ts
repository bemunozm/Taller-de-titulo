import type { AuditSearchRecorder } from '../audit/audit-search-recorder';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { DetectionsController } from './detections.controller';
import type { DetectionsService } from './detections.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const ACTOR = {
  userId: 'user-1',
  organizationId: ORG,
  isSuperAdmin: false,
  permissionNames: new Set(['detections.read', 'condominium.view-all']),
  familyId: null,
} as TenantActor;
const REQUEST = { ip: '190.12.34.56', headers: { 'user-agent': 'jest' } };

/**
 * Las búsquedas dirigidas en el historial de accesos dejan rastro; el sondeo
 * sin término no (ver `AuditSearchRecorder`).
 */
describe('GET /detections/plates/attempts: auditoría de la búsqueda', () => {
  let recordAccessHistorySearch: jest.Mock;
  let controller: DetectionsController;

  beforeEach(() => {
    recordAccessHistorySearch = jest.fn().mockResolvedValue(undefined);
    controller = new DetectionsController(
      {
        findAttemptsPage: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      } as unknown as DetectionsService,
      {
        getContext: () =>
          Promise.resolve({ organizationId: ORG, isSuperAdmin: false }),
      } as unknown as TenantContextService,
      { recordAccessHistorySearch } as unknown as AuditSearchRecorder,
    );
  });

  it('con search: registra la búsqueda con la patente normalizada, el usuario, el condominio y la ruta SIN query', async () => {
    await controller.listAttempts(ACTOR, { search: 'ab-cd 12' }, REQUEST);

    expect(recordAccessHistorySearch).toHaveBeenCalledTimes(1);
    expect(recordAccessHistorySearch).toHaveBeenCalledWith({
      userId: 'user-1',
      organizationId: ORG,
      term: 'ABCD12',
      ip: '190.12.34.56',
      userAgent: 'jest',
      endpoint: '/detections/plates/attempts',
    });
  });

  it('sin search (sondeo de Trazabilidad) el término llega vacío: no se audita', async () => {
    await controller.listAttempts(ACTOR, { limit: 50 }, REQUEST);

    expect(recordAccessHistorySearch).toHaveBeenCalledWith(
      expect.objectContaining({ term: '' }),
    );
  });

  it('un search de solo símbolos no es una búsqueda (queda vacío tras normalizar)', async () => {
    await controller.listAttempts(ACTOR, { search: ' - . ' }, REQUEST);

    expect(recordAccessHistorySearch).toHaveBeenCalledWith(
      expect.objectContaining({ term: '' }),
    );
  });

  it('filtrar solo por cámara, decisión o fechas tampoco es una búsqueda por patente', async () => {
    await controller.listAttempts(
      ACTOR,
      { cameraId: 'cam-1', decision: 'Denegado', from: '2026-12-01T00:00:00Z' },
      REQUEST,
    );

    expect(recordAccessHistorySearch).toHaveBeenCalledWith(
      expect.objectContaining({ term: '' }),
    );
  });

  it('la auditoría no retrasa ni rompe la respuesta aunque falle', async () => {
    recordAccessHistorySearch.mockRejectedValue(new Error('db'));

    await expect(
      controller.listAttempts(ACTOR, { search: 'ABCD12' }, REQUEST),
    ).resolves.toEqual({ items: [], total: 0 });
  });

  it('un término enorme se acota antes de normalizar (100 caracteres)', async () => {
    await controller.listAttempts(
      ACTOR,
      { search: 'A'.repeat(100_000) },
      REQUEST,
    );

    const [[{ term }]] = recordAccessHistorySearch.mock.calls as Array<
      [{ term: string }]
    >;
    expect(term).toHaveLength(100);
  });

  it('listAttempts no lleva @Auditable (la búsqueda se audita en el handler, solo con término)', () => {
    const handler = Object.getOwnPropertyDescriptor(
      DetectionsController.prototype,
      'listAttempts',
    )?.value as object;

    expect(Reflect.getMetadata('auditable', handler)).toBeUndefined();
  });
});
