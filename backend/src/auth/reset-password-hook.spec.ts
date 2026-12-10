import {
  runWithActivationEmail,
  runWithActivationInviter,
} from './activation-email-context';
import {
  createSendResetPassword,
  PASSWORD_RESET_LINK_TTL_HOURS,
  type ResetPasswordHookDeps,
} from './reset-password-hook';

const USER = { id: 'u1', name: 'Pedro', email: 'pedro@x.cl' };
const URL = 'https://api.test/reset-password/tok123?callbackURL=x';

describe('hook sendResetPassword (enlace de activación de una semana, solo para cuentas nuevas)', () => {
  let queries: Array<{ sql: string; params: readonly unknown[] }>;
  let hasCredential: boolean;
  let updateRowCount: number;
  let updateError: Error | null;
  let sent: Array<{ to: string; subject: string; html: string }>;
  let errors: string[];
  let deps: ResetPasswordHookDeps;

  beforeEach(() => {
    queries = [];
    hasCredential = false;
    updateRowCount = 1;
    updateError = null;
    sent = [];
    errors = [];
    deps = {
      query: (sql, params) => {
        queries.push({ sql, params });
        if (sql.includes('FROM account')) {
          return Promise.resolve({
            rows: [{ exists: hasCredential }],
            rowCount: 1,
          });
        }
        if (updateError) {
          return Promise.reject(updateError);
        }
        return Promise.resolve({ rows: [], rowCount: updateRowCount });
      },
      sendEmail: (to, subject, html) => {
        sent.push({ to, subject, html });
        return Promise.resolve();
      },
      activationTtlHours: 168,
      logError: (message) => errors.push(message),
    };
  });

  const updates = () =>
    queries.filter((query) => query.sql.includes('UPDATE "verification"'));

  it('cuenta NUEVA: extiende SOLO ese token a 168 h (identifier reset-password:<token>) y el correo dice 7 días', async () => {
    await createSendResetPassword(deps)({
      user: USER,
      url: URL,
      token: 'tok123',
    });

    expect(updates()).toHaveLength(1);
    expect(updates()[0].sql).toContain('make_interval(hours => $2)');
    expect(updates()[0].sql).toContain('WHERE "identifier" = $1');
    expect(updates()[0].params).toEqual(['reset-password:tok123', 168]);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe('🎉 Establece tu contraseña - Vigilia');
    expect(sent[0].html).toContain('vence en 7 días');
    expect(sent[0].html).not.toContain('vence en 1 hora');
    expect(sent[0].to).toBe(USER.email);
  });

  it('"olvidé mi contraseña" (cuenta con credencial): NO toca la vigencia (1 hora) y el correo dice 1 hora', async () => {
    hasCredential = true;

    await createSendResetPassword(deps)({
      user: USER,
      url: URL,
      token: 'tok123',
    });

    expect(updates()).toHaveLength(0);
    expect(sent[0].subject).toBe('🔐 Restablece tu contraseña - Vigilia');
    expect(sent[0].html).toContain('vence en 1 hora');
    expect(PASSWORD_RESET_LINK_TTL_HOURS).toBe(1);
  });

  it('la vigencia sale de ACTIVATION_LINK_TTL_HOURS (p. ej. 48 h = 2 días)', async () => {
    await createSendResetPassword({ ...deps, activationTtlHours: 48 })({
      user: USER,
      url: URL,
      token: 'tok123',
    });

    expect(updates()[0].params).toEqual(['reset-password:tok123', 48]);
    expect(sent[0].html).toContain('vence en 2 días');
  });

  const call = () =>
    createSendResetPassword(deps)({
      user: USER,
      url: URL,
      token: 'tok123',
    });

  it('si no se pudo extender (error de BD) el correo NO sale, queda en el log, LANZA y marca el envío como fallido', async () => {
    updateError = new Error('db down');

    const run = await runWithActivationEmail(null, () =>
      call().then(
        () => 'resolvió',
        (error: unknown) => (error as Error).message,
      ),
    );

    expect(sent).toHaveLength(0);
    expect(errors.join(' ')).toContain('no se envía el correo');
    expect(run.result).toContain('no se envía el correo');
    expect(run.delivered).toBe(false);
  });

  it('si la fila del token no existe (0 filas actualizadas) el correo NO sale, LANZA y marca el envío como fallido', async () => {
    updateRowCount = 0;

    const run = await runWithActivationEmail(null, () =>
      call().then(
        () => 'resolvió',
        () => 'lanzó',
      ),
    );

    expect(sent).toHaveLength(0);
    expect(run.result).toBe('lanzó');
    expect(run.delivered).toBe(false);
  });

  it('1 fila afectada y envío correcto: el envío cuenta como entregado', async () => {
    const run = await runWithActivationEmail(null, call);

    expect(sent).toHaveLength(1);
    expect(run.delivered).toBe(true);
  });

  it('si falla el envío SMTP, el hook lanza y el envío de activación queda marcado como fallido', async () => {
    deps.sendEmail = () => Promise.reject(new Error('smtp down'));

    const run = await runWithActivationEmail(null, () =>
      call().then(
        () => 'resolvió',
        (error: unknown) => (error as Error).message,
      ),
    );

    expect(run.result).toBe('smtp down');
    expect(run.delivered).toBe(false);
  });

  it('"olvidé mi contraseña" (fuera de un envío de activación): un fallo SMTP no tiene a quién marcar y no cambia nada más', async () => {
    hasCredential = true;
    deps.sendEmail = () => Promise.reject(new Error('smtp down'));

    // Sin contexto no hay nada que marcar; better-auth descarta el error y responde igual.
    await expect(call()).rejects.toThrow('smtp down');
    const run = await runWithActivationEmail(null, () =>
      Promise.resolve('otro envío'),
    );
    expect(run.delivered).toBe(true);
  });

  it('el correo de activación nombra al titular y neutraliza enlaces en su nombre', async () => {
    await runWithActivationInviter(
      { name: 'Rosa www.ganaste-premio.cl', condominiumName: 'San Lorenzo' },
      () =>
        createSendResetPassword(deps)({
          user: USER,
          url: URL,
          token: 'tok123',
        }),
    );

    expect(sent[0].html).toContain('te agregó a su hogar en San Lorenzo');
    expect(sent[0].html).not.toContain('www.ganaste-premio.cl');
    expect(sent[0].html).toContain('www[.]ganaste-premio[.]cl');
  });
});
