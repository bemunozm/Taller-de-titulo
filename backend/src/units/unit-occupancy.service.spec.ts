import { ConflictException } from '@nestjs/common';
import { QueryFailedError, type EntityManager, type Repository } from 'typeorm';
import { UnitOccupancy } from './entities/unit-occupancy.entity';
import { UnitOccupancyService } from './unit-occupancy.service';

const FAMILY = 'fam-1';
const UNIT_A = 'unit-a';
const UNIT_B = 'unit-b';
const ORG = 'org-1';

function uniqueViolation(): QueryFailedError {
  return new QueryFailedError(
    'INSERT INTO "unit_occupancies"',
    [],
    Object.assign(new Error('duplicate key'), { code: '23505' }),
  );
}

/** Reconciliación de la ocupación vigente (única vía que escribe el historial). */
describe('UnitOccupancyService.sync', () => {
  let repo: { findOne: jest.Mock; update: jest.Mock; insert: jest.Mock };
  let manager: EntityManager;
  let service: UnitOccupancyService;

  const sync = (desiredUnitId: string | null) =>
    service.sync(manager, {
      familyId: FAMILY,
      organizationId: ORG,
      desiredUnitId,
      actorId: 'actor-1',
    });

  beforeEach(() => {
    repo = {
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue(undefined),
      insert: jest.fn().mockResolvedValue(undefined),
    };
    manager = {
      getRepository: (entity: unknown) =>
        entity === UnitOccupancy ? repo : undefined,
    } as unknown as EntityManager;
    service = new UnitOccupancyService({} as Repository<UnitOccupancy>);
  });

  it('sin ocupación vigente y sin unidad deseada: no hace nada', async () => {
    await sync(null);
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('abre una fila nueva si la familia no tenía ocupación vigente', async () => {
    await sync(UNIT_A);
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.insert).toHaveBeenCalledWith({
      organizationId: ORG,
      unitId: UNIT_A,
      familyId: FAMILY,
      startedAt: expect.any(Date) as Date,
      startedById: 'actor-1',
    });
  });

  it('ya coincide con la unidad deseada: sin cambios (idempotente)', async () => {
    repo.findOne.mockResolvedValue({ id: 'o-1', unitId: UNIT_A });
    await sync(UNIT_A);
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('cambio de unidad: cierra la vigente y abre la nueva con la misma marca de tiempo', async () => {
    repo.findOne.mockResolvedValue({ id: 'o-1', unitId: UNIT_A });
    await sync(UNIT_B);

    const [criteria, patch] = repo.update.mock.calls[0] as [
      { id: string },
      { endedAt: Date; endedById: string },
    ];
    expect(criteria).toEqual({ id: 'o-1' });
    expect(patch.endedById).toBe('actor-1');
    const [opened] = repo.insert.mock.calls[0] as [{ startedAt: Date }];
    expect(opened.startedAt).toBe(patch.endedAt);
    // Cierra ANTES de abrir (el índice único parcial lo exige).
    expect(repo.update.mock.invocationCallOrder[0]).toBeLessThan(
      repo.insert.mock.invocationCallOrder[0],
    );
  });

  it('sin unidad deseada: solo cierra la vigente', async () => {
    repo.findOne.mockResolvedValue({ id: 'o-1', unitId: UNIT_A });
    await sync(null);
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('la unidad ya la tiene otra familia (índice UNIQUE parcial) -> 409, no 500', async () => {
    repo.insert.mockRejectedValue(uniqueViolation());
    await expect(sync(UNIT_A)).rejects.toThrow(ConflictException);
  });

  it('otros errores de la BD se propagan', async () => {
    repo.insert.mockRejectedValue(new Error('db down'));
    await expect(sync(UNIT_A)).rejects.toThrow('db down');
  });
});

/** Historial de la unidad: lo que ve cada actor. */
describe('UnitOccupancyService.historyOfUnit', () => {
  const row = {
    id: 'o-1',
    familyId: 'fam-1',
    familyName: 'Familia Uno',
    familyDeleted: false,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    endedAt: null,
    startedById: 'staff-1',
    endedById: 'staff-2',
    startedByName: 'Conserje Uno',
    endedByName: 'Admin Dos',
  };
  let query: jest.Mock;
  let service: UnitOccupancyService;

  beforeEach(() => {
    query = jest.fn().mockResolvedValue([{ ...row }]);
    service = new UnitOccupancyService({
      query,
    } as unknown as Repository<UnitOccupancy>);
  });

  it('con includeActorNames (personal con alcance sobre todo el condominio): ids y nombres', async () => {
    const [record] = await service.historyOfUnit(UNIT_A, {
      includeActorNames: true,
    });
    expect(record).toMatchObject({
      startedById: 'staff-1',
      endedById: 'staff-2',
      startedByName: 'Conserje Uno',
      endedByName: 'Admin Dos',
    });
    const [, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params).toEqual([UNIT_A, null]);
  });

  it('sin includeActorNames (residente): ni ids ni nombres del personal', async () => {
    const [record] = await service.historyOfUnit(UNIT_A, {
      includeActorNames: false,
      onlyFamilyId: 'fam-1',
    });
    expect(record.startedById).toBeNull();
    expect(record.endedById).toBeNull();
    expect(record.startedByName).toBeNull();
    expect(record.endedByName).toBeNull();
    expect(JSON.stringify(record)).not.toMatch(/staff-|Conserje|Admin/);
  });

  it('onlyFamilyId filtra por la familia en el SQL (los tramos de otras familias no salen)', async () => {
    await service.historyOfUnit(UNIT_A, {
      includeActorNames: false,
      onlyFamilyId: 'fam-1',
    });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('o."familyId" = $2::uuid');
    expect(params).toEqual([UNIT_A, 'fam-1']);
  });
});
