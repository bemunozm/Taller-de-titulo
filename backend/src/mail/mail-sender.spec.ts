import { Logger } from '@nestjs/common';
import {
  createSmtpMailSender,
  MailNotConfiguredError,
  MailSendError,
  mailBuildFailure,
  requiresTls,
  sendMailOrThrow,
  sendMailQuietly,
} from './mail-sender';
import type { MailSender, OutgoingMail } from './mail.types';

const MAIL: OutgoingMail = {
  to: 'ana.rojas@example.com',
  subject: 'Asunto',
  html: '<p>Hola</p>',
  text: 'Hola',
};

describe('createSmtpMailSender (único lugar que arma el transporte)', () => {
  const sendMail = jest.fn().mockResolvedValue(undefined);
  const createTransport = jest.fn(() => ({ sendMail }));

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sin SMTP_HOST falla de inmediato (no intenta conectar a localhost)', async () => {
    const sender = createSmtpMailSender({}, createTransport);

    await expect(sender.send(MAIL)).rejects.toBeInstanceOf(
      MailNotConfiguredError,
    );
    expect(createTransport).not.toHaveBeenCalled();
  });

  it('un solo transporte para todos los envíos, con los SMTP_* y tiempos máximos', async () => {
    const sender = createSmtpMailSender(
      {
        SMTP_HOST: 'smtp.test',
        SMTP_PORT: '2525',
        SMTP_USER: 'u',
        SMTP_PASS: 'p',
      },
      createTransport,
    );

    await sender.send(MAIL);
    await sender.send(MAIL);

    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.test',
        port: 2525,
        secure: false,
        requireTLS: true,
        auth: { user: 'u', pass: 'p' },
        connectionTimeout: expect.any(Number) as number,
        socketTimeout: expect.any(Number) as number,
      }),
    );
  });

  describe('TLS obligatorio por defecto', () => {
    const optionsFor = async (
      env: Record<string, string>,
    ): Promise<Record<string, unknown>> => {
      createTransport.mockClear();
      await createSmtpMailSender(
        { SMTP_HOST: 'smtp.test', ...env },
        createTransport,
      ).send(MAIL);
      const [options] = createTransport.mock.calls[0] as unknown as [
        Record<string, unknown>,
      ];
      return options;
    };

    it('puerto 2587 (el del proveedor de producción) sin SMTP_REQUIRE_TLS: STARTTLS obligatorio', async () => {
      const options = await optionsFor({ SMTP_PORT: '2587' });

      expect(options.secure).toBe(false);
      expect(options.requireTLS).toBe(true);
    });

    it('puerto 587 o sin puerto: STARTTLS obligatorio', async () => {
      expect((await optionsFor({ SMTP_PORT: '587' })).requireTLS).toBe(true);
      expect((await optionsFor({})).requireTLS).toBe(true);
    });

    it('puerto 465: TLS implícito (secure) y sin requireTLS', async () => {
      const options = await optionsFor({ SMTP_PORT: '465' });

      expect(options.secure).toBe(true);
      expect(options).not.toHaveProperty('requireTLS');
    });

    it('puerto 2465: TLS implícito, igual que el 465', async () => {
      const options = await optionsFor({ SMTP_PORT: '2465' });

      expect(options.secure).toBe(true);
      expect(options).not.toHaveProperty('requireTLS');
    });

    it('puerto 2587: STARTTLS obligatorio, sin TLS implícito', async () => {
      const options = await optionsFor({ SMTP_PORT: '2587' });

      expect(options.secure).toBe(false);
      expect(options.requireTLS).toBe(true);
    });

    it('SMTP_REQUIRE_TLS=false es la única salida: sin STARTTLS obligatorio', async () => {
      const options = await optionsFor({
        SMTP_PORT: '2525',
        SMTP_REQUIRE_TLS: 'false',
      });

      expect(options.secure).toBe(false);
      expect(options.requireTLS).toBe(false);
    });

    it('cualquier otro valor de SMTP_REQUIRE_TLS (vacío, "0", "no", basura) sigue exigiendo TLS', async () => {
      for (const value of ['', 'true', '0', 'no', 'off', 'falso']) {
        expect((await optionsFor({ SMTP_REQUIRE_TLS: value })).requireTLS).toBe(
          true,
        );
      }
      expect(requiresTls({})).toBe(true);
      expect(requiresTls({ SMTP_REQUIRE_TLS: ' FALSE ' })).toBe(false);
    });
  });

  it('usa un pool de conexiones acotado: una ráfaga no abre una conexión por correo', async () => {
    await createSmtpMailSender(
      { SMTP_HOST: 'smtp.test' },
      createTransport,
    ).send(MAIL);

    const [options] = createTransport.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(options.pool).toBe(true);
    expect(options.maxConnections).toBeGreaterThanOrEqual(1);
    expect(options.maxConnections).toBeLessThanOrEqual(5);
    expect(options.maxMessages).toBeGreaterThanOrEqual(50);
  });

  it('sin SMTP_USER no manda credenciales vacías', async () => {
    await createSmtpMailSender(
      { SMTP_HOST: 'smtp.test' },
      createTransport,
    ).send(MAIL);

    const [options] = createTransport.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(options).not.toHaveProperty('auth');
    expect(options.port).toBeUndefined();
  });

  it('From = MAIL_FROM (o el de desarrollo), HTML + texto, destinatario y encabezados de correo automático', async () => {
    await createSmtpMailSender(
      { SMTP_HOST: 'smtp.test', MAIL_FROM: 'Vigilia <hola@vigilia.cl>' },
      createTransport,
    ).send(MAIL);
    await createSmtpMailSender(
      { SMTP_HOST: 'smtp.test' },
      createTransport,
    ).send(MAIL);

    expect(sendMail).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        from: 'Vigilia <hola@vigilia.cl>',
        to: 'ana.rojas@example.com',
        subject: 'Asunto',
        html: '<p>Hola</p>',
        text: 'Hola',
        headers: expect.objectContaining({
          'Auto-Submitted': 'auto-generated',
        }) as unknown,
      }),
    );
    expect(sendMail).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ from: 'Vigilia <no-reply@vigilia.local>' }),
    );
  });

  it('adjuntos en línea (cid) pasan tal cual', async () => {
    const attachment = {
      filename: 'qr.png',
      content: 'AAAA',
      encoding: 'base64' as const,
      cid: 'visit-qr',
    };

    await createSmtpMailSender(
      { SMTP_HOST: 'smtp.test' },
      createTransport,
    ).send({
      ...MAIL,
      attachments: [attachment],
    });

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ attachments: [attachment] }),
    );
  });
});

describe('sendMailOrThrow / sendMailQuietly', () => {
  let lines: string[];
  let stacks: string[];

  beforeEach(() => {
    lines = [];
    stacks = [];
    const capture = (message: unknown, stack?: unknown): void => {
      lines.push(String(message));
      if (typeof stack === 'string') {
        stacks.push(stack);
      }
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(capture);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('éxito: registra solo el TIPO de correo, sin destinatario ni contenido', async () => {
    const sender: MailSender = { send: jest.fn().mockResolvedValue(undefined) };

    await sendMailOrThrow(sender, 'password-changed', MAIL);

    expect(lines).toEqual(['Correo "password-changed" enviado']);
  });

  it('fallo: OrThrow relanza un error GENÉRICO (tipo + código, sin cause ni dirección) y el log no repite el destinatario', async () => {
    const error = Object.assign(
      new Error('Recipient rejected: ana.rojas@example.com (12.345.678-5)'),
      {
        code: 'EENVELOPE',
        response: '550 5.1.1 <ana.rojas@example.com> user unknown',
        rejected: ['ana.rojas@example.com'],
      },
    );
    const sender: MailSender = { send: jest.fn().mockRejectedValue(error) };

    const thrown: unknown = await sendMailOrThrow(
      sender,
      'account-activation',
      MAIL,
    ).catch((caught: unknown) => caught);

    expect(thrown).toBeInstanceOf(MailSendError);
    const failure = thrown as MailSendError;
    expect(failure.message).toBe(
      'Correo "account-activation" no enviado (REJECTED)',
    );
    expect(failure.failureCode).toBe('REJECTED');
    expect(failure.cause).toBeUndefined();
    expect(JSON.stringify(failure)).not.toContain('ana.rojas');
    expect(Object.keys(failure)).not.toContain('response');
    expect(Object.keys(failure)).not.toContain('rejected');

    const log = lines.join('\n');
    expect(log).toContain('Correo "account-activation" no enviado [REJECTED]');
    expect(log).not.toContain('ana.rojas');
    expect(log).not.toContain('12.345.678-5');
  });

  it('la pila que queda en el log propio pasa por el filtro de datos personales', async () => {
    const error = new Error('fallo con ana.rojas@example.com');
    error.stack =
      'Error: fallo con ana.rojas@example.com\n    at envío (x.ts:1:1)';
    const sender: MailSender = { send: jest.fn().mockRejectedValue(error) };

    await sendMailOrThrow(sender, 'password-reset', MAIL).catch(
      () => undefined,
    );

    expect(stacks.join('\n')).toContain('at envío');
    expect(stacks.join('\n')).not.toContain('ana.rojas');
  });

  it.each([
    ['ECONNECTION', 'CONNECTION'],
    ['ETIMEDOUT', 'TIMEOUT'],
    ['ETLS', 'TLS'],
    ['EAUTH', 'AUTH'],
    ['EPROTOCOL', 'PROTOCOL'],
    ['ALGO_RARO', 'UNKNOWN'],
  ])('código de nodemailer %s -> %s', async (code, expected) => {
    const sender: MailSender = {
      send: jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('x'), { code })),
    };

    await expect(
      sendMailOrThrow(sender, 'password-reset', MAIL),
    ).rejects.toMatchObject({ failureCode: expected });
  });

  it('SMTP sin configurar: código NOT_CONFIGURED', async () => {
    const sender: MailSender = {
      send: jest.fn().mockRejectedValue(new MailNotConfiguredError()),
    };

    await expect(
      sendMailOrThrow(sender, 'password-reset', MAIL),
    ).rejects.toMatchObject({ failureCode: 'NOT_CONFIGURED' });
  });

  it('mailBuildFailure registra el fallo previo al envío con el mismo formato y devuelve el error genérico', () => {
    const failure = mailBuildFailure(
      'password-reset',
      new Error(
        'El enlace de la acción del correo no es una URL http(s) válida',
      ),
    );

    expect(failure).toBeInstanceOf(MailSendError);
    expect(failure.cause).toBeUndefined();
    expect(lines.join('\n')).toContain(
      'Correo "password-reset" no enviado [UNKNOWN]',
    );
  });

  it('fallo: Quietly nunca lanza y devuelve false; éxito devuelve true', async () => {
    const failing: MailSender = {
      send: jest.fn().mockRejectedValue(new MailNotConfiguredError()),
    };
    const working: MailSender = {
      send: jest.fn().mockResolvedValue(undefined),
    };

    await expect(
      sendMailQuietly(failing, 'account-welcome', MAIL),
    ).resolves.toBe(false);
    await expect(
      sendMailQuietly(working, 'account-welcome', MAIL),
    ).resolves.toBe(true);
    expect(lines.join('\n')).toContain('SMTP no configurado');
    expect(lines.join('\n')).not.toContain('ana.rojas');
  });
});
