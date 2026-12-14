import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { MailService } from '../../mail/mail.service';
import {
  isSandboxSmsDomain,
  SMS_GATEWAY_DOMAIN,
  SmsService,
} from './sms.service';

/**
 * Fase 4 · P7.L (docs/modulos/privacidad-ley-21719.md §3): los logs del envío
 * del QR no llevan el nombre del visitante ni el teléfono completo.
 *
 * Corrección P7 (cyber B6, decisión de Nova): el "SMS" (un email al sandbox
 * de Mailtrap con el teléfono y el QR) está detrás de
 * `VISITOR_QR_SMS_ENABLED`, apagado por defecto.
 */
describe('SmsService (Fase 4 · P7)', () => {
  const PHONE = '+56 9 1234 5678';
  const VISITOR = 'Juan Pérez';
  const QR_PARAMS = {
    phone: PHONE,
    visitorName: VISITOR,
    qrDataUrl: 'data:image/png;base64,AAAA',
    visitId: 'visit-1',
  };
  let sendMail: jest.Mock;
  let lines: string[];
  let warnings: string[];

  function serviceWith(env: Record<string, string | undefined>): SmsService {
    const config = {
      get: (key: string): string | undefined => env[key],
    } as unknown as ConfigService;
    // `MailService` REAL con un remitente falso: prueba también la plantilla común.
    const mailService = new MailService(
      { send: sendMail },
      config,
      {} as never,
    );
    return new SmsService(mailService, config);
  }

  beforeEach(() => {
    lines = [];
    warnings = [];
    const capture = (message: unknown, ...rest: unknown[]): void => {
      lines.push([message, ...rest].map(String).join(' '));
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(capture);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(capture);
    jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((message: unknown): void => {
        warnings.push(String(message));
        capture(message);
      });
    sendMail = jest.fn().mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function expectNoPii(): void {
    const all = lines.join('\n');
    expect(all).not.toContain('Juan');
    expect(all).not.toContain('Pérez');
    expect(all).not.toMatch(/1234\s?5678|12345678/);
  }

  describe('VISITOR_QR_SMS_ENABLED apagado (default)', () => {
    it.each([
      ['sin la variable', {}],
      ['false', { VISITOR_QR_SMS_ENABLED: 'false' }],
    ])('%s: no envía nada ni registra el teléfono', async (_case, env) => {
      const service = serviceWith(env);

      expect(service.isEnabled()).toBe(false);
      await expect(service.sendQRCodeSMS(QR_PARAMS)).resolves.toBe(false);

      expect(sendMail).not.toHaveBeenCalled();
      expect(lines.join('\n')).not.toMatch(/\*\*\*\d{4}|5678/);
      expectNoPii();
    });

    it('un valor inválido no se interpreta como encendido: lanza (fail-closed)', () => {
      expect(() => serviceWith({ VISITOR_QR_SMS_ENABLED: 'si' })).toThrow(
        /VISITOR_QR_SMS_ENABLED/,
      );
    });
  });

  describe('VISITOR_QR_SMS_ENABLED=true', () => {
    const ENABLED = {
      VISITOR_QR_SMS_ENABLED: 'true',
      FRONTEND_URL: 'https://vigilia.example',
    };

    it('envía con el teléfono enmascarado en los logs, sin nombre, y avisa que es un sandbox', async () => {
      const service = serviceWith(ENABLED);

      await expect(service.sendQRCodeSMS(QR_PARAMS)).resolves.toBe(true);

      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(lines.join('\n')).toContain('***5678');
      expect(lines.join('\n')).toContain('visit-1');
      expect(warnings.join('\n')).toContain(SMS_GATEWAY_DOMAIN);
      expect(warnings.join('\n')).toContain('sandbox');
      expectNoPii();
    });

    it.each([
      ['sin la variable', {}, '90 días'],
      [
        'con RETENTION_VISITS_DAYS=45',
        { RETENTION_VISITS_DAYS: '45' },
        '45 días',
      ],
    ])(
      'el correo dice el plazo EFECTIVO de retención de visitas (%s)',
      async (_label, extra, expected) => {
        const service = serviceWith({ ...ENABLED, ...extra });

        await service.sendQRCodeSMS(QR_PARAMS);

        const [[mail]] = sendMail.mock.calls as Array<
          [{ html: string; text: string }]
        >;
        expect(mail.html).toContain(`se anonimizan ${expected} después`);
        expect(mail.text).toContain(`se anonimizan ${expected} después`);
      },
    );

    it('incluye el código corto en bloques de 4 como respaldo del QR', async () => {
      const service = serviceWith(ENABLED);

      await service.sendQRCodeSMS({ ...QR_PARAMS, shortCode: 'K7M2X9PQ' });

      const [[mail]] = sendMail.mock.calls as Array<[{ html: string }]>;
      expect(mail.html).toContain('K7M2-X9PQ');
    });

    it('sin código corto (visitas anteriores) el mensaje sale igual, sin el bloque', async () => {
      const service = serviceWith(ENABLED);

      await service.sendQRCodeSMS(QR_PARAMS);

      const [[mail]] = sendMail.mock.calls as Array<[{ html: string }]>;
      expect(mail.html).not.toContain('Dicta o escribe');
    });

    it('el código corto no se escribe en los logs', async () => {
      const service = serviceWith(ENABLED);

      await service.sendQRCodeSMS({ ...QR_PARAMS, shortCode: 'K7M2X9PQ' });

      expect(lines.join('\n')).not.toContain('K7M2');
    });

    it('el nombre del visitante se sanea (sin etiquetas) y el HTML no lleva nada sin escapar', async () => {
      const service = serviceWith(ENABLED);

      await service.sendQRCodeSMS({
        ...QR_PARAMS,
        visitorName: '<img src=x onerror=alert(1)>',
      });

      const [[mail]] = sendMail.mock.calls as Array<[{ html: string }]>;
      expect(mail.html).not.toContain('<img src=x');
      expect(mail.html).not.toContain('onerror=');
      expect(mail.html).toContain('Hola img src x onerror alert,');
    });

    it('error del transporte: tampoco repite el destinatario', async () => {
      const service = serviceWith(ENABLED);
      sendMail.mockRejectedValue(
        new Error('Destinatario inválido: sms+56912345678@sandbox.mailtrap.io'),
      );

      // El error que sube es genérico (tipo de correo + código): sin la
      // dirección del destinatario que repite el transporte.
      await expect(service.sendQRCodeSMS(QR_PARAMS)).rejects.toThrow(
        'Correo "visitor-qr" no enviado (UNKNOWN)',
      );

      expect(lines.join('\n')).toContain('s***@sandbox.mailtrap.io');
      expectNoPii();
    });

    it('usa el nombre REAL del condominio de la visita (no uno fijo) y no dice "San Lorenzo" si no se conoce', async () => {
      const service = serviceWith(ENABLED);

      await service.sendQRCodeSMS({
        ...QR_PARAMS,
        condominiumName: 'Condominio Los Aromos',
      });
      await service.sendQRCodeSMS(QR_PARAMS);

      const [[named], [unnamed]] = sendMail.mock.calls as Array<
        [{ subject: string; html: string; text: string }]
      >;
      expect(named.subject).toBe(
        'Tu visita a Condominio Los Aromos fue autorizada',
      );
      expect(named.html).toContain('Condominio Los Aromos');
      expect(unnamed.subject).toBe('Tu visita fue autorizada');
      expect(unnamed.html).not.toContain('San Lorenzo');
      expect(unnamed.text).not.toContain('San Lorenzo');
    });

    it('sale con HTML y texto plano, el QR adjunto en línea y sin emojis en el asunto', async () => {
      const service = serviceWith(ENABLED);

      await service.sendQRCodeSMS({ ...QR_PARAMS, shortCode: 'K7M2X9PQ' });

      const [[mail]] = sendMail.mock.calls as Array<
        [
          {
            to: string;
            subject: string;
            html: string;
            text: string;
            attachments: Array<{ cid: string; content: string }>;
          },
        ]
      >;
      expect(mail.to).toBe('sms++56912345678@sandbox.mailtrap.io');
      expect(mail.text).toContain('K7M2-X9PQ');
      expect(mail.attachments).toEqual([
        expect.objectContaining({ cid: 'visit-qr', content: 'AAAA' }),
      ]);
      expect(mail.html).toContain('cid:visit-qr');
      expect(mail.subject).not.toMatch(/\p{Extended_Pictographic}/u);
    });
  });

  it('isSandboxSmsDomain', () => {
    expect(isSandboxSmsDomain('sandbox.mailtrap.io')).toBe(true);
    expect(isSandboxSmsDomain('SANDBOX.MAILTRAP.IO')).toBe(true);
    expect(isSandboxSmsDomain('sms.proveedor-real.cl')).toBe(false);
  });
});
