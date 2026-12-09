import type {
  NotificationsService,
  NotifyInput,
} from '../notifications/notifications.service';
import type { CameraStatusService } from './camera-status.service';
import type { PlateReaderReading } from './camera-status.service';
import {
  PLATE_READER_DEDUPE_SECONDS,
  PLATE_READER_DOWN_GRACE_MS,
  PlateReaderMonitor,
} from './plate-reader-monitor.service';

const MINUTE = 60 * 1000;

function reader(
  cameraId: string,
  state: 'up' | 'down',
  organizationId = 'org-a',
): PlateReaderReading {
  return {
    cameraId,
    cameraName: `Cámara ${cameraId}`,
    organizationId,
    state,
  };
}

describe('PlateReaderMonitor (camera.down)', () => {
  let readPlateReaders: jest.Mock<Promise<PlateReaderReading[] | null>, []>;
  let notify: jest.Mock<Promise<unknown[]>, [NotifyInput]>;
  let monitor: PlateReaderMonitor;

  beforeEach(() => {
    readPlateReaders = jest.fn<Promise<PlateReaderReading[] | null>, []>();
    notify = jest.fn<Promise<unknown[]>, [NotifyInput]>().mockResolvedValue([]);
    monitor = new PlateReaderMonitor(
      { readPlateReaders } as unknown as CameraStatusService,
      { notify } as unknown as NotificationsService,
    );
  });

  it('el lector caído avisa a administración recién tras más de 3 minutos seguidos, y UNA sola vez', async () => {
    readPlateReaders.mockResolvedValue([reader('cam-1', 'down')]);

    await monitor.check(0);
    await monitor.check(PLATE_READER_DOWN_GRACE_MS - MINUTE);
    expect(notify).not.toHaveBeenCalled();

    await monitor.check(PLATE_READER_DOWN_GRACE_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    const [input] = notify.mock.calls[0] as [
      {
        eventKey: string;
        recipients: { organizationId: string };
        message: string;
        data: Record<string, unknown>;
        dedupe: { key: string; windowSeconds: number };
      },
    ];
    expect(input.eventKey).toBe('camera.down');
    expect(input.recipients).toEqual({ organizationId: 'org-a' });
    expect(input.message).toContain('Cámara cam-1');
    expect(input.data).toEqual({
      cameraId: 'cam-1',
      cameraName: 'Cámara cam-1',
    });
    expect(input.dedupe).toEqual({
      key: 'camera-down:cam-1',
      windowSeconds: PLATE_READER_DEDUPE_SECONDS,
    });

    await monitor.check(PLATE_READER_DOWN_GRACE_MS + 10 * MINUTE);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('un reinicio del worker de menos de 3 minutos no avisa', async () => {
    readPlateReaders.mockResolvedValueOnce([reader('cam-1', 'down')]);
    await monitor.check(0);
    readPlateReaders.mockResolvedValueOnce([reader('cam-1', 'down')]);
    await monitor.check(2 * MINUTE);
    readPlateReaders.mockResolvedValueOnce([reader('cam-1', 'up')]);
    await monitor.check(2.5 * MINUTE);
    readPlateReaders.mockResolvedValue([reader('cam-1', 'down')]);
    await monitor.check(4 * MINUTE);
    await monitor.check(6 * MINUTE);

    expect(notify).not.toHaveBeenCalled();
  });

  it('sin lectura fiable del manager (null) no avisa ni hace avanzar la espera', async () => {
    readPlateReaders.mockResolvedValueOnce([reader('cam-1', 'down')]);
    await monitor.check(0);
    readPlateReaders.mockResolvedValue(null);

    await monitor.check(10 * MINUTE);
    await monitor.check(20 * MINUTE);

    expect(notify).not.toHaveBeenCalled();
  });

  it('arranque en frío: lo que ya estaba caído no avisa en la primera pasada', async () => {
    readPlateReaders.mockResolvedValue([
      reader('cam-1', 'down'),
      reader('cam-2', 'down', 'org-b'),
    ]);

    const first = await monitor.check(1_000_000);

    expect(first).toBe(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it('cada cámara avisa en SU condominio', async () => {
    readPlateReaders.mockResolvedValue([
      reader('cam-a', 'down', 'org-a'),
      reader('cam-b', 'down', 'org-b'),
      reader('cam-c', 'up', 'org-b'),
    ]);

    await monitor.check(0);
    await monitor.check(PLATE_READER_DOWN_GRACE_MS);

    const orgs = notify.mock.calls.map(
      ([input]) => input.recipients.organizationId,
    );
    expect(orgs.sort()).toEqual(['org-a', 'org-b']);
  });

  it('un fallo de notify o de la lectura no lanza ni detiene el monitor', async () => {
    readPlateReaders.mockResolvedValue([reader('cam-1', 'down')]);
    notify.mockRejectedValue(new Error('cae el aviso'));
    await monitor.check(0);
    await expect(monitor.check(PLATE_READER_DOWN_GRACE_MS)).resolves.toBe(0);

    readPlateReaders.mockRejectedValue(new Error('manager caído'));
    await expect(monitor.check(10 * MINUTE)).resolves.toBe(0);

    readPlateReaders.mockResolvedValue([]);
    await expect(monitor.check(11 * MINUTE)).resolves.toBe(0);
  });
});
