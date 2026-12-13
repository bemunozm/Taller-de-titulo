import { Client } from 'pg';
import { E2eHttpClient } from './support/http-client';
import { arrayAt, asObject, ensureStatus, stringAt } from './support/json';
import {
  emailChangeTokenIn,
  hasEmailChangeLink,
  mailsTo,
  waitForMails,
} from './support/mailbox';
import { eventually } from './support/eventually';
import {
  randomPassword,
  randomPhone,
  randomRut,
  uniqueEmail,
} from './support/test-data';
import {
  API,
  E2eScenario,
  signIn,
  SIGN_IN_PATH,
  type E2eActor,
  type E2eCondominium,
} from './support/scenario';

/**
 * Cambio del correo PROPIO con contraseña y confirmación (contrato:
 * contracts/account-email-change.json). Contra el backend real: router de
 * better-auth, base de datos y sumidero SMTP (los enlaces se leen del correo
 * que recibe la dirección nueva).
 *
 * Cada caso crea sus propios usuarios: el tope de 3 pedidos por hora y cuenta
 * y los límites por IP no se cruzan entre casos.
 */
describe('Cambio de correo propio (e2e)', () => {
  let scenario: E2eScenario;
  let condominium: E2eCondominium;
  let admin: E2eActor;

  beforeAll(async () => {
    scenario = await E2eScenario.start();
    condominium = await scenario.createCondominium('Cambio correo');
    admin = condominium.admin;
  });

  // ---- Utilidades -------------------------------------------------------

  async function newMember(label: string): Promise<E2eActor> {
    return scenario.createMember(admin, { label, roles: ['Residente'] });
  }

  async function sql<T extends Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<T[]> {
    const client = new Client({
      ...scenario.state.database,
      connectionTimeoutMillis: 10_000,
    });
    await client.connect();
    try {
      return (await client.query<T>(text, values)).rows;
    } finally {
      await client.end();
    }
  }

  const requestChange = (
    actor: E2eActor,
    newEmail: string,
    currentPassword: string = actor.password,
  ) =>
    actor.http.post(`${API}/auth/email-change`, { newEmail, currentPassword });

  const confirm = (http: E2eHttpClient, token: string) =>
    http.post(`${API}/auth/email-change/confirm`, { token });

  /** Pide el cambio y devuelve el token del correo que llega a la dirección nueva. */
  async function requestAndReadToken(
    actor: E2eActor,
    newEmail: string,
  ): Promise<string> {
    const sentBefore = mailsTo(newEmail, hasEmailChangeLink).length;
    ensureStatus(await requestChange(actor, newEmail), [200], 'pedir');
    const mails = await waitForMails(
      newEmail,
      hasEmailChangeLink,
      `enlace de confirmación para ${newEmail}`,
      sentBefore + 1,
    );
    const token = emailChangeTokenIn(mails[mails.length - 1]);
    if (!token) {
      throw new Error('El correo no trae el token');
    }
    return token;
  }

  async function loginStatus(email: string, password: string): Promise<number> {
    return (await scenario.newClient().post(SIGN_IN_PATH, { email, password }))
      .status;
  }

  async function sessionCount(userId: string): Promise<number> {
    const [row] = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM session WHERE "userId" = $1`,
      [userId],
    );
    return Number(row.n);
  }

  async function userEmail(userId: string): Promise<string> {
    const [row] = await sql<{ email: string }>(
      `SELECT email FROM "user" WHERE id = $1`,
      [userId],
    );
    return row.email;
  }

  async function pendingRows(userId: string): Promise<number> {
    const rows = await sql(
      `SELECT 1 FROM pending_email_changes WHERE "userId" = $1`,
      [userId],
    );
    return rows.length;
  }

  async function authUser(http: E2eHttpClient) {
    return http.get(`${API}/auth/user`);
  }

  // ---- Pedir ------------------------------------------------------------

  it('contraseña incorrecta: 400 y el correo no cambia ni se guarda nada', async () => {
    const member = await newMember('PassMala');
    const newEmail = uniqueEmail('nuevo.passmala');

    const response = await requestChange(member, newEmail, 'no-es-la-clave-1');

    expect(response.status).toBe(400);
    expect(await userEmail(member.id)).toBe(member.email.toLowerCase());
    expect(await pendingRows(member.id)).toBe(0);
    expect(mailsTo(newEmail)).toHaveLength(0);
  });

  it('contraseña correcta: avisos a ambas direcciones, pendiente enmascarado y login solo con la anterior', async () => {
    const member = await newMember('Pedir');
    const newEmail = uniqueEmail('nuevo.pedir');

    const response = ensureStatus(
      await requestChange(member, newEmail),
      [200],
      'pedir el cambio',
    );
    const maskedPending = stringAt(response.json, 'pendingEmail', 'respuesta');
    expect(maskedPending).not.toContain(newEmail);

    const [confirmation] = await waitForMails(
      newEmail,
      hasEmailChangeLink,
      'enlace en la dirección nueva',
    );
    expect(emailChangeTokenIn(confirmation)).toBeTruthy();
    // El enlace lleva a la ruta del frontend.
    expect(confirmation.text).toContain('/auth/confirm-email-change?token=');

    // Aviso a la dirección ACTUAL: sin enlace de confirmación y sin la dirección completa.
    const [notice] = await waitForMails(
      member.email,
      (mail) =>
        !hasEmailChangeLink(mail) &&
        /Se pidi/i.test(mail.text) &&
        /cambiar el correo/i.test(mail.text),
      'aviso a la dirección actual',
    );
    expect(notice.text).not.toContain(newEmail);

    const user = ensureStatus(await authUser(member.http), [200], 'GET user');
    expect(asObject(user.json, 'user').pendingEmail).toBe(maskedPending);
    expect(asObject(user.json, 'user').email).toBe(member.email.toLowerCase());
    expect(JSON.stringify(user.json)).not.toContain(newEmail);

    expect(await loginStatus(member.email, member.password)).toBe(200);
    expect(await loginStatus(newEmail, member.password)).not.toBe(200);
  });

  // ---- Confirmar --------------------------------------------------------

  it('confirmar: el correo cambia y queda confirmado, el login se mueve, aviso a la anterior y el token es de un solo uso', async () => {
    const member = await newMember('Confirmar');
    const newEmail = uniqueEmail('nuevo.confirmar');
    const token = await requestAndReadToken(member, newEmail);

    const response = ensureStatus(
      await confirm(scenario.newClient(), token),
      [200],
      'confirmar',
    );
    expect(JSON.stringify(response.json)).not.toContain(newEmail);

    const [row] = await sql<{ email: string; emailVerified: boolean }>(
      `SELECT email, "emailVerified" FROM "user" WHERE id = $1`,
      [member.id],
    );
    expect(row.email).toBe(newEmail.toLowerCase());
    expect(row.emailVerified).toBe(true);
    expect(await pendingRows(member.id)).toBe(0);

    expect(await loginStatus(newEmail, member.password)).toBe(200);
    expect(await loginStatus(member.email, member.password)).not.toBe(200);

    // Aviso a la dirección ANTERIOR (correo "El correo de tu cuenta cambió").
    await waitForMails(
      member.email,
      (mail) => /El correo de tu cuenta cambi/i.test(mail.text),
      'aviso a la dirección anterior',
    );

    const reuse = await confirm(scenario.newClient(), token);
    expect(reuse.status).toBe(400);
  });

  it('sesiones: confirmar SIN sesión cierra todas las de la cuenta', async () => {
    const member = await newMember('SesionesSin');
    const second = scenario.newClient();
    await signIn(second, member.email, member.password);
    expect(await sessionCount(member.id)).toBeGreaterThanOrEqual(2);
    const newEmail = uniqueEmail('nuevo.sesiones.sin');
    const token = await requestAndReadToken(member, newEmail);

    const response = ensureStatus(
      await confirm(scenario.newClient(), token),
      [200],
      'confirmar sin sesión',
    );
    const body = asObject(response.json, 'respuesta');
    expect(body.sessionKept).toBe(false);
    expect(body.otherSessionsRevoked).toBe(true);

    expect((await authUser(member.http)).status).toBe(401);
    expect((await authUser(second)).status).toBe(401);
    expect(await sessionCount(member.id)).toBe(0);
  });

  it('sesiones: confirmar CON una sesión de la cuenta la conserva y cierra la otra', async () => {
    const member = await newMember('SesionesCon');
    const second = scenario.newClient();
    await signIn(second, member.email, member.password);
    const newEmail = uniqueEmail('nuevo.sesiones.con');
    const token = await requestAndReadToken(member, newEmail);

    const response = ensureStatus(
      await confirm(member.http, token),
      [200],
      'confirmar con sesión',
    );
    expect(asObject(response.json, 'respuesta').sessionKept).toBe(true);

    const kept = ensureStatus(await authUser(member.http), [200], 'sesión');
    expect(asObject(kept.json, 'user').email).toBe(newEmail.toLowerCase());
    expect((await authUser(second)).status).toBe(401);
    expect(await sessionCount(member.id)).toBe(1);
  });

  it('un enlace de restablecimiento emitido antes de confirmar deja de servir', async () => {
    const member = await newMember('Reset');
    const forgot = ensureStatus(
      await scenario
        .newClient()
        .post(`${API}/auth/forgot-password`, { email: member.email }),
      [200, 201],
      'forgot-password',
    );
    expect(forgot.status).toBeLessThan(300);
    const [reset] = await sql<{ identifier: string }>(
      `SELECT identifier FROM verification
        WHERE value = $1 AND identifier LIKE 'reset-password:%'`,
      [member.id],
    );
    const resetToken = reset.identifier.slice('reset-password:'.length);

    const token = await requestAndReadToken(member, uniqueEmail('nuevo.reset'));
    ensureStatus(
      await confirm(scenario.newClient(), token),
      [200],
      'confirmar',
    );

    const used = await scenario.newClient().post(`${API}/auth/reset-password`, {
      token: resetToken,
      password: randomPassword(),
    });
    // Token inexistente: el 404 de siempre de /auth/reset-password.
    expect(used.status).toBe(404);
    expect(
      await sql(`SELECT 1 FROM verification WHERE value = $1`, [member.id]),
    ).toHaveLength(0);
  });

  // ---- Direcciones tomadas ---------------------------------------------

  it('pedir una dirección de otra cuenta: misma respuesta y ningún enlace para tomarla', async () => {
    const owner = await newMember('Duena');
    const requester = await newMember('Pide');
    const free = uniqueEmail('libre.compara');
    const freeRequester = await newMember('PideLibre');

    const taken = ensureStatus(
      await requestChange(requester, owner.email),
      [200],
      'pedir una dirección tomada',
    );
    const open = ensureStatus(
      await requestChange(freeRequester, free),
      [200],
      'pedir una libre',
    );
    const takenBody = asObject(taken.json, 'tomada');
    const openBody = asObject(open.json, 'libre');
    expect(Object.keys(takenBody).sort()).toEqual(Object.keys(openBody).sort());
    expect(takenBody.message).toBe(openBody.message);

    // Sincronía: cuando llegó el aviso a la dirección actual ya pasó el envío.
    await waitForMails(
      requester.email,
      (mail) => /cambiar el correo/i.test(mail.text),
      'aviso al solicitante',
    );
    await eventually(
      () => Promise.resolve(mailsTo(free, hasEmailChangeLink)),
      (mails) => mails.length === 1,
      'enlace de la dirección libre',
    );
    expect(mailsTo(owner.email, hasEmailChangeLink)).toHaveLength(0);
    expect(await userEmail(owner.id)).toBe(owner.email.toLowerCase());
    expect(await userEmail(requester.id)).toBe(requester.email.toLowerCase());
  });

  it('si otra cuenta toma la dirección antes de confirmar, el enlace no sirve y nunca hay dos cuentas con el mismo correo', async () => {
    const member = await newMember('Carrera');
    const contested = uniqueEmail('disputada');
    const token = await requestAndReadToken(member, contested);

    // Otra cuenta (creada por el admin) toma la dirección.
    ensureStatus(
      await admin.http.post(`${API}/users/create-by-admin`, {
        rut: randomRut(),
        name: 'Toma Direccion',
        email: contested,
        phone: randomPhone(),
        age: 30,
        roleIds: [await scenario.roleId('Residente')],
      }),
      [201],
      'otra cuenta toma la dirección',
    );

    const response = await confirm(scenario.newClient(), token);
    expect(response.status).toBe(400);
    expect(await userEmail(member.id)).toBe(member.email.toLowerCase());
    const duplicates = await sql(
      `SELECT 1 FROM "user" WHERE lower(email) = $1`,
      [contested.toLowerCase()],
    );
    expect(duplicates.length).toBeLessThanOrEqual(1);
    expect(await pendingRows(member.id)).toBe(0);
  });

  it('dos confirmaciones simultáneas del mismo token: gana exactamente una', async () => {
    const member = await newMember('Simultaneo');
    const token = await requestAndReadToken(
      member,
      uniqueEmail('nuevo.simultaneo'),
    );

    const [first, second] = await Promise.all([
      confirm(scenario.newClient(), token),
      confirm(scenario.newClient(), token),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 400]);
  });

  // ---- Cancelar y reemplazar -------------------------------------------

  it('pedir otro cambio reemplaza al anterior y cancelar deja el último token sin uso', async () => {
    const member = await newMember('Reemplazo');
    const first = await requestAndReadToken(member, uniqueEmail('primero'));
    const second = await requestAndReadToken(member, uniqueEmail('segundo'));
    expect(second).not.toBe(first);
    expect(await pendingRows(member.id)).toBe(1);

    expect((await confirm(scenario.newClient(), first)).status).toBe(400);

    const cancelled = ensureStatus(
      await member.http.delete(`${API}/auth/email-change`),
      [200],
      'cancelar',
    );
    expect(asObject(cancelled.json, 'cancelar').cancelled).toBe(true);
    expect(await pendingRows(member.id)).toBe(0);
    expect((await confirm(scenario.newClient(), second)).status).toBe(400);
    expect(await userEmail(member.id)).toBe(member.email.toLowerCase());

    // Idempotente.
    const again = ensureStatus(
      await member.http.delete(`${API}/auth/email-change`),
      [200],
      'cancelar otra vez',
    );
    expect(asObject(again.json, 'cancelar').cancelled).toBe(false);
    // El mensaje dice la verdad: no había nada que cancelar.
    expect(stringAt(again.json, 'message', 'cancelar otra vez')).toBe(
      'No había un cambio de correo pendiente.',
    );
    expect(stringAt(cancelled.json, 'message', 'cancelar')).toBe(
      'Cancelamos el cambio de correo pendiente.',
    );
  });

  it('cambiar la contraseña cancela el cambio pendiente', async () => {
    const member = await newMember('ClaveCancela');
    const token = await requestAndReadToken(
      member,
      uniqueEmail('nuevo.clavecancela'),
    );

    ensureStatus(
      await member.http.post(`${API}/auth/update-password`, {
        current_password: member.password,
        password: randomPassword(),
      }),
      [200, 201],
      'cambiar la contraseña',
    );

    expect(await pendingRows(member.id)).toBe(0);
    expect((await confirm(scenario.newClient(), token)).status).toBe(400);
  });

  // ---- Rutas que ya no cambian el correo propio -------------------------

  it('POST /auth/profile y PATCH /users/:id sobre la propia cuenta con otro correo: 400 sin cambios', async () => {
    const member = await newMember('Perfil');
    const other = uniqueEmail('otro.perfil');

    const profile = await member.http.post(`${API}/auth/profile`, {
      email: other,
      name: 'Nombre Nuevo Distinto',
    });
    expect(profile.status).toBe(400);
    expect(await userEmail(member.id)).toBe(member.email.toLowerCase());
    const [row] = await sql<{ name: string }>(
      `SELECT name FROM "user" WHERE id = $1`,
      [member.id],
    );
    expect(row.name).not.toBe('Nombre Nuevo Distinto');

    // El mismo correo (otra capitalización) es un no-op aceptado.
    const same = await member.http.post(`${API}/auth/profile`, {
      email: member.email.toUpperCase(),
    });
    expect(same.status).toBeLessThan(300);

    const patch = await admin.http.patch(`${API}/users/${admin.id}`, {
      email: other,
    });
    expect(patch.status).toBe(400);
    expect(await userEmail(admin.id)).toBe(admin.email.toLowerCase());
  });

  it('el PATCH /users/:id sobre la propia cuenta con el UUID en MAYÚSCULAS sigue siendo 400 (la guarda de identidad no se esquiva)', async () => {
    const other = uniqueEmail('otro.mayusculas');

    const patch = await admin.http.patch(
      `${API}/users/${admin.id.toUpperCase()}`,
      { email: other },
    );

    expect(admin.id).toMatch(/[a-f]/);
    expect(patch.status).toBe(400);
    expect(await userEmail(admin.id)).toBe(admin.email.toLowerCase());
  });

  it('un correo con caracteres no ASCII se rechaza con 400 de validación (la comparación JS y Postgres no puede divergir)', async () => {
    const member = await newMember('NoAscii');

    for (const bad of [
      'josé@example.com',
      'ñandu@example.cl',
      'a@exámple.com',
    ]) {
      const response = await requestChange(member, bad);
      expect(response.status).toBe(400);
    }
    expect(await pendingRows(member.id)).toBe(0);
  });

  // ---- Topes persistentes por cuenta ------------------------------------

  async function attemptRows(userId: string, kind: string): Promise<number> {
    const rows = await sql(
      `SELECT 1 FROM account_attempts WHERE "userId" = $1 AND kind = $2`,
      [userId, kind],
    );
    return rows.length;
  }

  it('contador de contraseñas incorrectas COMPARTIDO y en la base: 5 fallos repartidos en las tres rutas bloquean las tres con 429, un acierto no los borra', async () => {
    const member = await newMember('ContadorClave');
    const wrong = 'no-es-la-clave-1';
    const checkWrong = () =>
      member.http.post(`${API}/auth/check-password`, { password: wrong });
    const updateWrong = () =>
      member.http.post(`${API}/auth/update-password`, {
        current_password: wrong,
        password: randomPassword(),
      });

    expect((await checkWrong()).status).toBe(400);
    expect((await checkWrong()).status).toBe(400);
    expect((await updateWrong()).status).toBe(400);
    expect((await updateWrong()).status).toBe(400);
    // Un acierto en OTRA ruta ni borra los fallos ni gasta cupo.
    ensureStatus(
      await member.http.post(`${API}/auth/check-password`, {
        password: member.password,
      }),
      [200, 201],
      'acierto intercalado',
    );
    expect(await attemptRows(member.id, 'wrong-password')).toBe(4);
    expect(
      (await requestChange(member, uniqueEmail('x.contador'), wrong)).status,
    ).toBe(400);
    expect(await attemptRows(member.id, 'wrong-password')).toBe(5);

    // Agotado: las TRES rutas responden 429 con el mensaje del contador, incluso con la contraseña correcta.
    for (const blocked of [
      await member.http.post(`${API}/auth/check-password`, {
        password: member.password,
      }),
      await requestChange(member, uniqueEmail('x.bloqueado')),
      await member.http.post(`${API}/auth/update-password`, {
        current_password: member.password,
        password: randomPassword(),
      }),
    ]) {
      expect(blocked.status).toBe(429);
      const body = asObject(blocked.json, 'bloqueo');
      expect(body.message).toBe(
        'Ingresaste una contraseña incorrecta demasiadas veces. Por seguridad, espera unos minutos antes de volver a intentarlo.',
      );
      expect(typeof body.retryAfterSeconds).toBe('number');
    }
    // Los bloqueados no suman filas (no se alarga el bloqueo reintentando).
    expect(await attemptRows(member.id, 'wrong-password')).toBe(5);
    expect(await pendingRows(member.id)).toBe(0);

    // El contador vive en la base: al vencer la ventana (se envejecen las filas) la cuenta vuelve a servir.
    await sql(
      `UPDATE account_attempts SET "createdAt" = now() - interval '16 minutes' WHERE "userId" = $1`,
      [member.id],
    );
    ensureStatus(
      await requestChange(member, uniqueEmail('x.libre')),
      [200],
      'pedir tras la ventana',
    );
  });

  it('tope de 3 pedidos por hora guardado en la base: el 4.º responde 429; borrar o envejecer las filas lo libera', async () => {
    const member = await newMember('TopePedidos');
    for (let i = 0; i < 3; i += 1) {
      ensureStatus(
        await requestChange(member, uniqueEmail(`tope${i}`)),
        [200],
        `pedido ${i + 1}`,
      );
    }
    expect(await attemptRows(member.id, 'email-change-request')).toBe(3);

    const fourth = await requestChange(member, uniqueEmail('tope3'));
    expect(fourth.status).toBe(429);
    expect(asObject(fourth.json, 'cuarto').message).toBe(
      'Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.',
    );
    // La contraseña correcta devolvió su cupo: ningún fallo registrado.
    expect(await attemptRows(member.id, 'wrong-password')).toBe(0);

    await sql(
      `UPDATE account_attempts SET "createdAt" = now() - interval '61 minutes' WHERE "userId" = $1`,
      [member.id],
    );
    ensureStatus(
      await requestChange(member, uniqueEmail('tope4')),
      [200],
      'pedido tras la hora',
    );
  });

  // ---- Baja y supresión -------------------------------------------------

  it('deshabilitar y anonimizar una cuenta con cambio pendiente borra la fila', async () => {
    const toDisable = await newMember('Baja');
    const disableToken = await requestAndReadToken(
      toDisable,
      uniqueEmail('nuevo.baja'),
    );
    expect(await pendingRows(toDisable.id)).toBe(1);

    ensureStatus(
      await admin.http.delete(`${API}/users/${toDisable.id}`),
      [200],
      'deshabilitar',
    );
    expect(await pendingRows(toDisable.id)).toBe(0);
    expect((await confirm(scenario.newClient(), disableToken)).status).toBe(
      400,
    );

    const toErase = await newMember('Supresion');
    await requestAndReadToken(toErase, uniqueEmail('nuevo.supresion'));
    expect(await pendingRows(toErase.id)).toBe(1);
    ensureStatus(
      await admin.http.delete(`${API}/users/${toErase.id}`),
      [200],
      'baja previa a la supresión',
    );
    ensureStatus(
      await admin.http.post(`${API}/privacy/erasure`, { userId: toErase.id }),
      [200],
      'anonimizar',
    );
    expect(await pendingRows(toErase.id)).toBe(0);
  });

  // ---- Auditoría --------------------------------------------------------

  it('la auditoría de pedir, confirmar y cancelar no guarda la dirección completa ni el token', async () => {
    const confirmed = await newMember('AuditConfirma');
    const confirmedEmail = uniqueEmail('nuevo.audit.confirma');
    const confirmedToken = await requestAndReadToken(confirmed, confirmedEmail);
    ensureStatus(
      await confirm(scenario.newClient(), confirmedToken),
      [200],
      'confirmar',
    );

    const cancelled = await newMember('AuditCancela');
    const cancelledEmail = uniqueEmail('nuevo.audit.cancela');
    const cancelledToken = await requestAndReadToken(cancelled, cancelledEmail);
    ensureStatus(
      await cancelled.http.delete(`${API}/auth/email-change`),
      [200],
      'cancelar',
    );

    const fetchRows = (userId: string) =>
      sql<{ action: string; json: string }>(
        `SELECT a.action::text AS action, to_jsonb(a)::text AS json
           FROM audit_logs a
          WHERE a."entityId" = $1 AND a.action::text LIKE 'EMAIL_CHANGE_%'`,
        [userId],
      );

    const confirmedRows = await eventually(
      () => fetchRows(confirmed.id),
      (rows) =>
        ['EMAIL_CHANGE_REQUEST', 'EMAIL_CHANGE_CONFIRM'].every((action) =>
          rows.some((row) => row.action === action),
        ),
      'auditoría de pedir y confirmar',
    );
    const cancelledRows = await eventually(
      () => fetchRows(cancelled.id),
      (rows) =>
        ['EMAIL_CHANGE_REQUEST', 'EMAIL_CHANGE_CANCEL'].every((action) =>
          rows.some((row) => row.action === action),
        ),
      'auditoría de pedir y cancelar',
    );

    const forbidden = [
      confirmedEmail,
      confirmedToken,
      cancelledEmail,
      cancelledToken,
    ].map((value) => value.toLowerCase());
    for (const row of [...confirmedRows, ...cancelledRows]) {
      const text = row.json.toLowerCase();
      for (const value of forbidden) {
        expect(text).not.toContain(value);
      }
      // Tampoco la contraseña enviada.
      expect(text).not.toContain(confirmed.password.toLowerCase());
      expect(text).not.toContain(cancelled.password.toLowerCase());
    }

    // El listado HTTP tampoco la expone en lo que se guardó (el `user` del listado
    // es un join con el correo VIGENTE de la cuenta, que tras confirmar ya es el nuevo).
    const listing = ensureStatus(
      await admin.http.get(
        `${API}/audit?entityType=User&entityId=${confirmed.id}`,
      ),
      [200],
      'bitácora',
    );
    const stored = arrayAt(listing.json, 'data', 'bitácora').map((row) => {
      const fila = { ...asObject(row, 'fila') };
      delete fila.user;
      return JSON.stringify(fila).toLowerCase();
    });
    expect(stored.length).toBeGreaterThan(0);
    for (const text of stored) {
      expect(text).not.toContain(confirmedEmail.toLowerCase());
      expect(text).not.toContain(confirmedToken.toLowerCase());
    }
  });
});
