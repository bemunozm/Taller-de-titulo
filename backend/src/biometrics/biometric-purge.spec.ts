import {
  releasePurgedPhotos,
  releasePurgedShots,
  revokeAndPurgeBiometrics,
  type PhotoDeleter,
} from './biometric-purge';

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
    calls.filter(({ sql }) =>
      sql.includes('DELETE FROM "face_identifications"'),
    );
  const reviewerUpdates = (calls: Array<{ sql: string; params: unknown[] }>) =>
    calls.filter(({ sql }) => sql.includes('"reviewedById"'));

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

    const statements = reviewerUpdates(calls);
    expect(statements).toHaveLength(1);
    expect(statements[0].sql).toContain('"reviewedById" = NULL');
    expect(statements[0].params).toEqual([[USER]]);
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

    expect(reviewerUpdates(calls)).toHaveLength(0);
  });

  it('sin personas no escribe nada', async () => {
    const { execute, calls } = recorder();

    await revokeAndPurgeBiometrics(execute, [], 'erasure', null);

    expect(calls).toHaveLength(0);
  });
});

describe('revokeAndPurgeBiometrics: recortes de auditoría y puntajes por recorte', () => {
  it('MARCA con purgeAt los recortes de los pasos de la persona ANTES de borrar su identificación (después ya no se sabría de quién eran)', async () => {
    const { execute, calls } = recorder();

    await revokeAndPurgeBiometrics(execute, [USER], 'self', USER, 'org-1');

    const mark = calls.findIndex(({ sql }) =>
      sql.includes('UPDATE "pedestrian_passage_face_shots"'),
    );
    const del = calls.findIndex(({ sql }) =>
      sql.includes('DELETE FROM "face_identifications"'),
    );
    expect(mark).toBeGreaterThanOrEqual(0);
    expect(mark).toBeLessThan(del);
    expect(calls[mark].sql).toContain(
      'SET "purgeAt" = COALESCE(s."purgeAt", now())',
    );
    expect(calls[mark].sql).toContain('"matchedUserId" = ANY');
    expect(calls[mark].sql).toContain('"confirmedUserId" = ANY');
    expect(calls[mark].params).toEqual([[USER], 'org-1', [USER.toLowerCase()]]);
    // También marca los pasos cuyo `crops` cita a la persona como más parecida.
    expect(calls[mark].sql).toContain("ce->>'top1UserId'");
  });

  it('deja en null el top1UserId de los recortes que citan a la persona en identificaciones que SOBREVIVEN (ids en minúsculas, mismo alcance)', async () => {
    const { execute, calls } = recorder();

    await revokeAndPurgeBiometrics(
      execute,
      [USER.toUpperCase()],
      'account_disabled',
      'a-1',
      'org-1',
    );

    const crops = calls.find(({ sql }) =>
      sql.includes('UPDATE "face_identifications" f SET "crops"'),
    );
    expect(crops).toBeDefined();
    expect(crops?.sql).toContain(
      "jsonb_set(c.elem, '{top1UserId}', 'null'::jsonb)",
    );
    expect(crops?.sql).toContain(
      "lower(c.elem->>'top1UserId') = ANY($1::text[])",
    );
    expect(crops?.params).toEqual([[USER], 'org-1']);
    // Después del DELETE (solo queda lo que sobrevive).
    const del = calls.findIndex(({ sql }) =>
      sql.includes('DELETE FROM "face_identifications"'),
    );
    expect(
      calls.indexOf(crops as { sql: string; params: unknown[] }),
    ).toBeGreaterThan(del);
  });
});

describe('releasePurgedShots', () => {
  const deleterOf = (failed: string[] = []) => {
    const deleteImages = jest.fn().mockResolvedValue({ failed });
    return {
      deleter: { deleteImages } as unknown as PhotoDeleter,
      deleteImages,
    };
  };

  it('borra el objeto en R2 y SOLO entonces la fila (condicionada a la clave leída)', async () => {
    const execute = jest
      .fn()
      .mockResolvedValueOnce([
        { id: 's1', key: 'k/1.jpg' },
        { id: 's2', key: 'k/2.jpg' },
      ])
      .mockResolvedValue([]);
    const { deleter, deleteImages } = deleterOf();

    await releasePurgedShots(deleter, execute);

    expect(deleteImages).toHaveBeenCalledWith(['k/1.jpg', 'k/2.jpg']);
    const [sql, params] = execute.mock.calls[1] as [string, unknown[]];
    expect(sql).toContain('DELETE FROM "pedestrian_passage_face_shots" t');
    expect(sql).toContain('t."key" = k."rowKey"');
    expect(params).toEqual([
      ['s1', 's2'],
      ['k/1.jpg', 'k/2.jpg'],
    ]);
  });

  it('el que falla en R2 conserva fila y clave (el barrido técnico lo reintenta)', async () => {
    const execute = jest
      .fn()
      .mockResolvedValueOnce([
        { id: 's1', key: 'k/1.jpg' },
        { id: 's2', key: 'k/2.jpg' },
      ])
      .mockResolvedValue([]);
    const { deleter } = deleterOf(['k/2.jpg']);

    await releasePurgedShots(deleter, execute);

    expect((execute.mock.calls[1] as [string, unknown[]])[1]).toEqual([
      ['s1'],
      ['k/1.jpg'],
    ]);
  });

  it('sin marcados no llama a R2 ni borra filas', async () => {
    const execute = jest.fn().mockResolvedValue([]);
    const { deleter, deleteImages } = deleterOf();

    await releasePurgedShots(deleter, execute);

    expect(deleteImages).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('nunca lanza: un fallo de la base o de R2 se registra y sigue', async () => {
    const { deleter } = deleterOf();

    await expect(
      releasePurgedShots(deleter, jest.fn().mockRejectedValue(new Error('db'))),
    ).resolves.toBeUndefined();
    const deleteImages = jest.fn().mockRejectedValue(new Error('r2'));
    await expect(
      releasePurgedShots(
        { deleteImages },
        jest.fn().mockResolvedValue([{ id: 's1', key: 'k' }]),
      ),
    ).resolves.toBeUndefined();
  });

  it('releasePurgedPhotos también libera los recortes marcados (todos los llamadores quedan cubiertos)', async () => {
    const execute = jest.fn().mockResolvedValue([]);
    const { deleter } = deleterOf();

    await releasePurgedPhotos(deleter, execute, [], []);

    expect(
      (execute.mock.calls as Array<[string]>).some(([sql]) =>
        sql.includes('FROM "pedestrian_passage_face_shots"'),
      ),
    ).toBe(true);
  });
});
