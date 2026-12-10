import {
  countHouseholdOccupancies,
  countHouseholdOccupancy,
  isLockNotAvailable,
  lockHouseholdFamily,
  occupiedSlots,
} from './household-capacity';

describe('household-capacity', () => {
  it('occupiedSlots suma miembros vigentes y solicitudes pendientes (el mismo cálculo en todo el backend)', () => {
    expect(occupiedSlots({ members: 8, pendingInvitations: 2 })).toBe(10);
    expect(occupiedSlots({ members: 0, pendingInvitations: 0 })).toBe(0);
  });

  it('countHouseholdOccupancy: miembros no deshabilitados ni anonimizados + solicitudes pending', async () => {
    const query = jest.fn().mockResolvedValue([{ members: 3, pending: '2' }]);

    const result = await countHouseholdOccupancy({ query }, 'fam-1');

    expect(result).toEqual({ members: 3, pendingInvitations: 2 });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params).toEqual(['fam-1']);
    // Los deshabilitados (soft delete) y los anonimizados NO cuentan.
    expect(sql).toContain('"deletedAt" IS NULL');
    expect(sql).toContain('"anonymizedAt" IS NULL');
    // Solo las pendientes ocupan cupo.
    expect(sql).toContain(`"status" = 'pending'`);
  });

  it('countHouseholdOccupancies: una consulta para varias familias, mismo criterio que la individual', async () => {
    const query = jest.fn().mockResolvedValue([
      { familyId: 'fam-1', members: 3, pending: '2' },
      { familyId: 'fam-2', members: 0, pending: 0 },
    ]);

    const result = await countHouseholdOccupancies({ query }, [
      'fam-1',
      'fam-2',
      'fam-1',
    ]);

    expect(query).toHaveBeenCalledTimes(1);
    expect(result.get('fam-1')).toEqual({ members: 3, pendingInvitations: 2 });
    expect(result.get('fam-2')).toEqual({ members: 0, pendingInvitations: 0 });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params).toEqual([['fam-1', 'fam-2']]);
    expect(sql).toContain('"deletedAt" IS NULL AND "anonymizedAt" IS NULL');
    expect(sql).toContain(`"status" = 'pending'`);
  });

  it('countHouseholdOccupancies: sin ids no consulta', async () => {
    const query = jest.fn();

    const result = await countHouseholdOccupancies({ query }, []);

    expect(result.size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('lockHouseholdFamily: FOR NO KEY UPDATE (no FOR UPDATE) acotado al condominio y a familias no eliminadas; devuelve titular y estado', async () => {
    const query = jest
      .fn()
      .mockResolvedValue([{ headUserId: 'head-1', active: true }]);

    await expect(
      lockHouseholdFamily({ query }, 'fam-1', 'org-1'),
    ).resolves.toEqual({ headUserId: 'head-1', active: true });

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    // FOR UPDATE chocaría con el FOR KEY SHARE de la FK de `user.familyId`
    // que toma otra conexión mientras dura el lock (deadlock invisible).
    expect(sql).toContain('FOR NO KEY UPDATE');
    expect(sql).not.toMatch(/FOR UPDATE/);
    expect(sql).not.toContain('NOWAIT');
    expect(sql).toContain('"deletedAt" IS NULL');
    expect(params).toEqual(['fam-1', 'org-1']);
  });

  it('lockHouseholdFamily: wait=false agrega NOWAIT', async () => {
    const query = jest
      .fn()
      .mockResolvedValue([{ headUserId: null, active: false }]);

    await expect(
      lockHouseholdFamily({ query }, 'fam-1', 'org-1', { wait: false }),
    ).resolves.toEqual({ headUserId: null, active: false });

    const [sql] = query.mock.calls[0] as [string];
    expect(sql).toContain('FOR NO KEY UPDATE NOWAIT');
  });

  it('lockHouseholdFamily: null si la familia no existe, es de otro condominio o está eliminada', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await expect(
      lockHouseholdFamily({ query }, 'fam-1', 'org-2'),
    ).resolves.toBeNull();
  });

  it('isLockNotAvailable reconoce 55P03 (NOWAIT o lock_timeout) también dentro de driverError', () => {
    expect(isLockNotAvailable({ code: '55P03' })).toBe(true);
    expect(isLockNotAvailable({ driverError: { code: '55P03' } })).toBe(true);
    expect(isLockNotAvailable({ code: '23505' })).toBe(false);
    expect(isLockNotAvailable(new Error('x'))).toBe(false);
    expect(isLockNotAvailable(null)).toBe(false);
  });
});
