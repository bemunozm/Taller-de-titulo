import { applyVisitFamilyScope } from './visit-family-scope';

describe('applyVisitFamilyScope', () => {
  interface Call {
    sql: string;
    params: Record<string, unknown>;
  }

  function builder(): {
    qb: { andWhere: (sql: string, params: Record<string, unknown>) => unknown };
    calls: Call[];
  } {
    const calls: Call[] = [];
    const qb = {
      andWhere: (sql: string, params: Record<string, unknown>): unknown => {
        calls.push({ sql, params });
        return qb;
      },
    };
    return { qb, calls };
  }

  it('sin alcance (ve todo el condominio) no agrega condición', () => {
    const { qb, calls } = builder();

    applyVisitFamilyScope(qb as never, 'visit', null);

    expect(calls).toHaveLength(0);
  });

  it('con familia: la familia actual O anfitrión = el usuario (nunca "cualquier miembro")', () => {
    const { qb, calls } = builder();

    applyVisitFamilyScope(qb as never, 'v', {
      userId: 'u1',
      familyId: 'f1',
    });

    expect(calls).toEqual([
      {
        sql: '(v.familyId = :scopeFamilyId OR v.hostId = :scopeUserId)',
        params: { scopeFamilyId: 'f1', scopeUserId: 'u1' },
      },
    ]);
  });

  it('sin familia: solo las que él anfitrionó', () => {
    const { qb, calls } = builder();

    applyVisitFamilyScope(qb as never, 'visit', {
      userId: 'u1',
      familyId: null,
    });

    expect(calls).toEqual([
      {
        sql: 'visit.hostId = :scopeUserId',
        params: { scopeUserId: 'u1' },
      },
    ]);
  });
});
