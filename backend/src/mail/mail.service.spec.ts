import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { MailService } from './mail.service';
import type { OutgoingMail } from './mail.types';

const ANA = { email: 'ana.rojas@example.com', name: 'Ana Rojas' };

describe('MailService', () => {
  let send: jest.Mock<Promise<void>, [OutgoingMail]>;
  let query: jest.Mock;
  let logs: string[];
  let service: MailService;

  const sent = (): OutgoingMail[] => send.mock.calls.map(([mail]) => mail);

  beforeEach(() => {
    logs = [];
    const capture = (message: unknown): void => {
      logs.push(String(message));
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(capture);
    send = jest
      .fn<Promise<void>, [OutgoingMail]>()
      .mockResolvedValue(undefined);
    query = jest.fn().mockResolvedValue([ANA]);
    service = new MailService(
      { send },
      {
        get: (key: string): string | undefined =>
          key === 'FRONTEND_URL' ? 'https://vigilia.example/' : undefined,
      } as unknown as ConfigService,
      { query } as unknown as DataSource,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('avisos por id de usuario (rostro, contraseña, datos, habilitada)', () => {
    it('faceConsentGranted resuelve el destinatario por userId (cuenta vigente) y envía', async () => {
      await service.faceConsentGranted('u-1');

      const [sql, params] = query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('"deletedAt" IS NULL');
      expect(sql).toContain('"anonymizedAt" IS NULL');
      expect(params).toEqual(['u-1']);
      expect(sent()).toHaveLength(1);
      expect(sent()[0].to).toBe(ANA.email);
      expect(sent()[0].subject).toBe('Autorizaste el registro de tu rostro');
      expect(sent()[0].text).toContain('Reconocimiento en el acceso');
      // El enlace usa la URL pública sin "/" final.
      expect(sent()[0].html).toContain(
        'href="https://vigilia.example/my-profile"',
      );
    });

    it.each([
      ['self', 'Eliminaste tu registro de rostro de Vigilia.'],
      [
        'administration',
        'La administración de tu condominio eliminó tu registro de rostro.',
      ],
      ['expired', 'pasó el plazo máximo sin actividad registrada'],
    ] as const)('faceConsentRevoked(%s)', async (by, reason) => {
      await service.faceConsentRevoked('u-1', by);

      expect(sent()[0].subject).toBe('Tu registro de rostro fue eliminado');
      expect(sent()[0].text).toContain(reason);
      expect(sent()[0].text).toContain(
        'Puedes volver a registrarte cuando quieras',
      );
    });

    it('passwordChanged y dataExported por userId', async () => {
      await service.passwordChanged({ userId: 'u-1' });
      await service.dataExported({ userId: 'u-1' });

      expect(sent().map((mail) => mail.subject)).toEqual([
        'Tu contraseña cambió',
        'Descargaste una copia de tus datos',
      ]);
    });

    it('accountEnabled usa el destinatario que se le pasa (quien llama decide si la cuenta se activó)', async () => {
      await service.accountEnabled(ANA);

      expect(sent()[0].to).toBe(ANA.email);
      expect(sent()[0].subject).toBe('Tu cuenta fue habilitada de nuevo');
      expect(query).not.toHaveBeenCalled();
    });

    it('usuario no encontrado (deshabilitado, anonimizado o inexistente): no envía y no lanza', async () => {
      query.mockResolvedValue([]);

      await expect(service.faceConsentGranted('u-1')).resolves.toBeUndefined();

      expect(send).not.toHaveBeenCalled();
      expect(logs.join('\n')).toContain(
        'Correo "face-consent-granted" no enviado: sin destinatario',
      );
    });
  });

  describe('avisos con destinatario explícito', () => {
    it('accountDisabled: neutro, sin motivo', async () => {
      await service.accountDisabled(ANA);

      expect(sent()[0].to).toBe(ANA.email);
      expect(sent()[0].subject).toBe('Tu cuenta fue deshabilitada');
      expect(sent()[0].text).toContain(
        'contacta a la administración de tu condominio',
      );
      expect(query).not.toHaveBeenCalled();
    });

    it('accountDataErased: a la dirección que se le pasa (la de ANTES de borrar)', async () => {
      await service.accountDataErased(ANA);

      expect(sent()[0].to).toBe(ANA.email);
      expect(sent()[0].text).toContain('último correo');
    });

    it('accountDataErased: con la foto pendiente NO afirma que se eliminó; sin pendientes sí', async () => {
      await service.accountDataErased(ANA, { photosPending: true });
      await service.accountDataErased(ANA, { photosPending: false });

      expect(sent()[0].text).toContain(
        'Tu foto de perfil se elimina en las próximas horas.',
      );
      expect(sent()[0].text).not.toContain('también se eliminó');
      expect(sent()[1].text).toContain('Tu foto de perfil también se eliminó.');
      // Nunca "se eliminó todo": la auditoría conserva datos ocultos en parte.
      for (const mail of sent()) {
        expect(mail.text).not.toMatch(/eliminamos todo|sin identificarte/i);
        expect(mail.text).toContain('ocultos o parcialmente ocultos');
      }
    });

    it('accountDataErased: "Si crees que es un error" va en el cuerpo, antes del pie', async () => {
      await service.accountDataErased(ANA);

      const text = sent()[0].text;
      expect(text.indexOf('Si crees que esto es un error')).toBeLessThan(
        text.indexOf('--'),
      );
    });

    it('householdRequestNotApproved: texto fijo, sin ningún nombre ni dato del hogar', async () => {
      await service.householdRequestNotApproved({ email: 'pedro@example.com' });

      expect(sent()[0].to).toBe('pedro@example.com');
      expect(sent()[0].text).toContain(
        'Una solicitud para sumarte a un hogar en Vigilia con esta dirección no fue aprobada por la administración del condominio. No necesitas hacer nada.',
      );
      expect(sent()[0].text).toContain(
        'Si crees que es un error, habla con quien te invitó.',
      );
    });
  });

  describe('cambio de correo: aviso al anterior', () => {
    const change = {
      userId: 'u-1',
      previousEmail: 'viejo@example.com',
      newEmail: 'nuevo@gmail.com',
      name: 'Ana Rojas',
    };

    it('se envía al correo anterior con la dirección nueva enmascarada (usuario Y dominio)', async () => {
      await service.emailChangedPrevious({
        ...change,
        previousWasConfirmed: true,
      });

      expect(sent()).toHaveLength(1);
      expect(sent()[0].to).toBe('viejo@example.com');
      expect(sent()[0].html).toContain('n•••@g•••.com');
      expect(sent()[0].html).not.toContain('nuevo');
      expect(sent()[0].html).not.toContain('gmail');
      expect(sent()[0].text).toContain('n•••@g•••.com');
    });

    it('no se envía si esa dirección nunca estuvo confirmada ni la cuenta activada', async () => {
      await service.emailChangedPrevious({
        ...change,
        previousWasConfirmed: false,
      });

      expect(send).not.toHaveBeenCalled();
    });

    it('el texto no promete un enlace que no funciona: la vía es la administración y Mi perfil', async () => {
      await service.emailChangedPrevious({
        ...change,
        previousWasConfirmed: true,
      });

      const text = sent()[0].text;
      expect(text).toContain(
        'Si no fuiste tú, contacta a la administración de tu condominio ahora para que recuperen tu cuenta.',
      );
      expect(text).toContain('cambia tu contraseña de inmediato');
      expect(text).toContain(
        'Con esta dirección ya no puedes pedir un enlace para restablecer la contraseña',
      );
      expect(sent()[0].html).not.toContain('forgot-password');
    });

    it('tope por cuenta: el 6.o aviso en una hora no se envía', async () => {
      for (let i = 0; i < 7; i++) {
        await service.emailChangedPrevious({
          ...change,
          previousWasConfirmed: true,
        });
      }

      expect(send).toHaveBeenCalledTimes(5);
      expect(logs.join('\n')).toContain('tope por cuenta');
    });

    it('otra cuenta no comparte el tope', async () => {
      for (let i = 0; i < 5; i++) {
        await service.emailChangedPrevious({
          ...change,
          previousWasConfirmed: true,
        });
      }
      await service.emailChangedPrevious({
        ...change,
        userId: 'u-2',
        previousWasConfirmed: true,
      });

      expect(send).toHaveBeenCalledTimes(6);
    });
  });

  describe('cambio de correo propio: aviso a la dirección ACTUAL de que se PIDIÓ el cambio', () => {
    const asked = {
      userId: 'u-1',
      previousEmail: 'actual@example.com',
      newEmail: 'nuevo@gmail.com',
      name: 'Ana Rojas',
    };

    it('va a la dirección actual con la nueva enmascarada (usuario y dominio) y el enlace para restablecer la contraseña, que SÍ sirve', async () => {
      await service.emailChangeRequested({
        ...asked,
        previousWasConfirmed: true,
      });

      expect(sent()).toHaveLength(1);
      const mail = sent()[0];
      expect(mail.to).toBe('actual@example.com');
      expect(mail.subject).toBe('Se pidió cambiar el correo de tu cuenta');
      expect(mail.html).toContain('n•••@g•••.com');
      expect(mail.html).not.toContain('nuevo');
      expect(mail.html).not.toContain('gmail');
      expect(mail.text).toContain(
        'Si no fuiste tú, cambia tu contraseña ahora',
      );
      expect(mail.text).toContain(
        'Tu correo no cambia hasta que se abra el enlace',
      );
      expect(mail.text).toContain('vence en 1 hora');
      expect(mail.html).toContain(
        'href="https://vigilia.example/auth/forgot-password"',
      );
      // Habla con la persona dueña de la cuenta: lleva su nombre.
      expect(mail.text).toContain('Ana Rojas');
    });

    it('no se envía si la dirección actual nunca estuvo confirmada ni la cuenta activada', async () => {
      await service.emailChangeRequested({
        ...asked,
        previousWasConfirmed: false,
      });

      expect(send).not.toHaveBeenCalled();
    });

    it('tiene su propio contador por cuenta: no se come el del aviso "El correo de tu cuenta cambió"', async () => {
      for (let i = 0; i < 6; i++) {
        await service.emailChangeRequested({
          ...asked,
          previousWasConfirmed: true,
        });
      }
      await service.emailChangedPrevious({
        ...asked,
        previousWasConfirmed: true,
      });

      // 5 de "se pidió" (el 6.º cae en el tope) + 1 de "cambió".
      expect(send).toHaveBeenCalledTimes(6);
      expect(logs.join('\n')).toContain(
        'Correo "account-email-change-requested" no enviado: tope por cuenta',
      );
    });

    it('un SMTP caído no llega al flujo', async () => {
      send.mockRejectedValue(new Error('SMTP down'));

      await expect(
        service.emailChangeRequested({ ...asked, previousWasConfirmed: true }),
      ).resolves.toBeUndefined();
    });
  });

  describe('cambio de correo propio: confirmación NEUTRA a la dirección nueva', () => {
    it('sin el nombre ni ningún texto del usuario, con el enlace de verificación', async () => {
      await service.emailChangeConfirmation({
        userId: 'u-1',
        newEmail: 'nuevo@example.com',
        url: 'https://api.vigilia.example/api/auth/verify-email?token=abc&callbackURL=x',
      });

      expect(sent()).toHaveLength(1);
      const mail = sent()[0];
      expect(mail.to).toBe('nuevo@example.com');
      expect(mail.subject).toBe(
        'Confirma este correo para tu cuenta de Vigilia',
      );
      expect(mail.text).toContain(
        'Alguien indicó esta dirección como el correo de una cuenta de Vigilia. Si fuiste tú, confírmala con el botón.',
      );
      expect(mail.text).toContain('Si no fuiste tú, ignora este mensaje.');
      expect(mail.text).not.toContain('Hola');
      expect(mail.html).not.toContain('Hola');
      expect(mail.text).toContain('verify-email?token=abc');
      expect(mail.html).toContain('class="em-btn"');
      // Nada de "Este es ahora el correo de tu cuenta".
      expect(mail.text).not.toMatch(/ahora el correo de tu cuenta/i);
    });

    it('con un enlace inválido el correo NO sale y se registra como fallo de envío', async () => {
      await service.emailChangeConfirmation({
        userId: 'u-1',
        newEmail: 'nuevo@example.com',
        url: 'javascript:alert(1)',
      });

      expect(send).not.toHaveBeenCalled();
      expect(logs.join('\n')).toContain(
        'Correo "account-email-change-confirmation" no enviado [INVALID_ACTION]',
      );
    });
  });

  describe('un correo que falla NUNCA llega al flujo de negocio', () => {
    it('SMTP caído: la promesa resuelve y el log (incluida la pila) no trae el destinatario ni datos personales', async () => {
      send.mockRejectedValue(
        new Error(
          `550 5.1.1 <${ANA.email}> user unknown (Ana Rojas, 12.345.678-5)`,
        ),
      );

      await expect(
        service.passwordChanged({ userId: 'u-1' }),
      ).resolves.toBeUndefined();
      await expect(service.accountDisabled(ANA)).resolves.toBeUndefined();
      await expect(
        service.faceConsentRevoked('u-1', 'self'),
      ).resolves.toBeUndefined();

      const log = logs.join('\n');
      expect(log).toContain('Correo "password-changed" no enviado');
      expect(log).not.toContain('ana.rojas');
      expect(log).not.toContain('12.345.678-5');
    });

    it('la base de datos falla al resolver el destinatario: no lanza', async () => {
      query.mockRejectedValue(new Error('db down'));

      await expect(
        service.dataExported({ userId: 'u-1' }),
      ).resolves.toBeUndefined();

      expect(send).not.toHaveBeenCalled();
      expect(logs.join('\n')).toContain(
        'Correo "data-export-downloaded" no enviado',
      );
    });

    it('una plantilla que lanza tampoco rompe al llamador', async () => {
      // Un nombre no-string rompería el armado: igual debe quedar contenido.
      await expect(
        service.accountDisabled({
          email: ANA.email,
          name: undefined as unknown as string,
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe('sendOrThrow / sendVisitorQr (los que sí relanzan)', () => {
    it('relanza el error de envío para quien decide qué hacer', async () => {
      send.mockRejectedValue(new Error('SMTP down'));

      await expect(
        service.sendVisitorQr('sms++56912345678@sandbox.mailtrap.io', {
          visitorName: 'Juan',
          condominiumName: null,
          visitId: 'v1',
          qrBase64: 'AAAA',
          shortCode: null,
        }),
      ).rejects.toThrow('Correo "visitor-qr" no enviado (UNKNOWN)');
    });
  });
});
