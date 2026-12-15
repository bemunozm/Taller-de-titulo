import type { Repository } from 'typeorm';
import type { NotificationsService } from '../notifications/notifications.service';
import { Hub, HubType } from './entities/hub.entity';
import {
  GATE_MODULE_DEDUPE_SECONDS,
  GATE_MODULE_OFFLINE_GRACE_MS,
  GateModuleMonitor,
} from './gate-module-monitor.service';
import type { HubGateway } from './hub.gateway';

const MINUTE = 60 * 1000;

function hub(
  hubId: string,
  overrides: Partial<Hub> = {},
): Pick<Hub, 'hubId' | 'organizationId' | 'location' | 'config'> {
  return {
    hubId,
    organizationId: 'org-a',
    location: 'Portón de entrada',
    config: { accessType: 'vehicular' },
    ...overrides,
  };
}

describe('GateModuleMonitor (gate-module.offline)', () => {
  let rows: Array<ReturnType<typeof hub>>;
  let connected: Set<string>;
  let find: jest.Mock;
  let notify: jest.Mock;
  let monitor: GateModuleMonitor;

  beforeEach(() => {
    rows = [hub('hub-1')];
    connected = new Set(['hub-1']);
    find = jest.fn(() => Promise.resolve(rows));
    notify = jest.fn().mockResolvedValue([]);
    monitor = new GateModuleMonitor(
      { find } as unknown as Repository<Hub>,
      {
        isHubConnected: (hubId: string) => connected.has(hubId),
      } as unknown as HubGateway,
      { notify } as unknown as NotificationsService,
    );
  });

  it('un módulo conectado no avisa nada', async () => {
    await monitor.check(0);
    await monitor.check(10 * MINUTE);

    expect(notify).not.toHaveBeenCalled();
  });

  it('sin conexión por más de 3 minutos seguidos: UN aviso a administración de su condominio', async () => {
    await monitor.check(0);
    connected.delete('hub-1');

    await monitor.check(MINUTE);
    await monitor.check(MINUTE + GATE_MODULE_OFFLINE_GRACE_MS - 1);
    expect(notify).not.toHaveBeenCalled();

    await monitor.check(MINUTE + GATE_MODULE_OFFLINE_GRACE_MS);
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
    expect(input.eventKey).toBe('gate-module.offline');
    expect(input.recipients).toEqual({ organizationId: 'org-a' });
    expect(input.message).toContain('del portón');
    expect(input.message).toContain('Portón de entrada');
    expect(input.data).toEqual({ hubId: 'hub-1', accessType: 'vehicular' });
    expect(input.dedupe).toEqual({
      key: 'gate-module-offline:hub-1',
      windowSeconds: GATE_MODULE_DEDUPE_SECONDS,
    });

    await monitor.check(60 * MINUTE);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('una reconexión de menos de 3 minutos (WiFi que se recupera) no avisa', async () => {
    await monitor.check(0);
    connected.delete('hub-1');
    await monitor.check(MINUTE);
    await monitor.check(2 * MINUTE);
    connected.add('hub-1');
    await monitor.check(2.5 * MINUTE);
    connected.delete('hub-1');
    await monitor.check(4 * MINUTE);
    await monitor.check(6 * MINUTE);

    expect(notify).not.toHaveBeenCalled();
  });

  it('arranque en frío: un módulo que nunca se vio conectado no avisa (aún no se instala o el servidor recién partió)', async () => {
    connected.clear();

    await monitor.check(0);
    await monitor.check(10 * MINUTE);
    await monitor.check(60 * MINUTE);

    expect(notify).not.toHaveBeenCalled();
  });

  it('tras reconectarse y volver a caer avisa de nuevo (una caída = un aviso)', async () => {
    await monitor.check(0);
    connected.delete('hub-1');
    await monitor.check(MINUTE);
    await monitor.check(4 * MINUTE);
    expect(notify).toHaveBeenCalledTimes(1);

    connected.add('hub-1');
    await monitor.check(5 * MINUTE);
    connected.delete('hub-1');
    await monitor.check(6 * MINUTE);
    await monitor.check(9 * MINUTE);

    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('solo vigila módulos con condominio y accessType (los que reciben aperturas)', async () => {
    rows = [
      hub('sin-org', { organizationId: null }),
      hub('sin-acceso', { config: {} }),
      hub('config-rota', { config: 'x' }),
      hub('peatonal', { config: { accessType: 'pedestrian' } }),
    ];
    connected = new Set(['sin-org', 'sin-acceso', 'config-rota', 'peatonal']);
    await monitor.check(0);
    connected.clear();

    await monitor.check(MINUTE);
    await monitor.check(5 * MINUTE);

    expect(notify).toHaveBeenCalledTimes(1);
    expect(
      (notify.mock.calls[0] as [{ message: string }])[0].message,
    ).toContain('de la puerta peatonal');
  });

  it('consulta solo módulos físicos activos', async () => {
    await monitor.check(0);

    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { active: true, type: HubType.PHYSICAL_HUB },
      }),
    );
  });

  it('un módulo dado de baja (ya no está en la lista) se olvida: no avisa', async () => {
    await monitor.check(0);
    connected.delete('hub-1');
    await monitor.check(MINUTE);
    rows = [];

    await monitor.check(10 * MINUTE);

    expect(notify).not.toHaveBeenCalled();
  });

  it('cada módulo avisa en su propio condominio', async () => {
    rows = [hub('hub-a'), hub('hub-b', { organizationId: 'org-b' })];
    connected = new Set(['hub-a', 'hub-b']);
    await monitor.check(0);
    connected.clear();
    await monitor.check(MINUTE);
    await monitor.check(5 * MINUTE);

    const orgs = notify.mock.calls.map(
      ([input]: [{ recipients: { organizationId: string } }]) =>
        input.recipients.organizationId,
    );
    expect(orgs.sort()).toEqual(['org-a', 'org-b']);
  });

  it('un error de la base o de notify no lanza ni detiene el monitor', async () => {
    find.mockRejectedValueOnce(new Error('BD caída'));
    await expect(monitor.check(0)).resolves.toBe(0);

    await monitor.check(MINUTE);
    connected.delete('hub-1');
    await monitor.check(2 * MINUTE);
    notify.mockRejectedValue(new Error('cae el aviso'));
    await expect(monitor.check(6 * MINUTE)).resolves.toBe(0);
  });
});
