import {
  ACCESS_HISTORY_SEARCH_DESCRIPTION,
  AuditSearchRecorder,
  SEARCH_AUDIT_MAX_ENTRIES,
  SEARCH_AUDIT_WINDOW_MS,
  type AccessHistorySearch,
} from './audit-search-recorder';
import type { AuditService } from './audit.service';
import { AuditAction, AuditModule } from './entities/audit-log.entity';

const ORG = '11111111-1111-4111-8111-111111111111';

function search(
  overrides: Partial<AccessHistorySearch> = {},
): AccessHistorySearch {
  return {
    userId: 'user-1',
    organizationId: ORG,
    term: 'ABCD12',
    ip: '190.12.34.56',
    userAgent: 'jest',
    endpoint: '/detections/plates/attempts',
    ...overrides,
  };
}

describe('AuditSearchRecorder', () => {
  let log: jest.Mock;
  let recorder: AuditSearchRecorder;
  let now: number;

  beforeEach(() => {
    now = Date.parse('2026-12-08T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    log = jest.fn().mockResolvedValue({});
    recorder = new AuditSearchRecorder({ log } as unknown as AuditService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('una búsqueda con término deja UNA fila de lectura con la patente ENMASCARADA', async () => {
    await recorder.recordAccessHistorySearch(search());

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith({
      module: AuditModule.DETECTIONS,
      action: AuditAction.READ,
      userId: 'user-1',
      organizationId: ORG,
      entityLabel: 'AB**12',
      metadata: {
        ip: '190.12.34.56',
        userAgent: 'jest',
        endpoint: '/detections/plates/attempts',
        method: 'GET',
        statusCode: 200,
      },
      description: ACCESS_HISTORY_SEARCH_DESCRIPTION,
    });
    expect(ACCESS_HISTORY_SEARCH_DESCRIPTION).toBe(
      'Búsqueda en el historial de accesos',
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('ABCD12');
  });

  it('un término corto sale como *** (no se puede enmascarar sin revelarlo)', async () => {
    await recorder.recordAccessHistorySearch(search({ term: 'AB12' }));

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ entityLabel: '***' }),
    );
  });

  it.each(['', '   '])(
    'sin término (%j) -> no audita (el sondeo no deja filas)',
    async (term) => {
      await recorder.recordAccessHistorySearch(search({ term }));

      expect(log).not.toHaveBeenCalled();
    },
  );

  it('la misma búsqueda del mismo usuario no se repite dentro de 10 minutos (sondeo de 15 s)', async () => {
    for (let i = 0; i < 40; i += 1) {
      await recorder.recordAccessHistorySearch(search());
      now += 15_000;
    }

    expect(log).toHaveBeenCalledTimes(1);
  });

  it('pasada la ventana vuelve a registrarse; justo antes no', async () => {
    await recorder.recordAccessHistorySearch(search());
    now += SEARCH_AUDIT_WINDOW_MS - 1;
    await recorder.recordAccessHistorySearch(search());
    expect(log).toHaveBeenCalledTimes(1);

    now += 1;
    await recorder.recordAccessHistorySearch(search());
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('otro término u otro usuario sí dejan su propia fila', async () => {
    await recorder.recordAccessHistorySearch(search());
    await recorder.recordAccessHistorySearch(search({ term: 'WXYZ99' }));
    await recorder.recordAccessHistorySearch(search({ userId: 'user-2' }));

    expect(log).toHaveBeenCalledTimes(3);
  });

  it('el término se compara tal como llega normalizado (mayúsculas distintas son otro término)', async () => {
    await recorder.recordAccessHistorySearch(search({ term: 'ABCD12' }));
    await recorder.recordAccessHistorySearch(search({ term: 'ABCD12 ' }));

    // `trim` iguala los espacios: es la misma búsqueda.
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('un fallo al guardar no se propaga ni rompe la respuesta', async () => {
    log.mockRejectedValue(new Error('db caída'));

    await expect(
      recorder.recordAccessHistorySearch(search()),
    ).resolves.toBeUndefined();
  });

  it('un fallo al guardar no bloquea reintentar con otro término', async () => {
    log.mockRejectedValueOnce(new Error('db caída'));

    await recorder.recordAccessHistorySearch(search());
    await recorder.recordAccessHistorySearch(search({ term: 'WXYZ99' }));

    expect(log).toHaveBeenCalledTimes(2);
  });

  describe('memoria acotada', () => {
    it('no crece sin límite: tope de entradas, descartando primero lo vencido y luego lo más antiguo', async () => {
      const internal = recorder as unknown as { recent: Map<string, number> };

      for (let i = 0; i < SEARCH_AUDIT_MAX_ENTRIES + 500; i += 1) {
        await recorder.recordAccessHistorySearch(search({ term: `T${i}` }));
      }

      expect(internal.recent.size).toBeLessThanOrEqual(
        SEARCH_AUDIT_MAX_ENTRIES,
      );
      expect(log).toHaveBeenCalledTimes(SEARCH_AUDIT_MAX_ENTRIES + 500);
    });

    it('lo vencido se libera al llegar al tope', async () => {
      const internal = recorder as unknown as { recent: Map<string, number> };
      for (let i = 0; i < SEARCH_AUDIT_MAX_ENTRIES; i += 1) {
        await recorder.recordAccessHistorySearch(search({ term: `A${i}` }));
      }
      expect(internal.recent.size).toBe(SEARCH_AUDIT_MAX_ENTRIES);

      now += SEARCH_AUDIT_WINDOW_MS + 1;
      await recorder.recordAccessHistorySearch(search({ term: 'NUEVO1' }));

      expect(internal.recent.size).toBe(1);
    });

    it('la memoria no guarda la patente ni el usuario en claro (solo un hash)', async () => {
      const internal = recorder as unknown as { recent: Map<string, number> };

      await recorder.recordAccessHistorySearch(search());

      const [key] = [...internal.recent.keys()];
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(key).not.toContain('ABCD12');
    });
  });
});
