import { Logger } from '@nestjs/common';
import type { MailKind } from '../mail/mail.types';
import { runWithVerificationPurpose } from './verification-email-context';
import {
  createAfterEmailVerification,
  createSendVerificationEmail,
  type VerificationHookDeps,
} from './verification-email-hook';

const USER = { id: 'u1', name: 'María Pérez', email: 'maria@example.com' };
const URL =
  'https://api.test/api/auth/verify-email?token=t&callbackURL=https%3A%2F%2Fvigilia.example';

const flush = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

describe('hooks de confirmación de correo', () => {
  let activated: boolean;
  let queryError: Error | null;
  let sent: Array<{
    kind: MailKind;
    to: string;
    subject: string;
    html: string;
    text: string;
  }>;
  let errors: string[];
  let deps: VerificationHookDeps;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    activated = false;
    queryError = null;
    sent = [];
    errors = [];
    deps = {
      query: () =>
        queryError
          ? Promise.reject(queryError)
          : Promise.resolve({ rows: [{ activated }] }),
      sendEmail: (kind, to, email) => {
        sent.push({ kind, to, ...email });
        return Promise.resolve();
      },
      mailContext: { frontendUrl: 'https://vigilia.example' },
      logError: (message) => errors.push(message),
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('sendVerificationEmail', () => {
    it('cuenta nueva sin confirmar: "Confirma tu cuenta"', async () => {
      await createSendVerificationEmail(deps)({ user: USER, url: URL });
      await flush();

      expect(sent).toHaveLength(1);
      expect(sent[0].kind).toBe('account-verification');
      expect(sent[0].subject).toBe('Confirma tu cuenta de Vigilia');
      expect(sent[0].to).toBe(USER.email);
    });

    it('cuenta ya activada (se pidió el enlace sin saber quién cambió el correo): confirmación NEUTRA, sin nombre', async () => {
      activated = true;

      await createSendVerificationEmail(deps)({ user: USER, url: URL });
      await flush();

      expect(sent[0].kind).toBe('account-email-change-confirmation');
      expect(sent[0].subject).toBe(
        'Confirma este correo para tu cuenta de Vigilia',
      );
      expect(sent[0].text).not.toContain('María');
      expect(sent[0].text).not.toContain('Hola');
    });

    it('cambio hecho por la administración: texto propio, sin "activa tu cuenta" ni bienvenida', async () => {
      activated = true;

      await runWithVerificationPurpose('administration', async () => {
        await createSendVerificationEmail(deps)({ user: USER, url: URL });
      });
      await flush();

      expect(sent[0].kind).toBe('account-email-change-admin');
      expect(sent[0].text).toContain(
        'La administración actualizó el correo de tu cuenta. Confirma esta dirección para seguir recibiendo los avisos.',
      );
      expect(sent[0].text).not.toMatch(/terminar de activar|bienvenida/i);
    });

    it('NO espera al SMTP: devuelve de inmediato (request-code no distingue por tiempo)', async () => {
      let release: () => void = () => undefined;
      deps.sendEmail = async (kind, to, email) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        sent.push({ kind, to, ...email });
      };

      await createSendVerificationEmail(deps)({ user: USER, url: URL });

      expect(sent).toHaveLength(0);
      await flush();
      release();
      await flush();
      expect(sent).toHaveLength(1);
    });

    it('un SMTP caído o una BD caída no lanzan hacia better-auth y el log no trae el error original', async () => {
      queryError = new Error('connect ECONNREFUSED maria@example.com');

      await expect(
        createSendVerificationEmail(deps)({ user: USER, url: URL }),
      ).resolves.toBeUndefined();
      await flush();

      expect(sent).toHaveLength(0);
      expect(errors.join(' ')).not.toContain('maria@example.com');
    });

    it('un enlace inválido: el correo no sale y se registra como fallo de envío', async () => {
      await createSendVerificationEmail(deps)({
        user: USER,
        url: 'javascript:alert(1)',
      });
      await flush();

      expect(sent).toHaveLength(0);
    });
  });

  describe('afterEmailVerification (bienvenida)', () => {
    it('primera confirmación de una cuenta nueva: sale la bienvenida', async () => {
      activated = false;

      await createAfterEmailVerification(deps)(USER);

      expect(sent).toHaveLength(1);
      expect(sent[0].kind).toBe('account-welcome');
      expect(sent[0].subject).toBe('Te damos la bienvenida a Vigilia');
    });

    it('confirmar la dirección nueva de una cuenta que ya estaba en uso: NO hay bienvenida', async () => {
      activated = true;

      await createAfterEmailVerification(deps)(USER);

      expect(sent).toHaveLength(0);
    });

    it('sin poder saber si la cuenta se activó, no manda bienvenida ni lanza', async () => {
      queryError = new Error('db down');

      await expect(
        createAfterEmailVerification(deps)(USER),
      ).resolves.toBeUndefined();

      expect(sent).toHaveLength(0);
      expect(errors).toEqual(['No se pudo decidir si enviar la bienvenida']);
    });
  });
});
