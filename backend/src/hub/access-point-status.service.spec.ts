import type { Repository } from 'typeorm';
import { Hub, HubType } from './entities/hub.entity';
import { AccessPointStatusService } from './access-point-status.service';
import type { HubGateway } from './hub.gateway';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const SINCE = new Date('2026-12-09T10:00:00Z');

function hub(
  hubId: string,
  organizationId: string,
  config: unknown,
  location = 'Portón principal',
): Hub {
  return {
    id: `uuid-${hubId}`,
    hubId,
    organizationId,
    config,
    location,
    active: true,
    type: HubType.PHYSICAL_HUB,
  } as Hub;
}

describe('AccessPointStatusService', () => {
  let rows: Hub[];
  let find: jest.Mock;
  let states: Record<string, { connected: boolean; since: Date | null }>;
  let service: AccessPointStatusService;

  beforeEach(() => {
    rows = [];
    states = {};
    find = jest.fn(() => Promise.resolve(rows));
    service = new AccessPointStatusService(
      { find } as unknown as Repository<Hub>,
      {
        getConnectionState: (hubId: string) =>
          states[hubId] ?? { connected: false, since: null },
      } as unknown as HubGateway,
    );
  });

  it('acota la consulta al condominio y a los hubs activos', async () => {
    await service.listAccessPoints({
      organizationId: ORG_A,
      isSuperAdmin: false,
    });

    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          active: true,
          type: HubType.PHYSICAL_HUB,
          organizationId: ORG_A,
        },
      }),
    );
  });

  it('un actor sin condominio no ve ningún módulo', async () => {
    await service.listAccessPoints({
      organizationId: null,
      isSuperAdmin: false,
    });

    const where = (
      find.mock.calls[0] as [{ where: Record<string, unknown> }]
    )[0].where;
    expect(JSON.stringify(where)).not.toContain(ORG_B);
    expect(where.organizationId).toBeDefined();
    expect(where.organizationId).not.toBe(ORG_A);
  });

  it('devuelve solo id, nombre, tipo, conectado y desde cuándo', async () => {
    rows = [
      hub('hub-1', ORG_A, {
        accessType: 'vehicular',
        wifi: { ssid: 'secreto' },
        relayPins: [1, 2],
      }),
    ];
    states['hub-1'] = { connected: true, since: SINCE };

    const points = await service.listAccessPoints({
      organizationId: ORG_A,
      isSuperAdmin: false,
    });

    expect(points).toEqual([
      {
        id: 'uuid-hub-1',
        name: 'Portón principal',
        kind: 'vehicular',
        connected: true,
        since: SINCE.toISOString(),
      },
    ]);
    expect(Object.keys(points[0]).sort()).toEqual([
      'connected',
      'id',
      'kind',
      'name',
      'since',
    ]);
    expect(JSON.stringify(points)).not.toMatch(/secreto|ssid|relay/i);
  });

  it('tras un reinicio, un módulo que no se ha reconectado queda desconectado con since null', async () => {
    rows = [hub('hub-1', ORG_A, { accessType: 'pedestrian' }, '  ')];

    const points = await service.listAccessPoints({
      organizationId: ORG_A,
      isSuperAdmin: false,
    });

    expect(points).toEqual([
      {
        id: 'uuid-hub-1',
        name: 'Puerta peatonal',
        kind: 'pedestrian',
        connected: false,
        since: null,
      },
    ]);
  });

  it('los hubs `all` o sin accessType válido no quedan invisibles: kind vehicular y, sin location, nombre "Accesos"', async () => {
    rows = [
      hub('hub-1', ORG_A, null, ' '),
      hub('hub-2', ORG_A, { accessType: 'all' }, ''),
      hub('hub-3', ORG_A, { accessType: 'cualquiera' }, 'Entrada norte'),
      hub('hub-4', ORG_A, { accessType: 'vehicular' }, ''),
    ];

    const points = await service.listAccessPoints({
      organizationId: ORG_A,
      isSuperAdmin: false,
    });

    expect(points.map((point) => [point.id, point.kind, point.name])).toEqual([
      ['uuid-hub-1', 'vehicular', 'Accesos'],
      ['uuid-hub-2', 'vehicular', 'Accesos'],
      ['uuid-hub-3', 'vehicular', 'Entrada norte'],
      ['uuid-hub-4', 'vehicular', 'Portón vehicular'],
    ]);
    expect(points.every((point) => point.connected === false)).toBe(true);
  });

  describe('getIntercom', () => {
    it('sin kiosco: null', async () => {
      rows = [];

      expect(
        await service.getIntercom({
          organizationId: ORG_A,
          isSuperAdmin: false,
        }),
      ).toBeNull();
    });

    it('con kiosco: conectado o no, y desde cuándo; consulta solo hubs web-kiosk del condominio', async () => {
      rows = [hub('kiosk-1', ORG_A, null)];
      states['kiosk-1'] = { connected: true, since: SINCE };

      const intercom = await service.getIntercom({
        organizationId: ORG_A,
        isSuperAdmin: false,
      });

      expect(intercom).toEqual({
        connected: true,
        since: SINCE.toISOString(),
      });
      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            active: true,
            type: HubType.WEB_KIOSK,
            organizationId: ORG_A,
          },
        }),
      );
    });

    it('con varios kioscos: conectado si alguno lo está', async () => {
      rows = [hub('k1', ORG_A, null), hub('k2', ORG_A, null)];
      states.k2 = { connected: true, since: SINCE };

      const intercom = await service.getIntercom({
        organizationId: ORG_A,
        isSuperAdmin: false,
      });

      expect(intercom?.connected).toBe(true);
    });

    it('kiosco caído sin fecha: connected false y since null', async () => {
      rows = [hub('k1', ORG_A, null)];

      expect(
        await service.getIntercom({
          organizationId: ORG_A,
          isSuperAdmin: false,
        }),
      ).toEqual({ connected: false, since: null });
    });
  });
});
