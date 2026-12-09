import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { QueryFailedError, type DataSource, type Repository } from 'typeorm';
import type { PushDevice } from '../entities/push-device.entity';
import {
  MAX_CONSECUTIVE_PUSH_FAILURES,
  MAX_PUSH_DEVICES_PER_USER,
  PUSH_DEVICE_INACTIVE_DAYS,
  PUSH_ENDPOINT_CONFLICT_MESSAGE,
  PushDevicesService,
} from './push-devices.service';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc-token';
const KEYS = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

type Row = Partial<PushDevice> & {
  id: string;
  endpoint: string;
  userId: string;
};

describe('PushDevicesService', () => {
  let rows: Row[];
  let nextId: number;
  let repo: {
    find: jest.Mock;
    findOne: jest.Mock;
    findOneOrFail: jest.Mock;
    exist: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    softDelete: jest.Mock;
    update: jest.Mock;
  };
  let query: jest.Mock;
  let service: PushDevicesService;

  const owner = { id: 'user-1', organizationId: 'org-1' };

  beforeEach(() => {
    rows = [];
    nextId = 1;
    const active = () => rows.filter((row) => !row.deletedAt);
    repo = {
      find: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(active().filter((row) => row.userId === where.userId)),
      ),
      findOne: jest.fn(
        ({
          where,
          withDeleted,
        }: {
          where: Partial<Row>;
          withDeleted?: boolean;
        }) =>
          Promise.resolve(
            (withDeleted ? rows : active()).find((row) =>
              Object.entries(where).every(
                ([key, value]) => row[key as keyof Row] === value,
              ),
            ) ?? null,
          ),
      ),
      findOneOrFail: jest.fn(({ where }: { where: Partial<Row> }) =>
        Promise.resolve(
          rows.find((row) =>
            Object.entries(where).every(
              ([key, value]) => row[key as keyof Row] === value,
            ),
          ),
        ),
      ),
      exist: jest.fn(
        ({ where }: { where: { userId: string; endpoint: string } }) =>
          Promise.resolve(
            active().some(
              (row) =>
                row.userId === where.userId && row.endpoint === where.endpoint,
            ),
          ),
      ),
      count: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(
          active().filter((row) => row.userId === where.userId).length,
        ),
      ),
      create: jest.fn((data: Partial<Row>) => ({ ...data })),
      save: jest.fn((row: Partial<Row>) => {
        if (!row.id) {
          row.id = `device-${nextId++}`;
          row.createdAt = new Date('2026-12-09T12:00:00Z');
          rows.push(row as Row);
        }
        return Promise.resolve(row);
      }),
      softDelete: jest.fn((criteria: { id?: string }) => {
        for (const row of rows) {
          if (criteria.id === undefined || row.id === criteria.id) {
            row.deletedAt = new Date();
          }
        }
        return Promise.resolve({ affected: 1 });
      }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    query = jest.fn().mockResolvedValue([]);
    service = new PushDevicesService(
      repo as unknown as Repository<PushDevice>,
      { query } as unknown as DataSource,
    );
  });

  describe('registro', () => {
    it('crea el equipo con etiqueta legible, condominio y marca de actividad', async () => {
      const view = await service.register(
        owner,
        { endpoint: ENDPOINT, ...KEYS },
        CHROME_WINDOWS,
      );

      expect(view).toMatchObject({ label: 'Chrome en Windows', current: true });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: 'user-1',
        organizationId: 'org-1',
        endpoint: ENDPOINT,
        p256dh: KEYS.p256dh,
        auth: KEYS.auth,
        consecutiveFailures: 0,
      });
    });

    it('la vista NUNCA incluye el endpoint ni las claves', async () => {
      const view = await service.register(
        owner,
        { endpoint: ENDPOINT, ...KEYS },
        CHROME_WINDOWS,
      );
      const serialized = JSON.stringify(view);

      expect(serialized).not.toContain(ENDPOINT);
      expect(serialized).not.toContain('fcm.googleapis.com');
      expect(serialized).not.toContain(KEYS.p256dh);
      expect(serialized).not.toContain(KEYS.auth);
      expect(Object.keys(view).sort()).toEqual(
        [
          'createdAt',
          'current',
          'id',
          'label',
          'lastSeenAt',
          'lastSuccessAt',
        ].sort(),
      );
    });

    it('es idempotente por endpoint: registrar dos veces deja una sola fila', async () => {
      await service.register(
        owner,
        { endpoint: ENDPOINT, ...KEYS },
        CHROME_WINDOWS,
      );
      await service.register(
        owner,
        { endpoint: ENDPOINT, ...KEYS, auth: 'z'.repeat(22) },
        CHROME_WINDOWS,
      );

      expect(rows).toHaveLength(1);
      expect(rows[0].auth).toBe('z'.repeat(22));
    });

    it('un equipo dado de baja se reactiva y, si era de otro usuario con la MISMA suscripción (tablet compartida), pasa al nuevo', async () => {
      rows.push({
        id: 'device-old',
        userId: 'user-anterior',
        organizationId: 'org-1',
        endpoint: ENDPOINT,
        p256dh: KEYS.p256dh,
        auth: KEYS.auth,
        deletedAt: new Date(),
        consecutiveFailures: 5,
        createdAt: new Date(0),
      });

      const view = await service.register(
        owner,
        { endpoint: ENDPOINT, ...KEYS },
        CHROME_WINDOWS,
      );

      expect(view.id).toBe('device-old');
      expect(rows[0]).toMatchObject({
        userId: 'user-1',
        deletedAt: null,
        consecutiveFailures: 0,
      });
    });

    describe('traspaso de un endpoint que es de OTRO usuario (prueba de posesión)', () => {
      const ownedByOther = (overrides: Partial<Row> = {}): Row => ({
        id: 'device-del-conserje',
        userId: 'conserje',
        organizationId: 'org-1',
        endpoint: ENDPOINT,
        p256dh: KEYS.p256dh,
        auth: KEYS.auth,
        label: 'Chrome en Windows',
        createdAt: new Date(0),
        ...overrides,
      });

      it('con p256dh y auth idénticos pasa al nuevo usuario (misma suscripción: tablet compartida)', async () => {
        rows.push(ownedByOther());

        const view = await service.register(
          owner,
          { endpoint: ENDPOINT, ...KEYS },
          CHROME_WINDOWS,
        );

        expect(view.id).toBe('device-del-conserje');
        expect(rows[0].userId).toBe('user-1');
      });

      it('con claves distintas responde 409 SIN decir de quién es y no toca la fila', async () => {
        rows.push(ownedByOther());

        const attempt = service.register(
          owner,
          { endpoint: ENDPOINT, p256dh: 'C'.repeat(87), auth: 'b'.repeat(22) },
          CHROME_WINDOWS,
        );

        await expect(attempt).rejects.toThrow(ConflictException);
        await expect(attempt).rejects.toThrow(PUSH_ENDPOINT_CONFLICT_MESSAGE);
        await expect(attempt).rejects.not.toThrow(/conserje|user-|org-/i);
        expect(rows[0]).toMatchObject({
          userId: 'conserje',
          p256dh: KEYS.p256dh,
          auth: KEYS.auth,
        });
      });

      it('con solo una de las dos claves igual es 409', async () => {
        rows.push(ownedByOther());

        await expect(
          service.register(
            owner,
            { endpoint: ENDPOINT, ...KEYS, auth: 'b'.repeat(22) },
            CHROME_WINDOWS,
          ),
        ).rejects.toThrow(ConflictException);
        await expect(
          service.register(
            owner,
            { endpoint: ENDPOINT, ...KEYS, p256dh: 'C'.repeat(87) },
            CHROME_WINDOWS,
          ),
        ).rejects.toThrow(ConflictException);
        expect(rows[0].userId).toBe('conserje');
      });

      it('también aplica si la fila de otro usuario está dada de baja', async () => {
        rows.push(ownedByOther({ deletedAt: new Date() }));

        await expect(
          service.register(
            owner,
            {
              endpoint: ENDPOINT,
              p256dh: 'C'.repeat(87),
              auth: 'b'.repeat(22),
            },
            CHROME_WINDOWS,
          ),
        ).rejects.toThrow(ConflictException);
        expect(rows[0].userId).toBe('conserje');
      });

      it('el dueño sí puede cambiar sus propias claves (renovó la suscripción)', async () => {
        rows.push(ownedByOther({ userId: 'user-1' }));

        await service.register(
          owner,
          { endpoint: ENDPOINT, p256dh: 'C'.repeat(87), auth: 'b'.repeat(22) },
          CHROME_WINDOWS,
        );

        expect(rows[0]).toMatchObject({
          userId: 'user-1',
          p256dh: 'C'.repeat(87),
        });
      });

      it('si pierde la carrera de inserción contra OTRO usuario, la misma regla se aplica a la fila ganadora', async () => {
        const unique = Object.assign(
          new QueryFailedError('insert', [], new Error('dup')),
          { driverError: { code: '23505' } },
        );
        repo.findOne.mockResolvedValueOnce(null);
        repo.save.mockRejectedValueOnce(unique);
        rows.push(ownedByOther());

        await expect(
          service.register(
            owner,
            {
              endpoint: ENDPOINT,
              p256dh: 'C'.repeat(87),
              auth: 'b'.repeat(22),
            },
            CHROME_WINDOWS,
          ),
        ).rejects.toThrow(ConflictException);
      });
    });

    it('tope de equipos activos por usuario (409), pero un equipo que ya es suyo siempre se actualiza', async () => {
      for (let i = 0; i < MAX_PUSH_DEVICES_PER_USER; i += 1) {
        rows.push({
          id: `d${i}`,
          userId: 'user-1',
          endpoint: `https://fcm.googleapis.com/fcm/send/${i}`,
          createdAt: new Date(0),
        });
      }

      await expect(
        service.register(
          owner,
          { endpoint: ENDPOINT, ...KEYS },
          CHROME_WINDOWS,
        ),
      ).rejects.toThrow(ConflictException);
      await expect(
        service.register(
          owner,
          { endpoint: 'https://fcm.googleapis.com/fcm/send/3', ...KEYS },
          CHROME_WINDOWS,
        ),
      ).resolves.toMatchObject({ id: 'd3' });
    });

    it('rechaza endpoints fuera de la lista blanca y claves mal formadas', async () => {
      await expect(
        service.register(
          owner,
          { endpoint: 'https://example.com/x', ...KEYS },
          undefined,
        ),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.register(
          owner,
          { endpoint: ENDPOINT, p256dh: 'corta', auth: KEYS.auth },
          undefined,
        ),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.register(
          owner,
          { endpoint: ENDPOINT, p256dh: KEYS.p256dh, auth: '¡¡' },
          undefined,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(rows).toHaveLength(0);
    });

    it('dos altas simultáneas del mismo endpoint: la que pierde la inserción actualiza la fila ganadora', async () => {
      const unique = Object.assign(
        new QueryFailedError('insert', [], new Error('dup')),
        {
          driverError: { code: '23505' },
        },
      );
      repo.findOne.mockResolvedValueOnce(null); // no existía al mirar
      repo.save.mockRejectedValueOnce(unique); // otro pedido insertó antes
      rows.push({
        id: 'ganadora',
        userId: 'user-1',
        endpoint: ENDPOINT,
        lastSeenAt: new Date(0),
        createdAt: new Date(0),
      });

      const view = await service.register(
        owner,
        { endpoint: ENDPOINT, ...KEYS },
        CHROME_WINDOWS,
      );

      expect(view.id).toBe('ganadora');
    });
  });

  describe('lista y baja', () => {
    beforeEach(async () => {
      await service.register(
        owner,
        { endpoint: ENDPOINT, ...KEYS },
        CHROME_WINDOWS,
      );
      await service.register(
        owner,
        { endpoint: 'https://web.push.apple.com/QGxxxxxxxx', ...KEYS },
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1',
      );
    });

    it('la lista NO marca "este equipo" ni recibe el endpoint (iría en la URL)', async () => {
      const list = await service.list('user-1');

      expect(list.map((device) => device.label)).toEqual([
        'Chrome en Windows',
        'Safari en iPhone',
      ]);
      expect(list.every((device) => !('current' in device))).toBe(true);
      expect(JSON.stringify(list)).not.toContain('fcm.googleapis.com');
    });

    it('findCurrent identifica el equipo de ESTE navegador por el endpoint (normalizado) del cuerpo', async () => {
      const view = await service.findCurrent(
        'user-1',
        'https://FCM.googleapis.com/fcm/send/abc-token',
      );

      expect(view).toMatchObject({
        id: 'device-1',
        label: 'Chrome en Windows',
        current: true,
      });
      expect(JSON.stringify(view)).not.toContain(ENDPOINT);
    });

    it('findCurrent: 404 si no es de este usuario o no existe; 400 si el endpoint no es válido', async () => {
      await expect(
        service.findCurrent('otra-persona', ENDPOINT),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.findCurrent(
          'user-1',
          'https://fcm.googleapis.com/fcm/send/otro',
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(service.findCurrent('user-1', 'basura')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('solo lista los equipos del usuario', async () => {
      expect(await service.list('otra-persona')).toEqual([]);
    });

    it('quitar un equipo propio es una baja lógica', async () => {
      await service.remove('user-1', 'device-1');
      expect(rows[0].deletedAt).toBeInstanceOf(Date);
      expect(rows).toHaveLength(2);
    });

    it('quitar el equipo de otra persona o uno inexistente: 404', async () => {
      await expect(service.remove('otra-persona', 'device-1')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.remove('user-1', 'no-existe')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('baja SIN sesión por prueba de posesión', () => {
    beforeEach(async () => {
      await service.register(
        owner,
        { endpoint: ENDPOINT, ...KEYS },
        CHROME_WINDOWS,
      );
    });

    it('con el endpoint y AMBAS claves correctas da de baja el equipo', async () => {
      const released = await service.releaseByPossession({
        endpoint: ENDPOINT,
        ...KEYS,
      });

      expect(released).toBe(true);
      expect(repo.softDelete).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'device-1' }),
      );
      expect(rows[0].deletedAt).toBeInstanceOf(Date);
    });

    it('con claves distintas no hace nada (y no lo dice)', async () => {
      const released = await service.releaseByPossession({
        endpoint: ENDPOINT,
        p256dh: KEYS.p256dh,
        auth: 'b'.repeat(22),
      });

      expect(released).toBe(false);
      expect(repo.softDelete).not.toHaveBeenCalled();
      expect(rows[0].deletedAt).toBeUndefined();
    });

    it('un endpoint desconocido tampoco hace nada ni lanza', async () => {
      await expect(
        service.releaseByPossession({
          endpoint: 'https://fcm.googleapis.com/fcm/send/desconocido',
          ...KEYS,
        }),
      ).resolves.toBe(false);
      expect(repo.softDelete).not.toHaveBeenCalled();
    });

    it('un cuerpo que no es una suscripción válida es 400', async () => {
      await expect(
        service.releaseByPossession({
          endpoint: 'https://example.com/x',
          ...KEYS,
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.releaseByPossession({
          endpoint: ENDPOINT,
          p256dh: 'corta',
          auth: KEYS.auth,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('equipos a los que se puede enviar (se verifica al enviar, no en una limpieza)', () => {
    it('consulta con usuario ACTIVO, equipo vigente y el condominio DEL AVISO', async () => {
      query.mockResolvedValueOnce([
        {
          id: 'd1',
          userId: 'user-1',
          endpoint: ENDPOINT,
          p256dh: KEYS.p256dh,
          auth: KEYS.auth,
        },
      ]);

      const devices = await service.findDeliverableDevices('user-1', 'org-1');

      expect(devices).toHaveLength(1);
      const [sql, params] = query.mock.calls[0] as [string, unknown[]];
      expect(params).toEqual(['user-1', 'org-1']);
      expect(sql).toContain(`u."deletedAt" IS NULL`);
      expect(sql).toContain(`d."deletedAt" IS NULL`);
      expect(sql).toContain('d."organizationId" = $2::uuid');
    });

    it('un equipo sin condominio (super administrador) y un aviso sin condominio no restringen', async () => {
      await service.findDeliverableDevices('user-1', null);

      const [sql, params] = query.mock.calls[0] as [string, unknown[]];
      expect(params).toEqual(['user-1', null]);
      // Sin condominio del aviso ($2 nulo) o con equipo sin condominio: pasa.
      expect(sql).toContain('$2::uuid IS NULL');
      expect(sql).toContain('d."organizationId" IS NULL');
    });

    it('NO compara contra la membresía más antigua (un usuario con dos condominios no se queda sin avisos)', async () => {
      await service.findDeliverableDevices('user-1', 'org-2');

      const [sql] = query.mock.calls[0] as [string, unknown[]];
      expect(sql).not.toContain('FROM member');
      expect(sql).not.toContain('ORDER BY m."createdAt"');
    });
  });

  describe('rechazos permanentes', () => {
    it('los rechazos seguidos se cuentan y al llegar al tope el equipo se da de baja', async () => {
      query.mockResolvedValueOnce([
        { failures: MAX_CONSECUTIVE_PUSH_FAILURES - 1 },
      ]);
      await service.recordRejection('d1');
      expect(repo.softDelete).not.toHaveBeenCalled();

      query.mockResolvedValueOnce([
        { failures: MAX_CONSECUTIVE_PUSH_FAILURES },
      ]);
      await service.recordRejection('d1');
      expect(repo.softDelete).toHaveBeenCalledTimes(1);
    });

    it('un envío correcto reinicia el contador', async () => {
      await service.recordSuccess('d1');
      expect(repo.update).toHaveBeenCalledWith(
        { id: 'd1' },
        expect.objectContaining({
          consecutiveFailures: 0,
          lastSuccessAt: expect.any(Date) as unknown,
        }),
      );
    });
  });

  it('baja por inactividad: solo equipos vigentes sin actividad en el plazo', async () => {
    repo.softDelete.mockResolvedValueOnce({ affected: 3 });

    const affected = await service.deactivateInactiveDevices();

    expect(affected).toBe(3);
    const [criteria] = repo.softDelete.mock.calls[0] as [
      { lastSeenAt: { value: Date }; deletedAt: unknown },
    ];
    const cutoff = criteria.lastSeenAt.value.getTime();
    const expected =
      Date.now() - PUSH_DEVICE_INACTIVE_DAYS * 24 * 60 * 60 * 1000;
    expect(Math.abs(cutoff - expected)).toBeLessThan(5_000);
    expect(criteria.deletedAt).toBeDefined();
  });

  it('la baja por inactividad nunca lanza (el cron sigue en la próxima corrida)', async () => {
    repo.softDelete.mockRejectedValueOnce(new Error('db'));
    await expect(service.deactivateInactiveDevices()).resolves.toBe(0);
  });
});
