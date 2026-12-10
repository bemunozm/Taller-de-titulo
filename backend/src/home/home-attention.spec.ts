import type { CameraStatusEntry } from '../cameras/camera-status.service';
import {
  ACCESS_POINT_OFFLINE_GRACE_MS,
  ATTENTION_ITEMS_PER_KIND,
  buildAttention,
  camerasNeedingNames,
  sortAttention,
  type AttentionInputs,
} from './home-attention';
import type { AttentionItem } from './home.types';

const NOW = new Date('2026-12-09T15:00:00Z');
const LONG_AGO = new Date(NOW.getTime() - 60 * 60 * 1000);
const STARTED = new Date(NOW.getTime() - 60 * 60 * 1000);

function camera(
  id: string,
  overrides: Partial<CameraStatusEntry> = {},
): CameraStatusEntry {
  return {
    id,
    state: 'working',
    video: { registered: true, ready: null },
    plates: { enabled: false, worker: null },
    guardian: { enabled: false, worker: null },
    ...overrides,
  };
}

function base(overrides: Partial<AttentionInputs> = {}): AttentionInputs {
  return {
    now: NOW,
    processStartedAt: STARTED,
    canSeePlates: true,
    canSeeVisitors: true,
    pendingAttempts: [],
    awaitingVisits: [],
    system: {
      status: {
        system: {
          video: 'ok',
          plates: 'ok',
          guardian: 'disabled',
          platesStopped: 0,
          guardianStopped: 0,
        },
        cameras: [],
      },
      accessPoints: [],
      passage: 'clear',
      intercom: null,
      lastCallAt: null,
    },
    cameraNames: new Map(),
    openAnomalies: { count: 0, since: null },
    inactiveAccounts: { count: 0, since: null },
    unitsWithoutFamily: 0,
    familiesWithoutUnit: 0,
    ...overrides,
  };
}

function withSystem(
  overrides: Partial<AttentionInputs['system']>,
): AttentionInputs['system'] {
  return { ...base().system, ...overrides };
}

describe('buildAttention', () => {
  it('sin nada pendiente la lista queda vacía', () => {
    expect(buildAttention(base())).toEqual([]);
  });

  it('severidades: crítico, aviso e informativo según el contrato', () => {
    const items = buildAttention(
      base({
        pendingAttempts: [
          { id: 'a1', createdAt: LONG_AGO, expiresAt: NOW, plate: 'ABCD12' },
        ],
        awaitingVisits: [
          { id: 'v1', createdAt: LONG_AGO, visitorName: 'Ana', unit: 'Casa 4' },
        ],
        system: withSystem({
          passage: 'no-signal',
          accessPoints: [
            {
              id: 'p1',
              name: 'Portón vehicular',
              kind: 'vehicular',
              connected: false,
              since: LONG_AGO.toISOString(),
            },
          ],
        }),
        openAnomalies: { count: 2, since: LONG_AGO },
        inactiveAccounts: { count: 3, since: LONG_AGO },
        unitsWithoutFamily: 4,
        familiesWithoutUnit: 1,
      }),
    );

    const severityOf = (kind: string) =>
      items.find((entry) => entry.kind === kind)?.severity;
    expect(severityOf('vehicle-pending')).toBe('critical');
    expect(severityOf('visit-awaiting')).toBe('critical');
    expect(severityOf('access-point-offline')).toBe('critical');
    expect(severityOf('passage-no-signal')).toBe('warning');
    expect(severityOf('anomalies-open')).toBe('warning');
    expect(severityOf('accounts-not-activated')).toBe('info');
    expect(severityOf('units-without-family')).toBe('info');
    expect(severityOf('families-without-unit')).toBe('info');
  });

  it('ordena crítico → aviso → informativo y, dentro, la más antigua primero (sin fecha al final)', () => {
    const items = buildAttention(
      base({
        inactiveAccounts: { count: 1, since: LONG_AGO },
        unitsWithoutFamily: 2,
        openAnomalies: { count: 1, since: LONG_AGO },
        awaitingVisits: [
          {
            id: 'new',
            createdAt: new Date(NOW.getTime() - 60_000),
            visitorName: null,
            unit: null,
          },
          { id: 'old', createdAt: LONG_AGO, visitorName: null, unit: null },
        ],
      }),
    );

    expect(items.map((entry) => entry.kind)).toEqual([
      'visit-awaiting',
      'visit-awaiting',
      'anomalies-open',
      'accounts-not-activated',
      'units-without-family',
    ]);
    expect(items[0].ref).toBe('old');
    expect(items[1].ref).toBe('new');
  });

  it('vehículo pendiente: patente completa solo con detections.read, si no enmascarada; trae vencimiento', () => {
    const attempt = {
      id: 'a1',
      createdAt: LONG_AGO,
      expiresAt: NOW,
      plate: 'ABCD12',
    };

    const full = buildAttention(base({ pendingAttempts: [attempt] }));
    const masked = buildAttention(
      base({ pendingAttempts: [attempt], canSeePlates: false }),
    );

    expect(full[0]).toMatchObject({
      kind: 'vehicle-pending',
      label: 'ABCD12',
      ref: 'a1',
      expiresAt: NOW.toISOString(),
    });
    expect(masked[0].label).not.toBe('ABCD12');
    expect(masked[0].label).toBeDefined();
  });

  it('visita esperando: el nombre solo con visits.read; la unidad también exige visits.read', () => {
    const visit = {
      id: 'v1',
      createdAt: LONG_AGO,
      visitorName: 'Ana',
      unit: 'Casa 4',
    };

    const allowed = buildAttention(base({ awaitingVisits: [visit] }));
    const denied = buildAttention(
      base({ awaitingVisits: [visit], canSeeVisitors: false }),
    );

    expect(allowed[0]).toMatchObject({ label: 'Ana', unit: 'Casa 4' });
    expect(denied[0].label).toBeUndefined();
    expect(denied[0].unit).toBeUndefined();
  });

  it('los ítems por cosa se acotan por tipo', () => {
    const many = Array.from(
      { length: ATTENTION_ITEMS_PER_KIND + 5 },
      (_, index) => ({
        id: `v${index}`,
        createdAt: new Date(LONG_AGO.getTime() + index),
        visitorName: null,
        unit: null,
      }),
    );

    const items = buildAttention(base({ awaitingVisits: many }));

    expect(items).toHaveLength(ATTENTION_ITEMS_PER_KIND);
  });

  describe('módulos sin conexión', () => {
    const point = (since: string | null) => ({
      id: 'p1',
      name: 'Puerta peatonal',
      kind: 'pedestrian' as const,
      connected: false,
      since,
    });

    it('conectado no genera ítem', () => {
      const items = buildAttention(
        base({
          system: withSystem({
            accessPoints: [{ ...point(null), connected: true }],
          }),
        }),
      );

      expect(items).toEqual([]);
    });

    it('caído hace menos de 3 minutos todavía no pide atención', () => {
      const since = new Date(
        NOW.getTime() - ACCESS_POINT_OFFLINE_GRACE_MS + 1000,
      ).toISOString();

      const items = buildAttention(
        base({ system: withSystem({ accessPoints: [point(since)] }) }),
      );

      expect(items).toEqual([]);
    });

    it('caído más de 3 minutos: crítico con su nombre y desde cuándo', () => {
      const items = buildAttention(
        base({
          system: withSystem({
            accessPoints: [point(LONG_AGO.toISOString())],
          }),
        }),
      );

      expect(items).toEqual([
        {
          kind: 'access-point-offline',
          severity: 'critical',
          since: LONG_AGO.toISOString(),
          ref: 'p1',
          label: 'Puerta peatonal',
        },
      ]);
    });

    it('sin fecha de caída y proceso recién iniciado: no se alerta (aún se reconectan)', () => {
      const items = buildAttention(
        base({
          processStartedAt: new Date(NOW.getTime() - 30_000),
          system: withSystem({ accessPoints: [point(null)] }),
        }),
      );

      expect(items).toEqual([]);
    });

    it('sin fecha de caída y proceso con más de 3 minutos: se alerta con since null', () => {
      const items = buildAttention(
        base({ system: withSystem({ accessPoints: [point(null)] }) }),
      );

      expect(items).toHaveLength(1);
      expect(items[0].since).toBeNull();
    });
  });

  it('citófono apagado: aviso solo si hay kiosco y lleva caído', () => {
    const offline = buildAttention(
      base({
        system: withSystem({
          intercom: { connected: false, since: LONG_AGO.toISOString() },
        }),
      }),
    );
    const none = buildAttention(
      base({ system: withSystem({ intercom: null }) }),
    );

    expect(offline.map((entry) => entry.kind)).toEqual(['intercom-offline']);
    expect(none).toEqual([]);
  });

  describe('cámaras', () => {
    it('sin registrar: ítem con el nombre; ready=false nunca cuenta', () => {
      const items = buildAttention(
        base({
          system: withSystem({
            status: {
              system: base().system.status.system,
              cameras: [
                camera('c1', { state: 'unregistered' }),
                camera('c2', { video: { registered: true, ready: false } }),
              ],
            },
          }),
          cameraNames: new Map([['c1', 'Portón']]),
        }),
      );

      expect(items).toEqual([
        {
          kind: 'camera-no-video',
          severity: 'warning',
          since: null,
          ref: 'c1',
          label: 'Portón',
        },
      ]);
    });

    it('MediaMTX caído: UN ítem camera-no-video sin ref con el total de cámaras activas, sin duplicar por cámara', () => {
      const items = buildAttention(
        base({
          system: withSystem({
            status: {
              system: { ...base().system.status.system, video: 'down' },
              cameras: [
                camera('c1', { state: 'unregistered' }),
                camera('c2'),
                camera('c3', { state: 'disabled' }),
              ],
            },
          }),
          cameraNames: new Map([['c1', 'Portón']]),
        }),
      );

      expect(items).toEqual([
        { kind: 'camera-no-video', severity: 'warning', since: null, count: 2 },
      ]);
    });

    it('MediaMTX caído sin cámaras activas no genera ítem', () => {
      const items = buildAttention(
        base({
          system: withSystem({
            status: {
              system: { ...base().system.status.system, video: 'down' },
              cameras: [],
            },
          }),
        }),
      );

      expect(items).toEqual([]);
    });

    it('lector de patentes detenido: un ítem por cámara con su worker caído', () => {
      const items = buildAttention(
        base({
          system: withSystem({
            status: {
              system: {
                ...base().system.status.system,
                plates: 'degraded',
                platesStopped: 1,
              },
              cameras: [
                camera('c1', { plates: { enabled: true, worker: 'failed' } }),
                camera('c2', { plates: { enabled: true, worker: 'running' } }),
                camera('c3', {
                  state: 'disabled',
                  plates: { enabled: true, worker: 'failed' },
                }),
              ],
            },
          }),
        }),
      );

      expect(items.map((entry) => [entry.kind, entry.ref])).toEqual([
        ['plates-stopped', 'c1'],
      ]);
    });

    it('manager caído: UN ítem sin ref con el total de cámaras encendidas', () => {
      const items = buildAttention(
        base({
          system: withSystem({
            status: {
              system: {
                ...base().system.status.system,
                plates: 'down',
                platesStopped: 0,
                guardian: 'down',
                guardianStopped: 0,
              },
              cameras: [
                camera('c1', {
                  plates: { enabled: true, worker: null },
                  guardian: { enabled: true, worker: null },
                }),
                camera('c2', { plates: { enabled: true, worker: null } }),
              ],
            },
          }),
        }),
      );

      expect(items).toEqual([
        { kind: 'plates-stopped', severity: 'warning', since: null, count: 2 },
        {
          kind: 'guardian-stopped',
          severity: 'warning',
          since: null,
          count: 1,
        },
      ]);
    });

    it('Guardián detenido por cámara', () => {
      const items = buildAttention(
        base({
          system: withSystem({
            status: {
              system: {
                ...base().system.status.system,
                guardian: 'degraded',
                guardianStopped: 1,
              },
              cameras: [
                camera('g1', {
                  guardian: { enabled: true, worker: 'restarting' },
                }),
              ],
            },
          }),
        }),
      );

      expect(items.map((entry) => [entry.kind, entry.ref])).toEqual([
        ['guardian-stopped', 'g1'],
      ]);
    });
  });

  it('camerasNeedingNames solo pide las cámaras con problema', () => {
    const ids = camerasNeedingNames(
      withSystem({
        status: {
          system: base().system.status.system,
          cameras: [
            camera('ok'),
            camera('unreg', { state: 'unregistered' }),
            camera('stopped', { plates: { enabled: true, worker: 'stopped' } }),
          ],
        },
      }),
    );

    expect(ids).toEqual(['unreg', 'stopped']);
  });
});

describe('sortAttention', () => {
  it('no muta la lista de entrada', () => {
    const items: AttentionItem[] = [
      { kind: 'units-without-family', severity: 'info', since: null },
      { kind: 'vehicle-pending', severity: 'critical', since: null },
    ];

    const sorted = sortAttention(items);

    expect(sorted[0].kind).toBe('vehicle-pending');
    expect(items[0].kind).toBe('units-without-family');
  });
});
