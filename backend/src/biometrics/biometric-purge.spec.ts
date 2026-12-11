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
