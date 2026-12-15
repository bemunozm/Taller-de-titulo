import type { DataSource } from 'typeorm';
import {
  NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
  NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
} from '../../common/constants/default-permissions.constant';
import { RecipientResolver } from './recipient-resolver.service';

const ORG = '11111111-1111-4111-8111-111111111111';

describe('RecipientResolver (destinatarios por permiso, dentro de un condominio)', () => {
  let query: jest.Mock<
    Promise<Array<{ id?: string; organizationId?: string }>>,
    [string, unknown[]]
  >;
  let resolver: RecipientResolver;

  beforeEach(() => {
    query = jest
      .fn<
        Promise<Array<{ id?: string; organizationId?: string }>>,
        [string, unknown[]]
      >()
      .mockResolvedValue([]);
    resolver = new RecipientResolver({ query } as unknown as DataSource);
  });

  const sqlOf = (index = 0): string => query.mock.calls[index][0];
  const paramsOf = (index = 0): unknown[] => query.mock.calls[index][1];

  describe('personal de portería y administración', () => {
    it('portería: usuarios ACTIVOS del condominio con notifications.receive-gate (por permiso, no por rol)', async () => {
      query.mockResolvedValueOnce([{ id: 'c1' }, { id: 'c2' }]);

      const result = await resolver.resolve(['gate-staff'], {
        organizationId: ORG,
      });

      expect(result).toEqual({ organizationId: ORG, userIds: ['c1', 'c2'] });
      expect(paramsOf()).toEqual([ORG, NOTIFICATIONS_RECEIVE_GATE_PERMISSION]);
      const sql = sqlOf();
      expect(sql).toContain(`u."deletedAt" IS NULL`); // cuenta activa
      expect(sql).toContain(
        'INNER JOIN member m ON m."userId" = u.id AND m."organizationId" = $1',
      );
      expect(sql).toContain(`r."deletedAt" IS NULL`); // rol vigente
      expect(sql).toContain('p.name = $2');
      // Nunca por nombre de rol.
      expect(sql).not.toMatch(/r\.name|role\.name|Conserje/);
    });

    it('administración usa su propio permiso', async () => {
      await resolver.resolve(['administration'], { organizationId: ORG });
      expect(paramsOf()).toEqual([ORG, NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION]);
    });

    it('quienes pueden aprobar cuentas: el permiso users.create, no el de recibir avisos de administración', async () => {
      await resolver.resolve(['user-managers'], { organizationId: ORG });
      expect(paramsOf()).toEqual([ORG, 'users.create']);
      expect(sqlOf()).toContain(`u."deletedAt" IS NULL`);
    });

    it('sin condominio no se avisa a nadie y ni siquiera se consulta (fail-closed)', async () => {
      const result = await resolver.resolve(
        ['gate-staff', 'administration'],
        {},
      );

      expect(result).toEqual({ organizationId: null, userIds: [] });
      expect(query).not.toHaveBeenCalled();
    });

    it('con condominio nulo explícito tampoco', async () => {
      const result = await resolver.resolve(['gate-staff'], {
        organizationId: null,
      });
      expect(result.userIds).toEqual([]);
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe('super administrador (único caso sin condominio)', () => {
    it('busca por el permiso exclusivo de plataforma, sin filtrar por condominio', async () => {
      query.mockResolvedValueOnce([{ id: 'sa1' }]);

      const result = await resolver.resolve(['super-admin'], {});

      expect(result.userIds).toEqual(['sa1']);
      expect(paramsOf()).toEqual(['platform.manage-organizations']);
      expect(sqlOf()).not.toContain('member');
      expect(sqlOf()).toContain(`u."deletedAt" IS NULL`);
    });
  });

  describe('anfitrión y familia', () => {
    it('host: solo el anfitrión, si es activo y miembro del condominio', async () => {
      query.mockResolvedValueOnce([{ id: 'host' }]);

      const result = await resolver.resolve(['host'], {
        organizationId: ORG,
        hostId: 'host',
      });

      expect(result.userIds).toEqual(['host']);
      expect(paramsOf()).toEqual([ORG, ['host']]);
      expect(sqlOf()).toContain('m."organizationId" = $1');
    });

    it('host-family: el anfitrión y los de su familia, dentro del condominio', async () => {
      query.mockResolvedValueOnce([{ id: 'host' }, { id: 'hijo' }]);

      const result = await resolver.resolve(['host-family'], {
        organizationId: ORG,
        hostId: 'host',
      });

      expect(result.userIds).toEqual(['host', 'hijo']);
      expect(paramsOf()).toEqual([ORG, 'host']);
      expect(sqlOf()).toContain(
        'u."familyId" = (SELECT "familyId" FROM "user" WHERE id = $2)',
      );
      expect(sqlOf()).toContain(`u."deletedAt" IS NULL`);
    });

    it('sin anfitrión (deshabilitado) esas reglas no resuelven a nadie', async () => {
      const result = await resolver.resolve(['host', 'host-family'], {
        organizationId: ORG,
        hostId: null,
      });
      expect(result.userIds).toEqual([]);
      expect(query).not.toHaveBeenCalled();
    });

    it('family: los miembros de la familia indicada', async () => {
      query.mockResolvedValueOnce([{ id: 'm1' }]);
      const result = await resolver.resolve(['family'], {
        organizationId: ORG,
        familyId: 'fam-1',
      });
      expect(result.userIds).toEqual(['m1']);
      expect(paramsOf()).toEqual([ORG, 'fam-1']);
    });

    it('explicit: solo los indicados que sigan activos y en el condominio (los de otro condominio quedan fuera)', async () => {
      // Aunque el emisor pase un id ajeno, la consulta lo filtra por membresía.
      query.mockResolvedValueOnce([{ id: 'propio' }]);

      const result = await resolver.resolve(['explicit'], {
        organizationId: ORG,
        userIds: ['propio', 'de-otro-condominio', 'propio'],
      });

      expect(result.userIds).toEqual(['propio']);
      expect(paramsOf()).toEqual([ORG, ['propio', 'de-otro-condominio']]);
      expect(sqlOf()).toContain('m."organizationId" = $1');
    });
  });

  describe('condominio derivado del anclaje', () => {
    it('sin organizationId toma el del anfitrión (membresía más antigua)', async () => {
      query
        .mockResolvedValueOnce([{ organizationId: ORG }]) // resolveOrganizationIdForUser
        .mockResolvedValueOnce([{ id: 'host' }]);

      const result = await resolver.resolve(['host'], { hostId: 'host' });

      expect(result.organizationId).toBe(ORG);
      expect(sqlOf(0)).toContain('FROM member WHERE "userId" = $1');
      expect(paramsOf(1)).toEqual([ORG, ['host']]);
    });

    it('un anclaje sin membresía no resuelve a nadie', async () => {
      query.mockResolvedValueOnce([]);
      const result = await resolver.resolve(['host'], {
        hostId: 'sin-condominio',
      });
      expect(result).toEqual({ organizationId: null, userIds: [] });
    });
  });

  describe('combinación de reglas', () => {
    it('une los resultados sin repetir y respeta la lista de excluidos', async () => {
      query
        .mockResolvedValueOnce([{ id: 'host' }]) // host
        .mockResolvedValueOnce([{ id: 'host' }, { id: 'hijo' }]) // host-family
        .mockResolvedValueOnce([{ id: 'conserje' }, { id: 'hijo' }]); // gate-staff

      const result = await resolver.resolve(
        ['host', 'host-family', 'gate-staff'],
        {
          organizationId: ORG,
          hostId: 'host',
          excludeUserIds: ['conserje'],
        },
      );

      expect(result.userIds.sort()).toEqual(['hijo', 'host']);
    });

    it('un error de BD se propaga (la tubería lo registra y no avisa a nadie)', async () => {
      query.mockRejectedValueOnce(new Error('db down'));
      await expect(
        resolver.resolve(['gate-staff'], { organizationId: ORG }),
      ).rejects.toThrow('db down');
    });
  });
});
