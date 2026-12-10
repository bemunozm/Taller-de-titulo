import type {
  CameraStatusEntry,
  CamerasStatusResponse,
} from '../cameras/camera-status.service';
import { buildSystemStatus, type SystemInputs } from './home-system';

function camera(
  id: string,
  overrides: Partial<CameraStatusEntry> = {},
): CameraStatusEntry {
  return {
    id,
    state: 'working',
    video: { registered: true, ready: null },
    plates: { enabled: true, worker: 'running' },
    guardian: { enabled: false, worker: null },
    ...overrides,
  };
}

function inputs(
  cameras: CameraStatusEntry[],
  system: Partial<CamerasStatusResponse['system']> = {},
  extra: Partial<SystemInputs> = {},
): SystemInputs {
  return {
    status: {
      system: {
        video: 'ok',
        plates: 'ok',
        guardian: 'disabled',
        platesStopped: 0,
        guardianStopped: 0,
        ...system,
      },
      cameras,
    },
    accessPoints: [],
    passage: 'clear',
    intercom: null,
    lastCallAt: null,
    ...extra,
  };
}

describe('buildSystemStatus', () => {
  it('todo sano: video, patentes ok y Guardián sin cámaras encendidas queda unknown', () => {
    const status = buildSystemStatus(inputs([camera('a'), camera('b')]));

    expect(status.video).toEqual({ health: 'ok', registered: 2, total: 2 });
    expect(status.plates).toEqual({ health: 'ok', reading: 2, enabled: 2 });
    expect(status.guardian).toEqual({
      health: 'unknown',
      watching: 0,
      enabled: 0,
    });
  });

  it('las cámaras desactivadas no cuentan', () => {
    const status = buildSystemStatus(
      inputs([camera('a'), camera('off', { state: 'disabled' })]),
    );

    expect(status.video.total).toBe(1);
    expect(status.plates.enabled).toBe(1);
  });

  it('una cámara sin registrar degrada el video; MediaMTX caído lo da por caído', () => {
    const degraded = buildSystemStatus(
      inputs([camera('a'), camera('b', { state: 'unregistered' })]),
    );
    const down = buildSystemStatus(inputs([camera('a')], { video: 'down' }));

    expect(degraded.video).toEqual({
      health: 'degraded',
      registered: 1,
      total: 2,
    });
    expect(down.video.health).toBe('down');
  });

  it('un worker detenido baja las lecturas pero no el total encendido', () => {
    const status = buildSystemStatus(
      inputs(
        [
          camera('a'),
          camera('b', { plates: { enabled: true, worker: 'failed' } }),
        ],
        { plates: 'degraded', platesStopped: 1 },
      ),
    );

    expect(status.plates).toEqual({
      health: 'degraded',
      reading: 1,
      enabled: 2,
    });
  });

  it('sin cámaras el video es unknown (no ok)', () => {
    expect(buildSystemStatus(inputs([])).video.health).toBe('unknown');
  });

  it('puntos de acceso: solo id, nombre, tipo, conectado y desde cuándo', () => {
    const status = buildSystemStatus(
      inputs(
        [],
        {},
        {
          accessPoints: [
            {
              id: 'p1',
              name: 'Portón vehicular',
              kind: 'vehicular',
              connected: false,
              since: null,
            },
          ],
        },
      ),
    );

    expect(status.accessPoints).toEqual([
      {
        id: 'p1',
        name: 'Portón vehicular',
        kind: 'vehicular',
        connected: false,
        since: null,
      },
    ]);
  });

  it('citófono: null sin kiosco; con kiosco, conectado y última llamada', () => {
    const none = buildSystemStatus(inputs([]));
    const some = buildSystemStatus(
      inputs(
        [],
        {},
        {
          intercom: { connected: true, since: '2026-12-09T10:00:00.000Z' },
          lastCallAt: new Date('2026-12-09T11:00:00Z'),
        },
      ),
    );

    expect(none.intercom).toBeNull();
    expect(some.intercom).toEqual({
      connected: true,
      lastCallAt: '2026-12-09T11:00:00.000Z',
    });
  });
});
