import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { Notification } from './entities/notification.entity';
import {
  NotificationsQueryService,
  RESTORE_WINDOW_MINUTES,
  decodeCursor,
  encodeCursor,
} from './notifications-query.service';
import type { NotificationsService } from './notifications.service';
import type { UserNamesLookup } from './user-names.lookup';

describe('cursor de paginación', () => {
  const row = {
    id: '2f6c7f5e-8f4d-4e6b-9b61-3f1f0a5b7a10',
    createdAt: new Date('2026-12-09T15:00:00.123Z'),
  };

  it('codifica y decodifica sin perder el milisegundo', () => {
    const decoded = decodeCursor(encodeCursor(row));
    expect(decoded.id).toBe(row.id);
    expect(decoded.createdAt.toISOString()).toBe('2026-12-09T15:00:00.123Z');
  });

  it.each([
    ['vacío', ''],
    ['no es base64url', '!!!no es un cursor!!!'],
    [
      'base64 de basura',
      Buffer.from('hola mundo hola mundo').toString('base64url'),
    ],
    [
      'fecha inválida',
      Buffer.from(`2026-13-45T99:99:99.000Z|${row.id}`).toString('base64url'),
    ],
    [
      'id que no es uuid',
      Buffer.from('2026-12-09T15:00:00.000Z|DROP TABLE x;--').toString(
        'base64url',
      ),
    ],
    ['demasiado largo', 'a'.repeat(500)],
  ])(
    'rechaza un cursor %s con 400 (nunca llega a la consulta)',
    (_label, raw) => {
      expect(() => decodeCursor(raw)).toThrow(BadRequestException);
    },
  );
});

describe('NotificationsQueryService: acciones sobre los avisos propios', () => {
  let repo: {
    softDelete: jest.Mock;
    findOne: jest.Mock;
    findOneOrFail: jest.Mock;
    restore: jest.Mock;
  };
  let writer: {
    emitUpdated: jest.Mock;
    emitCounters: jest.Mock;
    countersOf: jest.Mock;
  };
  let service: NotificationsQueryService;

  beforeEach(() => {
    repo = {
      softDelete: jest.fn().mockResolvedValue({ affected: 1 }),
      findOne: jest.fn(),
      findOneOrFail: jest.fn(),
      restore: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    writer = {
      emitUpdated: jest.fn(),
      emitCounters: jest.fn().mockResolvedValue(undefined),
      countersOf: jest.fn(),
    };
    service = new NotificationsQueryService(
      repo as unknown as Repository<Notification>,
      writer as unknown as NotificationsService,
      {
        namesOf: jest.fn().mockResolvedValue(new Map()),
      } as unknown as UserNamesLookup,
    );
  });

  it('eliminar es un borrado lógico acotado al dueño (nunca el aviso de otro) y avisa a sus otros equipos', async () => {
    await service.remove('u-1', 'n-1');

    expect(repo.softDelete).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'n-1', recipientId: 'u-1' }),
    );
    expect(writer.emitUpdated).toHaveBeenCalledWith('u-1', {
      ids: ['n-1'],
      patch: { deleted: true },
    });
    expect(writer.emitCounters).toHaveBeenCalledWith(['u-1']);
  });

  it('eliminar el aviso de otra persona o uno inexistente: 404', async () => {
    repo.softDelete.mockResolvedValue({ affected: 0 });
    await expect(service.remove('u-1', 'ajeno')).rejects.toThrow(
      NotFoundException,
    );
    expect(writer.emitUpdated).not.toHaveBeenCalled();
  });

  describe('deshacer la eliminación', () => {
    const deletedRow = (minutesAgo: number) => ({
      id: 'n-1',
      recipientId: 'u-1',
      deletedAt: new Date(Date.now() - minutesAgo * 60_000),
    });

    it('dentro de la ventana lo restaura, lo devuelve y avisa', async () => {
      repo.findOne.mockResolvedValue(deletedRow(2));
      repo.findOneOrFail.mockResolvedValue({
        id: 'n-1',
        recipientId: 'u-1',
        eventKey: 'visit.left',
        type: 'VISIT_CHECK_OUT',
        title: 't',
        message: 'm',
        priority: 'normal',
        read: true,
        readAt: new Date(),
        data: null,
        createdAt: new Date(),
        deletedAt: null,
        expiresAt: null,
        needsResponse: false,
        resolvedAt: null,
        resolvedById: null,
        resolution: null,
        targetPath: null,
      });

      const item = await service.restore('u-1', 'n-1');

      expect(repo.restore).toHaveBeenCalledWith({
        id: 'n-1',
        recipientId: 'u-1',
      });
      expect(item.id).toBe('n-1');
      expect(typeof item.serverNow).toBe('string');
      expect(writer.emitUpdated).toHaveBeenCalledWith('u-1', {
        ids: ['n-1'],
        patch: { deleted: false },
      });
    });

    it(`pasados ${RESTORE_WINDOW_MINUTES} minutos ya no se puede (400)`, async () => {
      repo.findOne.mockResolvedValue(deletedRow(RESTORE_WINDOW_MINUTES + 1));
      await expect(service.restore('u-1', 'n-1')).rejects.toThrow(
        BadRequestException,
      );
      expect(repo.restore).not.toHaveBeenCalled();
    });

    it('un aviso que no es del usuario o no está eliminado: 404', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.restore('u-1', 'n-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(repo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'n-1',
            recipientId: 'u-1',
          }) as unknown,
          withDeleted: true,
        }),
      );
    });
  });

  it('el resumen devuelve los contadores reales (no los de las filas cargadas)', async () => {
    writer.countersOf.mockResolvedValue(
      new Map([['u-1', { unread: 134, pendingResponses: 3 }]]),
    );
    await expect(service.summary('u-1')).resolves.toEqual({
      unread: 134,
      pendingResponses: 3,
      serverNow: expect.any(String) as unknown,
    });

    writer.countersOf.mockResolvedValue(new Map());
    await expect(service.summary('u-sin-avisos')).resolves.toEqual({
      unread: 0,
      pendingResponses: 0,
      serverNow: expect.any(String) as unknown,
    });
  });

  it('el resumen incluye la hora del servidor (para corregir el desfase del reloj del cliente)', async () => {
    writer.countersOf.mockResolvedValue(new Map());

    const { serverNow } = await service.summary('u-1');

    expect(Math.abs(Date.parse(serverNow) - Date.now())).toBeLessThan(5_000);
  });

  describe('lista paginada y detalle', () => {
    const rowAt = (id: string, createdAt: string) => ({
      id,
      recipientId: 'u-1',
      eventKey: 'visit.left',
      type: 'VISIT_CHECK_OUT',
      title: 't',
      message: 'm',
      priority: 'normal',
      read: false,
      readAt: null,
      data: null,
      createdAt: new Date(createdAt),
      deletedAt: null,
      expiresAt: null,
      needsResponse: false,
      resolvedAt: null,
      resolvedById: null,
      resolution: null,
      targetPath: null,
      groupId: null,
    });

    /** QueryBuilder falso: registra las llamadas y responde filas y total fijos. */
    function listBuilder(rows: unknown[]) {
      const calls: Record<string, unknown[][]> = {};
      const proxy: unknown = new Proxy(
        {},
        {
          get: (_target, property: string) => {
            if (property === 'getCount')
              return () => Promise.resolve(rows.length);
            if (property === 'getMany') return () => Promise.resolve(rows);
            if (property === 'calls') return calls;
            return (...args: unknown[]) => {
              (calls[property] ??= []).push(args);
              return proxy;
            };
          },
        },
      );
      return proxy as { calls: Record<string, unknown[][]> };
    }

    it('la lista incluye serverNow', async () => {
      writer.countersOf.mockResolvedValue(new Map());
      const builder = listBuilder([]);
      (
        repo as unknown as { createQueryBuilder: jest.Mock }
      ).createQueryBuilder = jest.fn(() => builder);

      const result = await service.list('u-1', {});

      expect(Math.abs(Date.parse(result.serverNow) - Date.now())).toBeLessThan(
        5_000,
      );
    });

    it('el orden y la comparación del cursor usan el MISMO createdAt truncado a milisegundos (no se salta filas con microsegundos)', async () => {
      writer.countersOf.mockResolvedValue(new Map());
      const builder = listBuilder([
        rowAt(
          '2f6c7f5e-8f4d-4e6b-9b61-3f1f0a5b7a10',
          '2026-12-09T15:00:00.123Z',
        ),
      ]);
      (
        repo as unknown as { createQueryBuilder: jest.Mock }
      ).createQueryBuilder = jest.fn(() => builder);
      const cursor = encodeCursor({
        id: '2f6c7f5e-8f4d-4e6b-9b61-3f1f0a5b7a10',
        createdAt: new Date('2026-12-09T15:00:00.123Z'),
      });

      await service.list('u-1', { cursor });

      const truncated = `date_trunc('milliseconds', n."createdAt")`;
      expect(builder.calls.addSelect[0][0]).toBe(truncated);
      expect(builder.calls.orderBy[0]).toEqual(['"createdAtMs"', 'DESC']);
      const cursorClause = builder.calls.andWhere
        .map(([sql]) => sql as string)
        .find((sql) => sql.includes(':cursorAt'));
      expect(cursorClause).toContain(truncated);
    });

    it('el detalle trae serverNow y solo muestra los nombres de los demás destinatarios a quien puede', async () => {
      repo.findOne.mockResolvedValue(rowAt('n-1', '2026-12-09T15:00:00.000Z'));
      const others = [{ recipientId: 'u-2' }];
      (
        repo as unknown as { createQueryBuilder: jest.Mock }
      ).createQueryBuilder = jest.fn(() => {
        const proxy: unknown = new Proxy(
          {},
          {
            get: (_t, property: string) =>
              property === 'getRawMany'
                ? () => Promise.resolve(others)
                : () => proxy,
          },
        );
        return proxy;
      });
      (
        service as unknown as { names: { namesOf: jest.Mock } }
      ).names.namesOf.mockResolvedValue(new Map([['u-2', 'Ana']]));
      repo.findOne.mockResolvedValue({
        ...rowAt('n-1', '2026-12-09T15:00:00.000Z'),
        groupId: 'g-1',
      });

      const withNames = await service.detail('u-1', 'n-1', true);
      const withoutNames = await service.detail('u-1', 'n-1', false);

      expect(withNames.alsoReceivedBy).toEqual({
        count: 1,
        people: [{ id: 'u-2', name: 'Ana' }],
      });
      expect(withoutNames.alsoReceivedBy).toEqual({ count: 1, people: null });
      expect(typeof withNames.serverNow).toBe('string');
    });
  });
});
