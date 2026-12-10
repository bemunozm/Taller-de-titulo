import { purgeInvitationPersonalData } from './household-invitation-privacy';

describe('purgeInvitationPersonalData (anonimización, Ley 21.719)', () => {
  it('cancela las pendientes (con su auditoría) y depura los datos del tercero en lo que la persona pidió y en lo que la creó, sin borrar la fila', async () => {
    const query = jest.fn().mockResolvedValue([{ cancelled: 0 }]);

    await purgeInvitationPersonalData({ query }, 'user-1');

    expect(query).toHaveBeenCalledTimes(2);
    // 1) Una pendiente se cancela (no se aprueba una invitación sin datos) y deja su rastro.
    const [cancelSql, cancelParams] = query.mock.calls[0] as [
      string,
      unknown[],
    ];
    expect(cancelSql).toContain(`SET "status" = 'cancelled'`);
    expect(cancelSql).toContain('INSERT INTO "audit_logs"');
    expect(cancelSql).toContain(
      `("requestedById" = $2 OR "createdUserId" = $2)`,
    );
    expect(cancelParams).toEqual([
      'privacy-purge',
      'user-1',
      expect.any(String),
    ]);
    // 2) Depura los datos personales; la fila queda.
    const [sql, params] = query.mock.calls[1] as [string, unknown[]];
    expect(params).toEqual(['user-1']);
    expect(sql).toContain('UPDATE "household_invitations"');
    expect(sql).not.toContain('DELETE');
    for (const column of [
      'rut',
      'name',
      'email',
      'phone',
      'age',
      'rejectionReason',
    ]) {
      expect(sql).toContain(`"${column}" = NULL`);
    }
    expect(sql).toContain('"requestedById" = $1 OR "createdUserId" = $1');
  });
});
