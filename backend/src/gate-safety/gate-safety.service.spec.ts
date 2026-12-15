/* eslint-disable @typescript-eslint/no-unsafe-member-access -- inspección de mock.calls en tests */
import { ForbiddenException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Camera } from '../cameras/entities/camera.entity';
import type { GuardianZoneConfig } from '../cameras/guardian-zones';
import {
  GATE_SAFETY_CONFIG_TTL_MS,
  GATE_SAFETY_EMPTY_STALE_REUSE_MS,
  GATE_SAFETY_HUMAN_STATUS_WAIT_MS,
  GATE_SAFETY_LOOKUP_WAIT_MS,
  GATE_SAFETY_REORDER_WINDOW_MS,
  GATE_SAFETY_UNPROTECTED_WARN_MS,
  GATE_SAFETY_POLL_INTERVAL_MS,
  GateSafetyService,
} from './gate-safety.service';
import type { HeldOpenOutcome } from './gate-safety.types';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_A2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const SQUARE = [
  { x: 0.1, y: 0.1 },
  { x: 0.5, y: 0.1 },
  { x: 0.5, y: 0.6 },
  { x: 0.1, y: 0.6 },
];
const GATE_ZONE: GuardianZoneConfig = { points: SQUARE, type: 'gate-safety' };
const INTRUSION_ZONE: GuardianZoneConfig = {
  points: SQUARE,
  type: 'intrusion',
};

function camera(overrides: Partial<Camera> = {}): Camera {
  return {
    id: CAM_A,
    organizationId: ORG_A,
    name: 'Acceso HD',
    mountPath: 'acceso-hd',
    active: true,
    enableGuardian: true,
    guardianZones: [GATE_ZONE],
    ...overrides,
  } as Camera;
}

interface RepoDouble {
  rows: Camera[];
  find: jest.Mock;
  findOne: jest.Mock;
}

/** Repositorio en memoria que respeta los filtros que usa el servicio. */
function createRepo(rows: Camera[]): RepoDouble {
  const double: RepoDouble = {
    rows,
    find: jest.fn(({ where }: { where: { organizationId: string } }) =>
      Promise.resolve(
        double.rows.filter(
          (row) => row.organizationId === where.organizationId,
        ),
      ),
    ),
    findOne: jest.fn(({ where }: { where: Array<Partial<Camera>> }) =>
      Promise.resolve(
        double.rows.find((row) =>
          where.some(
            (clause) =>
              (clause.id === undefined || clause.id === row.id) &&
              (clause.mountPath === undefined ||
                clause.mountPath === row.mountPath) &&
              clause.organizationId === row.organizationId,
          ),
        ) ?? null,
      ),
    ),
  };
  return double;
}

function config(values: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

function build(
  rows: Camera[],
  env: Record<string, string> = {},
): { service: GateSafetyService; repo: RepoDouble } {
  const repo = createRepo(rows);
  const service = new GateSafetyService(
    repo as unknown as Repository<Camera>,
    config(env),
  );
  return { service, repo };
}

const report = (cameraId: string, occupied: boolean) => ({
  cameraId,
  occupied,
  observedAt: Date.now(),
});

describe('GateSafetyService', () => {
  let errorLog: jest.SpyInstance;
  let warnLog: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warnLog = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('status', () => {
    it('not-configured: el condominio no tiene cámaras', async () => {
      const { service } = build([]);
      await expect(service.status(ORG_A)).resolves.toBe('not-configured');
    });

    it.each([
      ['solo zonas intrusion', { guardianZones: [INTRUSION_ZONE] }],
      ['sin zonas', { guardianZones: null }],
      [
        'zona gate-safety degenerada (2 puntos)',
        {
          guardianZones: [{ points: SQUARE.slice(0, 2), type: 'gate-safety' }],
        },
      ],
    ] as Array<[string, Partial<Camera>]>)(
      'not-configured: %s',
      async (_label, overrides) => {
        const { service } = build([camera(overrides)]);
        await expect(service.status(ORG_A)).resolves.toBe('not-configured');
      },
    );

    it('not-configured: la zona gate-safety es de OTRO condominio', async () => {
      const { service } = build([camera({ id: CAM_B, organizationId: ORG_B })]);
      await expect(service.status(ORG_A)).resolves.toBe('not-configured');
      await expect(service.status(ORG_B)).resolves.toBe('no-signal');
    });

    it('no-signal: hay zona pero ninguna cámara ha reportado', async () => {
      const { service } = build([camera()]);
      await expect(service.status(ORG_A)).resolves.toBe('no-signal');
    });

    it('clear / occupied según el último reporte fresco', async () => {
      const { service } = build([camera()]);

      await service.recordPresence(ORG_A, report(CAM_A, false));
      await expect(service.status(ORG_A)).resolves.toBe('clear');

      await service.recordPresence(ORG_A, report(CAM_A, true));
      await expect(service.status(ORG_A)).resolves.toBe('occupied');

      await service.recordPresence(ORG_A, report(CAM_A, false));
      await expect(service.status(ORG_A)).resolves.toBe('clear');
    });

    it('no-signal: el reporte envejece más allá de GATE_SAFETY_STALE_MS (default 5000)', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, false));

      jest.advanceTimersByTime(5000);
      await expect(service.status(ORG_A)).resolves.toBe('clear');
      jest.advanceTimersByTime(1);
      await expect(service.status(ORG_A)).resolves.toBe('no-signal');
    });

    it('una persona que se quedó "ocupada" y deja de reportar NO queda ocupada para siempre: pasa a no-signal', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      jest.advanceTimersByTime(6000);
      await expect(service.status(ORG_A)).resolves.toBe('no-signal');
    });

    it('respeta GATE_SAFETY_STALE_MS configurado', async () => {
      const { service } = build([camera()], { GATE_SAFETY_STALE_MS: '2000' });
      await service.recordPresence(ORG_A, report(CAM_A, false));
      jest.advanceTimersByTime(2001);
      await expect(service.status(ORG_A)).resolves.toBe('no-signal');
    });

    describe('varias cámaras con zona', () => {
      const two = () => [
        camera(),
        camera({ id: CAM_A2, mountPath: 'acceso-2' }),
      ];

      it('occupied si CUALQUIER cámara con reporte fresco dice occupied', async () => {
        const { service } = build(two());
        await service.recordPresence(ORG_A, report(CAM_A, false));
        await service.recordPresence(ORG_A, report(CAM_A2, true));
        await expect(service.status(ORG_A)).resolves.toBe('occupied');
      });

      it('política block (default): una cámara configurada sin señal fresca cuenta como occupied', async () => {
        const { service } = build(two());
        await service.recordPresence(ORG_A, report(CAM_A, false));
        await expect(service.status(ORG_A)).resolves.toBe('occupied');
      });

      it('política open: esa cámara sin señal no bloquea (clear)', async () => {
        const { service } = build(two(), { GATE_SAFETY_ON_NO_SIGNAL: 'open' });
        await service.recordPresence(ORG_A, report(CAM_A, false));
        await expect(service.status(ORG_A)).resolves.toBe('clear');
      });

      it('clear cuando ambas reportan fresco y libre', async () => {
        const { service } = build(two());
        await service.recordPresence(ORG_A, report(CAM_A, false));
        await service.recordPresence(ORG_A, report(CAM_A2, false));
        await expect(service.status(ORG_A)).resolves.toBe('clear');
      });
    });

    it('la señal de un condominio no afecta a otro', async () => {
      const { service } = build([
        camera(),
        camera({ id: CAM_B, organizationId: ORG_B }),
      ]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      await service.recordPresence(ORG_B, report(CAM_B, false));
      await expect(service.status(ORG_A)).resolves.toBe('occupied');
      await expect(service.status(ORG_B)).resolves.toBe('clear');
    });

    it('cachea la lista de cámaras con zona y la renueva pasado el TTL', async () => {
      const { service, repo } = build([camera()]);
      await service.status(ORG_A);
      await service.status(ORG_A);
      expect(repo.find).toHaveBeenCalledTimes(1);

      repo.rows = [];
      jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
      await expect(service.status(ORG_A)).resolves.toBe('not-configured');
      expect(repo.find).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['Guardián apagado', { enableGuardian: false }],
      ['cámara inactiva', { active: false }],
    ] as Array<[string, Partial<Camera>]>)(
      'zona gate-safety con %s: el interlock SIGUE configurado (no-signal, decide la política), no not-configured',
      async (_label, overrides) => {
        const { service } = build([camera(overrides)]);
        await expect(service.status(ORG_A)).resolves.toBe('no-signal');

        const held = jest.fn().mockReturnValue('cmd');
        await expect(
          service.openWhenClear(ORG_A, held, jest.fn()),
        ).resolves.toBe('held');
        expect(held).not.toHaveBeenCalled();
        service.onModuleDestroy();

        const open = build([camera(overrides)], {
          GATE_SAFETY_ON_NO_SIGNAL: 'open',
        });
        await expect(open.service.status(ORG_A)).resolves.toBe('no-signal');
      },
    );

    it('avisa (warn) de la cámara con zona pero sin Guardián, sin repetirlo en cada consulta', async () => {
      const { service } = build([camera({ enableGuardian: false })]);
      const warn = warnLog;
      await service.status(ORG_A);
      jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
      await service.status(ORG_A);
      jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
      await service.status(ORG_A);
      const unprotected = warn.mock.calls.filter((call) =>
        String(call[0]).includes('Guardián está apagado'),
      );
      expect(unprotected).toHaveLength(1);
      expect(String(unprotected[0][0])).toContain(CAM_A);

      jest.advanceTimersByTime(GATE_SAFETY_UNPROTECTED_WARN_MS);
      await service.status(ORG_A);
      expect(
        warn.mock.calls.filter((call) =>
          String(call[0]).includes('Guardián está apagado'),
        ),
      ).toHaveLength(2);
    });

    describe('lista vacía conocida ("sin zonas") y consulta caída o lenta', () => {
      const emptyOrg = () => build([camera({ guardianZones: [] })]);

      it('vencida hace menos de 60 s: se reutiliza YA (sin esperar) y se abre como en main, aunque la BD falle', async () => {
        const { service, repo } = emptyOrg();
        await expect(service.status(ORG_A)).resolves.toBe('not-configured');
        jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
        repo.find.mockRejectedValueOnce(new Error('db caída'));

        // Sin avanzar el reloj: no hay espera de 1,5 s.
        await expect(service.status(ORG_A)).resolves.toBe('not-configured');
        const open = jest.fn().mockReturnValue('cmd');
        await expect(
          service.openWhenClear(ORG_A, open, jest.fn()),
        ).resolves.toBe('opened');
        expect(open).toHaveBeenCalledTimes(1);
      });

      it('también con la consulta colgada: no suma la espera de 1,5 s', async () => {
        const { service, repo } = emptyOrg();
        await service.status(ORG_A);
        jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
        repo.find.mockReturnValueOnce(new Promise(() => undefined));
        await expect(service.status(ORG_A)).resolves.toBe('not-configured');
      });

      it('la consulta se refresca en segundo plano: una zona nueva se nota en la siguiente', async () => {
        const { service, repo } = emptyOrg();
        await service.status(ORG_A);
        jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
        repo.rows = [camera()];
        await expect(service.status(ORG_A)).resolves.toBe('not-configured');
        await jest.advanceTimersByTimeAsync(0);
        await expect(service.status(ORG_A)).resolves.toBe('no-signal');
      });

      it('vencida hace MÁS de 60 s: vuelve el fail-safe (no-signal tras la espera acotada)', async () => {
        const { service, repo } = emptyOrg();
        await service.status(ORG_A);
        jest.advanceTimersByTime(
          GATE_SAFETY_CONFIG_TTL_MS + GATE_SAFETY_EMPTY_STALE_REUSE_MS + 1,
        );
        repo.find.mockReturnValueOnce(new Promise(() => undefined));
        const pending = service.status(ORG_A);
        await jest.advanceTimersByTimeAsync(GATE_SAFETY_LOOKUP_WAIT_MS);
        await expect(pending).resolves.toBe('no-signal');
      });

      it('arranque en frío (sin valor previo) con la BD caída: no-signal', async () => {
        const { service, repo } = emptyOrg();
        repo.find.mockRejectedValueOnce(new Error('db caída'));
        await expect(service.status(ORG_A)).resolves.toBe('no-signal');
      });

      it('una lista NO vacía vencida mantiene su trato: se usa si la consulta falla', async () => {
        const { service, repo } = build([camera()]);
        await service.recordPresence(ORG_A, report(CAM_A, false));
        jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
        repo.find.mockRejectedValueOnce(new Error('db caída'));
        await service.recordPresence(ORG_A, report(CAM_A, false));
        await expect(service.status(ORG_A)).resolves.toBe('clear');
      });
    });

    describe('statusForHuman', () => {
      it('devuelve el estado crudo', async () => {
        const { service } = build([camera()]);
        await service.recordPresence(ORG_A, report(CAM_A, true));
        await expect(service.statusForHuman(ORG_A)).resolves.toBe('occupied');
      });

      it('con la consulta colgada devuelve undefined a los 200 ms (no a los 1500)', async () => {
        const { service, repo } = build([camera()]);
        repo.find.mockReturnValueOnce(new Promise(() => undefined));
        const pending = service.statusForHuman(ORG_A);
        await jest.advanceTimersByTimeAsync(GATE_SAFETY_HUMAN_STATUS_WAIT_MS);
        await expect(pending).resolves.toBeUndefined();
      });
    });

    it('una consulta lenta no retrasa más de GATE_SAFETY_LOOKUP_WAIT_MS: no-signal sin caché; con último valor con cámaras, ese', async () => {
      const { service, repo } = build([camera()]);
      repo.find.mockReturnValueOnce(new Promise(() => undefined));
      const pending = service.status(ORG_A);
      await jest.advanceTimersByTimeAsync(GATE_SAFETY_LOOKUP_WAIT_MS);
      await expect(pending).resolves.toBe('no-signal');

      // Con un valor previo con cámaras se usa mientras la consulta sigue colgada.
      const second = build([camera()], { GATE_SAFETY_STALE_MS: '60000' });
      await second.service.recordPresence(ORG_A, report(CAM_A, true));
      jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
      second.repo.find.mockReturnValueOnce(new Promise(() => undefined));
      const slow = second.service.status(ORG_A);
      await jest.advanceTimersByTimeAsync(GATE_SAFETY_LOOKUP_WAIT_MS);
      await expect(slow).resolves.toBe('occupied');
    });

    it('si la BD falla y no hay caché: no-signal (decide la política); con caché, usa la anterior', async () => {
      const { service, repo } = build([camera()]);
      repo.find.mockRejectedValueOnce(new Error('db caída'));
      await expect(service.status(ORG_A)).resolves.toBe('no-signal');

      await service.recordPresence(ORG_A, report(CAM_A, false));
      await expect(service.status(ORG_A)).resolves.toBe('clear');
      jest.advanceTimersByTime(GATE_SAFETY_CONFIG_TTL_MS + 1);
      repo.find.mockRejectedValueOnce(new Error('db caída'));
      await service.recordPresence(ORG_A, report(CAM_A, false));
      await expect(service.status(ORG_A)).resolves.toBe('clear');
    });

    it('variables inválidas fallan al construir (fail-closed)', () => {
      expect(() => build([], { GATE_SAFETY_ON_NO_SIGNAL: 'maybe' })).toThrow(
        /GATE_SAFETY_ON_NO_SIGNAL/,
      );
      expect(() => build([], { GATE_SAFETY_MAX_HOLD_MS: '5' })).toThrow(
        /GATE_SAFETY_MAX_HOLD_MS/,
      );
      expect(() => build([], { GATE_SAFETY_STALE_MS: 'x' })).toThrow(
        /GATE_SAFETY_STALE_MS/,
      );
    });
  });

  describe('recordPresence', () => {
    it('cámara de OTRO condominio: 403 y no guarda nada', async () => {
      const { service } = build([camera({ id: CAM_B, organizationId: ORG_B })]);

      await expect(
        service.recordPresence(ORG_A, report(CAM_B, true)),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.status(ORG_B)).resolves.toBe('no-signal');
      await expect(service.status(ORG_A)).resolves.toBe('not-configured');
    });

    it('cámara inexistente: el mismo 403 (no revela qué cámaras existen)', async () => {
      const { service } = build([camera()]);
      await expect(
        service.recordPresence(ORG_A, report('no-existe', true)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('cámara propia SIN zona gate-safety: se ignora (accepted: false)', async () => {
      const { service } = build([camera({ guardianZones: [INTRUSION_ZONE] })]);
      await expect(
        service.recordPresence(ORG_A, report(CAM_A, true)),
      ).resolves.toEqual({ accepted: false });
      await expect(service.status(ORG_A)).resolves.toBe('not-configured');
    });

    it('cámara con zona pero Guardián apagado: se acepta (cuenta como configurada)', async () => {
      const { service } = build([camera({ enableGuardian: false })]);
      await expect(
        service.recordPresence(ORG_A, report(CAM_A, true)),
      ).resolves.toEqual({ accepted: true });
      await expect(service.status(ORG_A)).resolves.toBe('occupied');
    });

    it('un reporte fuera de orden (observedAt anterior, dentro de la ventana) NO pisa al más nuevo', async () => {
      const { service } = build([camera()]);
      const t = Date.now();
      await service.recordPresence(ORG_A, {
        cameraId: CAM_A,
        occupied: true,
        observedAt: t,
      });
      await service.recordPresence(ORG_A, {
        cameraId: CAM_A,
        occupied: false,
        observedAt: t - 500,
      });
      await expect(service.status(ORG_A)).resolves.toBe('occupied');
      await service.recordPresence(ORG_A, {
        cameraId: CAM_A,
        occupied: false,
        observedAt: t + 1,
      });
      await expect(service.status(ORG_A)).resolves.toBe('clear');
    });

    it('un observedAt MUY anterior (reloj del worker retrocedió) se acepta: no deja la señal bloqueada', async () => {
      const { service } = build([camera()]);
      const t = Date.now();
      await service.recordPresence(ORG_A, {
        cameraId: CAM_A,
        occupied: true,
        observedAt: t,
      });
      await service.recordPresence(ORG_A, {
        cameraId: CAM_A,
        occupied: false,
        observedAt: t - GATE_SAFETY_REORDER_WINDOW_MS - 1,
      });
      await expect(service.status(ORG_A)).resolves.toBe('clear');
    });

    it('el reporte ignorado por desorden no renueva la vigencia (receivedAt intacto)', async () => {
      const { service } = build([camera()]);
      const t = Date.now();
      await service.recordPresence(ORG_A, {
        cameraId: CAM_A,
        occupied: false,
        observedAt: t,
      });
      jest.advanceTimersByTime(4000);
      await service.recordPresence(ORG_A, {
        cameraId: CAM_A,
        occupied: false,
        observedAt: t - 100,
      });
      jest.advanceTimersByTime(1500);
      await expect(service.status(ORG_A)).resolves.toBe('no-signal');
    });

    it('acepta por mountPath y quita el sufijo _guardia', async () => {
      const { service } = build([camera()]);
      await expect(
        service.recordPresence(ORG_A, report('acceso-hd_guardia', true)),
      ).resolves.toEqual({ accepted: true });
      await expect(service.status(ORG_A)).resolves.toBe('occupied');
    });

    it('una zona recién dibujada (fuera de la caché) se acepta sin esperar al TTL', async () => {
      const { service, repo } = build([camera({ guardianZones: [] })]);
      await expect(service.status(ORG_A)).resolves.toBe('not-configured');

      repo.rows = [camera()];
      await expect(
        service.recordPresence(ORG_A, report(CAM_A, false)),
      ).resolves.toEqual({ accepted: true });
      await expect(service.status(ORG_A)).resolves.toBe('clear');
    });
  });

  describe('openWhenClear', () => {
    const MAX_HOLD = 30000;

    /** Reporta cada segundo (como el worker) mientras avanza el reloj. */
    async function advanceWithHeartbeat(
      service: GateSafetyService,
      occupied: boolean,
      ms: number,
    ): Promise<void> {
      for (let elapsed = 0; elapsed < ms; elapsed += 500) {
        if (elapsed % 1000 === 0) {
          await service.recordPresence(ORG_A, report(CAM_A, occupied));
        }
        await jest.advanceTimersByTimeAsync(500);
      }
    }

    it('sin zona configurada: abre en el acto, exactamente la llamada de siempre', async () => {
      const { service } = build([]);
      const open = jest.fn().mockReturnValue('cmd-1');
      const onResolved = jest.fn();

      await expect(
        service.openWhenClear(ORG_A, open, onResolved),
      ).resolves.toBe('opened');

      expect(open).toHaveBeenCalledTimes(1);
      expect(onResolved).not.toHaveBeenCalled();
    });

    it('sin condominio (cámara legacy): abre sin interlock', async () => {
      const { service } = build([camera()]);
      const open = jest.fn().mockReturnValue('cmd-1');
      await expect(service.openWhenClear(null, open, jest.fn())).resolves.toBe(
        'opened',
      );
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('puerta libre: abre en el acto', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, false));
      const open = jest.fn().mockReturnValue('cmd-1');

      await expect(service.openWhenClear(ORG_A, open, jest.fn())).resolves.toBe(
        'opened',
      );
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('puerta ocupada: NO abre, responde `held` sin esperar y abre apenas queda libre', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const open = jest.fn().mockReturnValue('cmd-7');
      const outcomes: HeldOpenOutcome[] = [];

      const disposition = await service.openWhenClear(ORG_A, open, (o) => {
        outcomes.push(o);
      });

      expect(disposition).toBe('held');
      expect(open).not.toHaveBeenCalled();

      await advanceWithHeartbeat(service, true, 2000);
      expect(open).not.toHaveBeenCalled();

      await service.recordPresence(ORG_A, report(CAM_A, false));
      await jest.advanceTimersByTimeAsync(GATE_SAFETY_POLL_INTERVAL_MS);

      expect(open).toHaveBeenCalledTimes(1);
      expect(outcomes).toEqual([
        {
          kind: 'released',
          heldMs: expect.any(Number) as number,
          commandId: 'cmd-7',
        },
      ]);
      expect((outcomes[0] as { heldMs: number }).heldMs).toBeGreaterThanOrEqual(
        2000,
      );
    });

    it('la orden se crea en el instante de abrir, no al retener (issuedAt fresco)', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const stamps: number[] = [];
      const t0 = Date.now();

      await service.openWhenClear(
        ORG_A,
        () => {
          stamps.push(Date.now());
          return 'cmd';
        },
        jest.fn(),
      );
      await advanceWithHeartbeat(service, true, 10000);
      await service.recordPresence(ORG_A, report(CAM_A, false));
      await jest.advanceTimersByTimeAsync(500);

      expect(stamps).toHaveLength(1);
      expect(stamps[0] - t0).toBeGreaterThanOrEqual(10000);
    });

    it('timeout: pasados GATE_SAFETY_MAX_HOLD_MS con la puerta ocupada NO abre y avisa cancelled-timeout', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const open = jest.fn().mockReturnValue('cmd');
      const outcomes: HeldOpenOutcome[] = [];

      await service.openWhenClear(ORG_A, open, (o) => {
        outcomes.push(o);
      });
      await advanceWithHeartbeat(service, true, MAX_HOLD - 500);
      expect(outcomes).toHaveLength(0);

      await service.recordPresence(ORG_A, report(CAM_A, true));
      await jest.advanceTimersByTimeAsync(500);

      expect(open).not.toHaveBeenCalled();
      expect(outcomes).toEqual([
        { kind: 'cancelled-timeout', heldMs: MAX_HOLD },
      ]);

      // Tras cancelarse, nada queda programado.
      await jest.advanceTimersByTimeAsync(60000);
      expect(open).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('respeta GATE_SAFETY_MAX_HOLD_MS configurado', async () => {
      const { service } = build([camera()], {
        GATE_SAFETY_MAX_HOLD_MS: '3000',
      });
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const outcomes: HeldOpenOutcome[] = [];

      await service.openWhenClear(ORG_A, jest.fn(), (o) => {
        outcomes.push(o);
      });
      await advanceWithHeartbeat(service, true, 2500);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      await jest.advanceTimersByTimeAsync(500);

      expect(outcomes).toEqual([{ kind: 'cancelled-timeout', heldMs: 3000 }]);
    });

    it('sin señal + política block (default): retiene y al final cancela por no-signal', async () => {
      const { service } = build([camera()]);
      const open = jest.fn().mockReturnValue('cmd');
      const outcomes: HeldOpenOutcome[] = [];

      await expect(
        service.openWhenClear(ORG_A, open, (o) => {
          outcomes.push(o);
        }),
      ).resolves.toBe('held');
      await jest.advanceTimersByTimeAsync(MAX_HOLD);

      expect(open).not.toHaveBeenCalled();
      expect(outcomes).toEqual([
        { kind: 'cancelled-no-signal', heldMs: MAX_HOLD },
      ]);
    });

    it('sin señal + política open: abre en el acto', async () => {
      const { service } = build([camera()], {
        GATE_SAFETY_ON_NO_SIGNAL: 'open',
      });
      const open = jest.fn().mockReturnValue('cmd');
      await expect(service.openWhenClear(ORG_A, open, jest.fn())).resolves.toBe(
        'opened',
      );
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('la señal vuelve durante la espera (no-signal -> clear): abre', async () => {
      const { service } = build([camera()]);
      const open = jest.fn().mockReturnValue('cmd');
      await service.openWhenClear(ORG_A, open, jest.fn());
      await jest.advanceTimersByTimeAsync(4000);
      expect(open).not.toHaveBeenCalled();

      await service.recordPresence(ORG_A, report(CAM_A, false));
      await jest.advanceTimersByTimeAsync(500);
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('borran la zona durante la espera: se abre (ya no hay interlock)', async () => {
      const { service, repo } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const open = jest.fn().mockReturnValue('cmd');
      await service.openWhenClear(ORG_A, open, jest.fn());

      repo.rows = [camera({ guardianZones: [] })];
      await advanceWithHeartbeat(
        service,
        true,
        GATE_SAFETY_CONFIG_TTL_MS + 1500,
      );

      expect(open).toHaveBeenCalledTimes(1);
    });

    it('NO apila un segundo pulso: una apertura mientras otra espera se une a ella', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const open1 = jest.fn().mockReturnValue('cmd-1');
      const open2 = jest.fn().mockReturnValue('cmd-2');
      const first: HeldOpenOutcome[] = [];
      const second: HeldOpenOutcome[] = [];

      await expect(
        service.openWhenClear(ORG_A, open1, (o) => {
          first.push(o);
        }),
      ).resolves.toBe('held');
      await expect(
        service.openWhenClear(ORG_A, open2, (o) => {
          second.push(o);
        }),
      ).resolves.toBe('joined');

      await service.recordPresence(ORG_A, report(CAM_A, false));
      await jest.advanceTimersByTimeAsync(500);

      expect(open1).toHaveBeenCalledTimes(1);
      expect(open2).not.toHaveBeenCalled();
      expect(first).toHaveLength(1);
      expect(second).toEqual(first);
    });

    it('se une aunque el estado ya sea clear si la retención sigue pendiente (no abre por su cuenta)', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const open1 = jest.fn().mockReturnValue('cmd-1');
      const open2 = jest.fn().mockReturnValue('cmd-2');
      await service.openWhenClear(ORG_A, open1, jest.fn());

      await service.recordPresence(ORG_A, report(CAM_A, false));
      await expect(
        service.openWhenClear(ORG_A, open2, jest.fn()),
      ).resolves.toBe('joined');
      expect(open2).not.toHaveBeenCalled();
    });

    it('terminada una retención, una apertura nueva decide por su cuenta', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      await service.openWhenClear(
        ORG_A,
        jest.fn().mockReturnValue('a'),
        jest.fn(),
      );
      await service.recordPresence(ORG_A, report(CAM_A, false));
      await jest.advanceTimersByTimeAsync(500);

      const open = jest.fn().mockReturnValue('b');
      await service.recordPresence(ORG_A, report(CAM_A, false));
      await expect(service.openWhenClear(ORG_A, open, jest.fn())).resolves.toBe(
        'opened',
      );
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('las retenciones son por condominio', async () => {
      const { service } = build([
        camera(),
        camera({ id: CAM_B, organizationId: ORG_B }),
      ]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      await service.recordPresence(ORG_B, report(CAM_B, false));
      const openA = jest.fn().mockReturnValue('a');
      const openB = jest.fn().mockReturnValue('b');

      await expect(
        service.openWhenClear(ORG_A, openA, jest.fn()),
      ).resolves.toBe('held');
      await expect(
        service.openWhenClear(ORG_B, openB, jest.fn()),
      ).resolves.toBe('opened');
      expect(openB).toHaveBeenCalledTimes(1);
      expect(openA).not.toHaveBeenCalled();
    });

    it('si open() lanza al liberar: desenlace failed, sin excepción sin manejar', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const outcomes: HeldOpenOutcome[] = [];
      await service.openWhenClear(
        ORG_A,
        () => {
          throw new Error('hub caído');
        },
        (o) => {
          outcomes.push(o);
        },
      );

      await service.recordPresence(ORG_A, report(CAM_A, false));
      await jest.advanceTimersByTimeAsync(500);

      expect(outcomes).toEqual([
        { kind: 'failed', heldMs: expect.any(Number) as number },
      ]);
    });

    it('un listener que rechaza no deja una promesa sin manejar', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      await service.openWhenClear(ORG_A, jest.fn().mockReturnValue('c'), () =>
        Promise.reject(new Error('BD caída')),
      );
      await service.recordPresence(ORG_A, report(CAM_A, false));
      await jest.advanceTimersByTimeAsync(500);
      // Sin `unhandledRejection` el test termina normal.
      expect(errorLog).toHaveBeenCalled();
    });

    it('apagado del servicio con una apertura pendiente: no abre y limpia los timers', async () => {
      const { service } = build([camera()]);
      await service.recordPresence(ORG_A, report(CAM_A, true));
      const open = jest.fn().mockReturnValue('c');
      const outcomes: HeldOpenOutcome[] = [];
      await service.openWhenClear(ORG_A, open, (o) => {
        outcomes.push(o);
      });

      service.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(60000);

      expect(open).not.toHaveBeenCalled();
      expect(outcomes).toEqual([{ kind: 'aborted', heldMs: 0 }]);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
