import type { FindOptionsWhere, Repository } from 'typeorm';
import type {
  NotificationsService,
  NotifyInput,
} from '../notifications/notifications.service';
import { LogLevel, SystemLog } from './entities/system-log.entity';
import {
  SYSTEM_ERRORS_DEDUPE_SECONDS,
  SYSTEM_ERRORS_THRESHOLD,
  SYSTEM_ERRORS_WINDOW_MINUTES,
  SystemErrorsMonitor,
} from './system-errors-monitor.service';

const NOW = new Date('2026-12-09T15:00:00.000Z');

describe('SystemErrorsMonitor (system.errors)', () => {
  let count: jest.Mock<
    Promise<number>,
    [{ where: FindOptionsWhere<SystemLog> }]
  >;
  let notify: jest.Mock<Promise<unknown[]>, [NotifyInput]>;
  let monitor: SystemErrorsMonitor;

  beforeEach(() => {
    count = jest
      .fn<Promise<number>, [{ where: FindOptionsWhere<SystemLog> }]>()
      .mockResolvedValue(0);
    notify = jest.fn<Promise<unknown[]>, [NotifyInput]>().mockResolvedValue([]);
    monitor = new SystemErrorsMonitor(
      { count } as unknown as Repository<SystemLog>,
      { notify } as unknown as NotificationsService,
    );
  });

  it('bajo el umbral no avisa', async () => {
    count.mockResolvedValue(SYSTEM_ERRORS_THRESHOLD - 1);

    await monitor.check(NOW);

    expect(notify).not.toHaveBeenCalled();
  });

  it('desde el umbral avisa UN solo aviso agregado, sin detalle de los errores, al super administrador', async () => {
    count.mockResolvedValue(SYSTEM_ERRORS_THRESHOLD + 4);

    await monitor.check(NOW);

    expect(notify).toHaveBeenCalledTimes(1);
    const [input] = notify.mock.calls[0] as [
      {
        eventKey: string;
        recipients: Record<string, unknown>;
        message: string;
        data: Record<string, unknown>;
        dedupe: { key: string; windowSeconds: number };
      },
    ];
    expect(input.eventKey).toBe('system.errors');
    // Regla `super-admin`: sin condominio.
    expect(input.recipients).toEqual({});
    expect(input.message).toBe(
      `Hubo ${SYSTEM_ERRORS_THRESHOLD + 4} errores en la última hora. Revisa los registros del sistema.`,
    );
    expect(input.data).toEqual({
      errorCount: SYSTEM_ERRORS_THRESHOLD + 4,
      windowMinutes: SYSTEM_ERRORS_WINDOW_MINUTES,
    });
    // Como máximo un aviso por hora.
    expect(input.dedupe).toEqual({
      key: 'system-errors',
      windowSeconds: 60 * 60,
    });
    expect(SYSTEM_ERRORS_DEDUPE_SECONDS).toBe(60 * 60);
  });

  it('cuenta solo ERROR y FATAL de la última hora', async () => {
    await monitor.check(NOW);

    const [{ where }] = count.mock.calls[0];
    const level = where.level as unknown as { value: LogLevel[] };
    expect(level.value).toEqual([LogLevel.ERROR, LogLevel.FATAL]);
    const createdAt = where.createdAt as unknown as { value: Date };
    expect(createdAt.value.getTime()).toBe(
      NOW.getTime() - SYSTEM_ERRORS_WINDOW_MINUTES * 60 * 1000,
    );
  });

  it('un fallo al contar o al avisar no lanza', async () => {
    count.mockRejectedValueOnce(new Error('BD caída'));
    await expect(monitor.check(NOW)).resolves.toBe(0);

    count.mockResolvedValue(SYSTEM_ERRORS_THRESHOLD);
    notify.mockRejectedValue(new Error('cae el aviso'));
    await expect(monitor.check(NOW)).resolves.toBe(0);
  });
});
