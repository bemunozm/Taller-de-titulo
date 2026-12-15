import { NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { clearHeadOfUser, setFamilyHead } from './family-head';

function managerWith(query: jest.Mock): EntityManager {
  return { query } as unknown as EntityManager;
}

describe('family-head', () => {
  describe('setFamilyHead', () => {
    it('bloquea la fila, escribe el nuevo titular y devuelve el anterior', async () => {
      const query = jest
        .fn()
        .mockResolvedValueOnce([{ headUserId: 'viejo' }])
        .mockResolvedValue([{ cancelled: 0 }]);

      const result = await setFamilyHead(managerWith(query), 'f1', 'nuevo');

      expect(result).toEqual({ previousHeadUserId: 'viejo' });
      expect(query).toHaveBeenNthCalledWith(
        1,
        expect.stringMatching(/FOR NO KEY UPDATE/),
        ['f1'],
      );
      expect(query).not.toHaveBeenCalledWith(
        expect.stringMatching(/FOR UPDATE/),
        expect.anything(),
      );
      expect(query).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('"deletedAt" IS NULL'),
        ['f1'],
      );
      expect(query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('UPDATE "families" SET "headUserId" = $2'),
        ['f1', 'nuevo'],
      );
    });

    it('si el titular CAMBIA cancela las solicitudes pendientes del hogar (con su auditoría de sistema); si no cambia, no toca nada', async () => {
      const query = jest
        .fn()
        .mockResolvedValueOnce([{ headUserId: 'viejo' }])
        .mockResolvedValue([{ cancelled: 1 }]);

      await setFamilyHead(managerWith(query), 'f1', 'nuevo');

      const cancel = query.mock.calls.find(([sql]) =>
        String(sql).includes(`SET "status" = 'cancelled'`),
      ) as [string, unknown[]] | undefined;
      expect(cancel?.[0]).toContain('INSERT INTO "audit_logs"');
      expect(cancel?.[1]).toEqual(['head-changed', 'f1', expect.any(String)]);
    });

    it('si ya es el titular no escribe (idempotente)', async () => {
      const query = jest.fn().mockResolvedValueOnce([{ headUserId: 'a' }]);

      await setFamilyHead(managerWith(query), 'f1', 'a');

      expect(query).toHaveBeenCalledTimes(1);
    });

    it('familia inexistente o eliminada: 404', async () => {
      const query = jest.fn().mockResolvedValueOnce([]);

      await expect(
        setFamilyHead(managerWith(query), 'f1', 'a'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('clearHeadOfUser', () => {
    it('quita la titularidad en toda familia salvo la indicada', async () => {
      const query = jest.fn().mockResolvedValue([]);

      await clearHeadOfUser(managerWith(query), 'u1', 'f-actual');

      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('"headUserId" = $1'),
        ['u1', 'f-actual'],
      );
    });

    it('cancela las solicitudes pendientes de CADA hogar que queda sin titular', async () => {
      const query = jest
        .fn()
        .mockResolvedValueOnce([{ id: 'fa' }, { id: 'fb' }])
        .mockResolvedValue([{ cancelled: 0 }]);

      await clearHeadOfUser(managerWith(query), 'u1');

      const cancelledFamilies = query.mock.calls
        .filter(([sql]) => String(sql).includes(`SET "status" = 'cancelled'`))
        .map(([, params]) => (params as unknown[])[1]);
      expect(cancelledFamilies).toEqual(['fa', 'fb']);
    });

    it('sin excepción pasa null', async () => {
      const query = jest.fn().mockResolvedValue([]);

      await clearHeadOfUser(managerWith(query), 'u1');

      expect(query).toHaveBeenCalledWith(expect.any(String), ['u1', null]);
    });
  });
});
