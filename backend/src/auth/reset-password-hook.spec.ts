import { Logger } from '@nestjs/common';
import { runWithActivationEmail } from './activation-email-context';
import {
  createSendResetPassword,
  PASSWORD_RESET_LINK_TTL_HOURS,
  type ResetPasswordHookDeps,
} from './reset-password-hook';
import { MailSendError } from '../mail/mail-sender';
import type { MailKind } from '../mail/mail.types';

const USER = { id: 'u1', name: 'Pedro', email: 'pedro@x.cl' };
const URL = 'https://api.test/reset-password/tok123?callbackURL=x';

const flush = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

describe('hook sendResetPassword (enlace de activación de una semana, solo para cuentas nuevas)', () => {
  let queries: Array<{ sql: string; params: readonly unknown[] }>;
  let hasCredential: boolean;
  let updateRowCount: number;
  let updateError: Error | null;
  let sent: Array<{
    kind: MailKind;
    to: string;
    subject: string;
    html: string;
    text: string;
  }>;
  let errors: string[];
  let deps: ResetPasswordHookDeps;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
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
      sendEmail: (kind, to, email) => {
        sent.push({ kind, to, ...email });
        return Promise.resolve();
      },
      activationTtlHours: 168,
      mailContext: { frontendUrl: 'https://vigilia.example' },
      logError: (message) => errors.push(message),
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const updates = () =>
    queries.filter((query) => query.sql.includes('UPDATE "verification"'));

  const call = (hook = createSendResetPassword(deps)) =>
    hook({ user: USER, url: URL, token: 'tok123' });

  /** Envío de activación (Usuarios, Solicitudes): ESPERA el resultado del correo. */
  const activation = <T>(work: () => Promise<T>) =>
    runWithActivationEmail(null, work);

  it('cuenta NUEVA: extiende SOLO ese token a 168 h (identifier reset-password:<token>) y el correo dice 7 días', async () => {
    await activation(call);

    expect(updates()).toHaveLength(1);
    expect(updates()[0].sql).toContain('make_interval(hours => $2)');
    expect(updates()[0].sql).toContain('WHERE "identifier" = $1');
    expect(updates()[0].params).toEqual(['reset-password:tok123', 168]);
    expect(sent).toHaveLength(1);
    expect(sent[0].kind).toBe('account-activation');
    expect(sent[0].subject).toBe('Activa tu cuenta de Vigilia');
    expect(sent[0].html).toContain('válido por 7 días');
    expect(sent[0].text).toContain('válido por 7 días');
    expect(sent[0].html).not.toContain('válido por 1 hora');
    expect(sent[0].to).toBe(USER.email);
  });

  it('"olvidé mi contraseña" (cuenta con credencial): NO toca la vigencia (1 hora) y el correo dice 1 hora', async () => {
    hasCredential = true;

    await call();
    await flush();

    expect(updates()).toHaveLength(0);
    expect(sent[0].kind).toBe('password-reset');
    expect(sent[0].subject).toBe('Restablece tu contraseña');
    expect(sent[0].html).toContain('válido por 1 hora');
    expect(PASSWORD_RESET_LINK_TTL_HOURS).toBe(1);
  });

  it('la vigencia sale de ACTIVATION_LINK_TTL_HOURS (p. ej. 48 h = 2 días)', async () => {
    await activation(() =>
      call(createSendResetPassword({ ...deps, activationTtlHours: 48 })),
    );

    expect(updates()[0].params).toEqual(['reset-password:tok123', 48]);
    expect(sent[0].html).toContain('válido por 2 días');
  });

  it('si no se pudo extender (error de BD) el correo NO sale, queda en el log, LANZA y marca el envío como fallido', async () => {
    updateError = new Error('db down');

    const run = await activation(() =>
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

    const run = await activation(() =>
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
    const run = await activation(call);

    expect(sent).toHaveLength(1);
    expect(run.delivered).toBe(true);
  });

  it('si falla el envío SMTP, el hook lanza y el envío de activación queda marcado como fallido', async () => {
    deps.sendEmail = () =>
      Promise.reject(new MailSendError('account-activation', 'CONNECTION'));

    const run = await activation(() =>
      call().then(
        () => 'resolvió',
        (error: unknown) => (error as Error).message,
      ),
    );

    expect(run.result).toBe(
      'Correo "account-activation" no enviado (CONNECTION)',
    );
    expect(run.delivered).toBe(false);
  });

  it('un enlace de activación inválido es un fallo de envío: no sale, lanza un error genérico y marca el envío', async () => {
    const run = await activation(() =>
      createSendResetPassword(deps)({
        user: USER,
        url: 'javascript:alert(1)',
        token: 'tok123',
      }).then(
        () => 'resolvió',
        (error: unknown) => error,
      ),
    );

    expect(sent).toHaveLength(0);
    expect(run.result).toBeInstanceOf(MailSendError);
    expect((run.result as MailSendError).cause).toBeUndefined();
    expect(run.delivered).toBe(false);
  });

  describe('quién espera al SMTP', () => {
    let release: () => void;
    let smtpFinished: boolean;

    beforeEach(() => {
      smtpFinished = false;
      deps.sendEmail = async (kind, to, email) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        smtpFinished = true;
        sent.push({ kind, to, ...email });
      };
    });

    it('"olvidé mi contraseña" (camino público): el hook devuelve de inmediato, sin esperar al SMTP', async () => {
      hasCredential = true;

      await call();

      expect(smtpFinished).toBe(false);
      expect(sent).toHaveLength(0);
      await flush();
      release();
      await flush();
      expect(sent).toHaveLength(1);
    });

    it('tampoco espera cuando la cuenta pendiente pide "olvidé mi contraseña" (misma duración que una activada)', async () => {
      hasCredential = false;

      await call();

      expect(smtpFinished).toBe(false);
      await flush();
      release();
      await flush();
      expect(sent[0].kind).toBe('account-activation');
    });

    it('el envío de ACTIVACIÓN (Usuarios/Solicitudes) SÍ espera al SMTP: necesita saber si salió', async () => {
      let resolved = false;
      const pending = activation(call).then((run) => {
        resolved = true;
        return run;
      });
      await flush();
      await flush();

      expect(resolved).toBe(false);
      release();
      const run = await pending;

      expect(smtpFinished).toBe(true);
      expect(run.delivered).toBe(true);
    });
  });

  it('"olvidé mi contraseña" con SMTP caído: no hay error hacia better-auth ni hacia nadie; no marca otros envíos', async () => {
    hasCredential = true;
    deps.sendEmail = () =>
      Promise.reject(new MailSendError('password-reset', 'CONNECTION'));

    await expect(call()).resolves.toBeUndefined();
    await flush();
    const run = await activation(() => Promise.resolve('otro envío'));

    expect(run.delivered).toBe(true);
    // El fallo de envío ya lo registró `sendMailOrThrow`: no se duplica ni se
    // reimprime nada del error original.
    expect(errors).toEqual([]);
  });

  it('"olvidé mi contraseña" con la BD caída: registra el fallo sin el mensaje original', async () => {
    deps.query = () =>
      Promise.reject(new Error('connect ECONNREFUSED pedro@x.cl'));

    await expect(call()).resolves.toBeUndefined();
    await flush();

    expect(errors).toEqual([
      'Correo de restablecimiento no enviado (segundo plano)',
    ]);
    expect(errors.join(' ')).not.toContain('pedro@x.cl');
  });

  it('el correo de activación nombra al titular y neutraliza enlaces en su nombre', async () => {
    await runWithActivationEmail(
      { name: 'Rosa www.ganaste-premio.cl', condominiumName: 'San Lorenzo' },
      call,
    );

    expect(sent[0].html).toContain('te agregó a su hogar en San Lorenzo.');
    expect(sent[0].html).not.toContain('www.ganaste-premio.cl');
    expect(sent[0].html).toContain('www[.]ganaste-premio[.]cl');
  });

  it('el mensaje del error de extensión no lleva el id de la cuenta ni datos personales', async () => {
    updateRowCount = 0;

    const run = await activation(() =>
      call().catch((error: unknown) => (error as Error).message),
    );

    expect(run.result).toBe(
      'Enlace de activación no extendido: no se envía el correo',
    );
    expect(String(run.result)).not.toContain(USER.id);
  });
});
