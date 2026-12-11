import { revokeAndPurgeBiometrics } from './biometric-purge';

const USER = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const CONSENT = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';

/** Ejecutor que registra el SQL y responde la revocación de un consentimiento. */
function recorder(revokedIds: string[] = [CONSENT]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const execute = (sql: string, params: unknown[]): Promise<unknown> => {
    calls.push({ sql, params });
    if (sql.includes('WITH revoked AS')) {
      return Promise.resolve(revokedIds.map((id) => ({ id })));
    }
    return Promise.resolve([]);
  };
  const evidenceUpdates = () =>
    calls.filter(
      ({ sql }) =>
        sql.includes('"ip" = NULL') && !sql.includes('WITH revoked AS'),
    );
  return { execute, calls, evidenceUpdates };
}

describe('revokeAndPurgeBiometrics: evidencia del consentimiento (ip y userAgent)', () => {
  const original = process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS;
    } else {
      process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS = original;
    }
  });

  it('con el plazo por defecto (365) una revocación NO anula la evidencia: la conserva el barrido de retención', async () => {
    delete process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS;
    const { execute, evidenceUpdates } = recorder();

    const outcome = await revokeAndPurgeBiometrics(
      execute,
      [USER],
      'self',
      USER,
      null,
    );

    expect(outcome.consentIds).toEqual([CONSENT]);
    expect(evidenceUpdates()).toHaveLength(0);
  });

  it('con plazo 0 anula la evidencia de LO REVOCADO en el acto (por id de consentimiento)', async () => {
    process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS = '0';
    const { execute, evidenceUpdates } = recorder();

    await revokeAndPurgeBiometrics(execute, [USER], 'admin_on_request', 'a-1');

    const [update] = evidenceUpdates();
    expect(update.sql).toContain('WHERE "id" = ANY($1::uuid[])');
    expect(update.params).toEqual([[CONSENT]]);
  });

  it('con plazo 0 pero sin nada que revocar (idempotente) no escribe', async () => {
    process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS = '0';
    const { execute, evidenceUpdates } = recorder([]);

    await revokeAndPurgeBiometrics(execute, [USER], 'self', USER);

    expect(evidenceUpdates()).toHaveLength(0);
  });

  it('erasure anula la evidencia de TODOS los consentimientos de la persona, con cualquier plazo', async () => {
    process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS = '365';
    const { execute, evidenceUpdates } = recorder();

    await revokeAndPurgeBiometrics(execute, [USER], 'erasure', null);

    const [update] = evidenceUpdates();
    expect(update.sql).toContain('WHERE "userId" = ANY($1::uuid[])');
    expect(update.params).toEqual([[USER]]);
  });

  it('un plazo inválido en el entorno falla cerrado (no revoca con un plazo inventado)', async () => {
    process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS = '-3';
    const { execute } = recorder();

    await expect(
      revokeAndPurgeBiometrics(execute, [USER], 'self', USER),
    ).rejects.toThrow(/RETENTION_BIOMETRIC_EVIDENCE_DAYS/);
  });
});

describe('revokeAndPurgeBiometrics: identificación en sombra (face_identifications)', () => {
  const links = (calls: Array<{ sql: string; params: unknown[] }>) =>
    calls.filter(({ sql }) => sql.includes('"face_identifications"'));

  it('BORRA las filas donde la persona es matchedUserId o confirmedUserId, en la MISMA ejecución (transacción) que la revocación', async () => {
    const { execute, calls } = recorder();

    await revokeAndPurgeBiometrics(execute, [USER], 'self', USER, 'org-1');

    const [update] = links(calls);
    expect(update.sql).toContain('DELETE FROM "face_identifications"');
    expect(update.sql).not.toContain('UPDATE');
    expect(update.sql).toContain('"matchedUserId" = ANY');
    expect(update.sql).toContain('"confirmedUserId" = ANY');
    expect(update.sql).not.toContain('candidateUserId');
    expect(update.params).toEqual([[USER], 'org-1']);
    // Va después de revocar y antes de cualquier otra cosa fuera de la transacción.
    const revokedAt = calls.findIndex(({ sql }) =>
      sql.includes('WITH revoked AS'),
    );
    expect(calls.indexOf(update)).toBeGreaterThan(revokedAt);
  });

  it('sin condominio (deshabilitar, anonimizar...) alcanza todos', async () => {
    const { execute, calls } = recorder();

    await revokeAndPurgeBiometrics(execute, [USER], 'account_disabled', 'a-1');

    expect(links(calls)[0].params).toEqual([[USER], null]);
  });

  it('con erasure también deja reviewedById en NULL (revisor anonimizado)', async () => {
    const { execute, calls } = recorder();

    await revokeAndPurgeBiometrics(execute, [USER], 'erasure', null);

    const statements = links(calls);
    expect(statements).toHaveLength(2);
    expect(statements[1].sql).toContain('"reviewedById" = NULL');
    expect(statements[1].params).toEqual([[USER]]);
  });

  it.each([
    'self',
    'admin_on_request',
    'account_disabled',
    'underage',
    'inactive',
  ] as const)('%s no toca a quien revisó', async (reason) => {
    const { execute, calls } = recorder();

    await revokeAndPurgeBiometrics(execute, [USER], reason, null);

    expect(links(calls).some(({ sql }) => sql.includes('"reviewedById"'))).toBe(
      false,
    );
  });

  it('sin personas no escribe nada', async () => {
    const { execute, calls } = recorder();

    await revokeAndPurgeBiometrics(execute, [], 'erasure', null);

    expect(calls).toHaveLength(0);
  });
});
