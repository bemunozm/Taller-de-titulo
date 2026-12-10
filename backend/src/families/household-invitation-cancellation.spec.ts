import { cancelPendingInvitations } from './household-invitation-cancellation';

describe('cancelPendingInvitations (cancelación automática con auditoría de sistema)', () => {
  const executor = (cancelled = 2) =>
    jest.fn().mockResolvedValue([{ cancelled }]);

  it('cancela SOLO las pendientes y escribe el registro en la MISMA sentencia (no se separan)', async () => {
    const execute = executor(2);

    const count = await cancelPendingInvitations(
      execute,
      { kind: 'family', familyId: 'fam-1' },
      'head-changed',
    );

    expect(count).toBe(2);
    const [sql, params] = execute.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain(`SET "status" = 'cancelled'`);
    expect(sql).toContain(`WHERE "status" = 'pending' AND "familyId" = $2`);
    expect(sql).toContain('INSERT INTO "audit_logs"');
    expect(sql).toContain(`'FAMILIES'`);
    expect(sql).toContain(`'INVITATION_CANCEL'`);
    // Sin actor: lo hace el sistema (no se escribe "userId").
    expect(sql).not.toContain('"userId"');
    expect(params).toEqual(['head-changed', 'fam-1', expect.any(String)]);
  });

  it('el registro lleva el motivo interno y ningún dato personal del invitado', async () => {
    const execute = executor(1);

    await cancelPendingInvitations(
      execute,
      { kind: 'user', userId: 'u1' },
      'privacy-purge',
    );

    const [sql] = execute.mock.calls[0] as [string];
    const newValue = /jsonb_build_object\(([\s\S]*?)\)\s*,\s*\$/.exec(sql)?.[1];
    expect(newValue).toContain(`'reason', $1::text`);
    for (const personal of ['"rut"', '"name"', '"email"', '"phone"', '"age"']) {
      expect(newValue).not.toContain(personal);
    }
  });

  it('por RUT: acota al condominio y compara con la misma normalización que el índice', async () => {
    const execute = executor(1);

    await cancelPendingInvitations(
      execute,
      { kind: 'rut', organizationId: 'org-1', rutKey: '112223339' },
      'privacy-purge',
    );

    const [sql, params] = execute.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('"organizationId" = $2');
    expect(sql).toContain(`= $3`);
    expect(params).toEqual([
      'privacy-purge',
      'org-1',
      '112223339',
      expect.any(String),
    ]);
  });
});
