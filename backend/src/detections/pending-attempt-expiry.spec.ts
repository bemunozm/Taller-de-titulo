import type { Repository } from 'typeorm';
import type { NotificationsService } from '../notifications/notifications.service';
import { AccessAttempt } from './entities/access-attempt.entity';
import {
  PENDING_EXPIRED_DEDUPE_SECONDS,
  expirePendingAttempts,
  fireAndForgetPendingAttemptsExpired,
  notifyPendingAttemptsExpired,
} from './pending-attempt-expiry';

function attempt(
  id: string,
  organizationId: string | null,
  plate: string | null = 'ABCD12',
): AccessAttempt {
  return {
    id,
    organizationId,
    requestedByCameraId: 'cam-1',
    detection: plate ? { id: `det-${id}`, plate } : null,
  } as unknown as AccessAttempt;
}

describe('pending-attempt-expiry (vehicle.pending-expired)', () => {
  let find: jest.Mock;
  let notify: jest.Mock;
  let repo: Repository<AccessAttempt>;
  let notifications: Pick<NotificationsService, 'notify'>;

  beforeEach(() => {
    find = jest.fn().mockResolvedValue([]);
    notify = jest.fn().mockResolvedValue([]);
    repo = { find } as unknown as Repository<AccessAttempt>;
    notifications = { notify };
  });

  describe('notifyPendingAttemptsExpired', () => {
    it('avisa a portería y administración del condominio del intento, con la patente enmascarada y diciendo que el portón no se abrió', async () => {
      find.mockResolvedValue([attempt('att-1', 'org-a')]);

      await notifyPendingAttemptsExpired(repo, notifications, ['att-1']);

      expect(notify).toHaveBeenCalledTimes(1);
      const [input] = notify.mock.calls[0] as [
        {
          eventKey: string;
          recipients: unknown;
          message: string;
          data: Record<string, unknown>;
          routeParams: unknown;
          dedupe: { key: string; windowSeconds: number };
        },
      ];
      expect(input.eventKey).toBe('vehicle.pending-expired');
      expect(input.recipients).toEqual({ organizationId: 'org-a' });
      expect(input.message).toContain('el portón no se abrió');
      expect(input.message).not.toContain('ABCD12');
      expect(JSON.stringify(input)).not.toContain('ABCD12');
      expect(input.data).toMatchObject({
        attemptId: 'att-1',
        detectionId: 'det-att-1',
        cameraId: 'cam-1',
      });
      expect(input.routeParams).toEqual({ attemptId: 'att-1' });
      expect(input.dedupe).toEqual({
        key: 'pending-expired:att-1',
        windowSeconds: PENDING_EXPIRED_DEDUPE_SECONDS,
      });
    });

    it('un aviso por intento; el intento sin condominio no avisa a nadie', async () => {
      find.mockResolvedValue([
        attempt('att-1', 'org-a'),
        attempt('att-2', 'org-b', null),
        attempt('att-3', null),
      ]);

      await notifyPendingAttemptsExpired(repo, notifications, [
        'att-1',
        'att-2',
        'att-3',
      ]);

      expect(notify).toHaveBeenCalledTimes(2);
      const orgs = notify.mock.calls.map(
        ([input]: [{ recipients: { organizationId: string } }]) =>
          input.recipients.organizationId,
      );
      expect(orgs).toEqual(['org-a', 'org-b']);
    });

    it('fireAndForgetPendingAttemptsExpired devuelve de inmediato y deja el aviso en segundo plano', async () => {
      find.mockResolvedValue([attempt('att-1', 'org-a')]);

      const result = fireAndForgetPendingAttemptsExpired(repo, notifications, [
        'att-1',
      ]);

      expect(result).toBeUndefined();
      await new Promise((resolve) => setImmediate(resolve));
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('fireAndForgetPendingAttemptsExpired: un error nunca queda como promesa sin atender', async () => {
      find.mockRejectedValue(new Error('BD caída'));

      expect(() =>
        fireAndForgetPendingAttemptsExpired(repo, notifications, ['att-1']),
      ).not.toThrow();
      await new Promise((resolve) => setImmediate(resolve));
    });

    it('sin ids no consulta ni avisa; si algo falla no lanza', async () => {
      await notifyPendingAttemptsExpired(repo, notifications, []);
      expect(find).not.toHaveBeenCalled();

      find.mockRejectedValue(new Error('BD caída'));
      await expect(
        notifyPendingAttemptsExpired(repo, notifications, ['att-1']),
      ).resolves.toBeUndefined();

      find.mockResolvedValue([attempt('att-1', 'org-a')]);
      notify.mockRejectedValue(new Error('cae el aviso'));
      await expect(
        notifyPendingAttemptsExpired(repo, notifications, ['att-1']),
      ).resolves.toBeUndefined();
    });
  });

  describe('expirePendingAttempts', () => {
    function repoWithUpdate(raw: unknown, affected: number | undefined) {
      const qb: Record<string, jest.Mock> = {};
      for (const method of [
        'update',
        'set',
        'where',
        'andWhere',
        'returning',
      ]) {
        qb[method] = jest.fn(() => qb);
      }
      qb.execute = jest.fn().mockResolvedValue({ raw, affected });
      return {
        qb,
        repository: {
          find,
          createQueryBuilder: jest.fn(() => qb),
        } as unknown as Repository<AccessAttempt>,
      };
    }

    it('con `background` (caminos de lectura) NO espera el aviso: la respuesta no se demora', async () => {
      find.mockResolvedValue([attempt('att-1', 'org-a')]);
      notify.mockImplementation(() => new Promise(() => undefined)); // nunca termina
      const { repository } = repoWithUpdate([{ id: 'att-1' }], 1);

      const expired = await expirePendingAttempts(repository, notifications, {
        now: new Date('2026-12-09T15:00:00Z'),
        reason: 'Tiempo de decisión expirado',
        background: true,
      });

      expect(expired).toBe(1);
    });

    it('sin `background` (el barrido de 5 minutos) sí espera los avisos', async () => {
      let notified = false;
      find.mockResolvedValue([attempt('att-1', 'org-a')]);
      notify.mockImplementation(async () => {
        await Promise.resolve();
        notified = true;
        return [];
      });
      const { repository } = repoWithUpdate([{ id: 'att-1' }], 1);

      await expirePendingAttempts(repository, notifications, {
        now: new Date('2026-12-09T15:00:00Z'),
        reason: 'x',
      });

      expect(notified).toBe(true);
    });

    it('vence los pendientes con UN UPDATE ... RETURNING id y avisa solo los que acaba de vencer', async () => {
      find.mockResolvedValue([attempt('att-1', 'org-a')]);
      const { qb, repository } = repoWithUpdate([{ id: 'att-1' }], 1);

      const expired = await expirePendingAttempts(repository, notifications, {
        now: new Date('2026-12-09T15:00:00Z'),
        reason: 'Tiempo de decisión expirado',
      });

      expect(expired).toBe(1);
      expect(qb.returning).toHaveBeenCalledWith(['id']);
      expect(qb.set).toHaveBeenCalledWith({
        decision: 'Expirado',
        reason: 'Tiempo de decisión expirado',
      });
      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({ relations: { detection: true } }),
      );
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('sin intentos vencidos no avisa nada', async () => {
      const { repository } = repoWithUpdate([], 0);

      const expired = await expirePendingAttempts(repository, notifications, {
        now: new Date(),
        reason: 'x',
      });

      expect(expired).toBe(0);
      expect(find).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });

    it('touchUpdatedAt marca la fecha de actualización (barrido de 5 minutos)', async () => {
      const now = new Date('2026-12-09T15:00:00Z');
      const { qb, repository } = repoWithUpdate([], 0);

      await expirePendingAttempts(repository, notifications, {
        now,
        reason: 'x',
        touchUpdatedAt: true,
      });

      expect(qb.set).toHaveBeenCalledWith({
        decision: 'Expirado',
        reason: 'x',
        updatedAt: now,
      });
    });
  });
});
