import {
  type ExecutionContext,
  type INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../auth/auth.guard';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { MAIL_SENDER, MailService } from '../mail/mail.service';
import type { MailSender, OutgoingMail } from '../mail/mail.types';
import { UsersService } from '../users/users.service';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';

/**
 * `POST /feedback` y `GET /feedback/availability` con el `VigiliaThrottlerGuard`,
 * el `ValidationPipe` global, `FeedbackService` y `MailService` REALES; solo el
 * remitente SMTP, la sesión y la lectura del condominio son dobles.
 */
describe('FeedbackController (HTTP)', () => {
  const TEAM = 'equipo@vigilia.example';
  const PERSON = 'maria.perez@example.com';
  const VALID_BODY = { category: 'problem', message: 'La cámara no carga.' };

  let app: INestApplication<App>;
  let sent: OutgoingMail[];
  let sendMock: jest.Mock<Promise<void>, [OutgoingMail]>;
  let env: Record<string, string | undefined>;
  let logSpies: jest.SpyInstance[];

  /** Hay algún carácter de control (menos \n) o de formato (bidi, ancho cero). */
  function hasInvisibleChars(value: string): boolean {
    return /[\p{Cc}\p{Cf}]/u.test(value.replace(/\n/g, ''));
  }

  const fakeAuthGuard = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
        tenantContext?: unknown;
      }>();
      const userId = req.headers['x-test-user'];
      if (!userId) {
        throw new UnauthorizedException();
      }
      req.user = {
        id: userId,
        name: 'María José Pérez',
        email: PERSON,
        roles: [{ name: 'Residente' }, { name: 'Administrador' }],
      };
      req.tenantContext = {
        organizationId: 'org-1',
        isSuperAdmin: false,
      };
      return true;
    },
  };

  async function boot(): Promise<void> {
    sent = [];
    sendMock = jest.fn((mail: OutgoingMail) => {
      sent.push(mail);
      return Promise.resolve();
    });
    const sender: MailSender = { send: sendMock };
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [FeedbackController],
      providers: [
        FeedbackService,
        MailService,
        { provide: MAIL_SENDER, useValue: sender },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string): string | undefined => env[key],
          },
        },
        { provide: getDataSourceToken(), useValue: { query: jest.fn() } },
        {
          provide: UsersService,
          useValue: {
            findOrganizationName: jest
              .fn()
              .mockResolvedValue('Condominio San Lorenzo'),
          },
        },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue(fakeAuthGuard)
      .compile();

    const expressApp =
      moduleRef.createNestApplication<NestExpressApplication>();
    expressApp.setGlobalPrefix('api/v1');
    expressApp.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await expressApp.init();
    app = expressApp;
  }

  beforeEach(async () => {
    env = { FEEDBACK_EMAIL_TO: TEAM, FRONTEND_URL: 'https://vigilia.example' };
    logSpies = [
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
    ];
    await boot();
  });

  afterEach(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  function post(body: unknown, user: string | null = 'user-1') {
    const req = request(app.getHttpServer()).post('/api/v1/feedback');
    return (user ? req.set('x-test-user', user) : req).send(body as object);
  }

  describe('GET /feedback/availability', () => {
    it('con una dirección válida: { enabled: true }', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/feedback/availability')
        .set('x-test-user', 'user-1');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ enabled: true });
    });

    it.each([
      ['sin la variable', undefined],
      ['vacía', ''],
      ['inválida', 'no-es-un-correo'],
      ['con nombre y paréntesis angulares', 'Equipo <equipo@vigilia.example>'],
    ])('%s: { enabled: false }', async (_name, value) => {
      env.FEEDBACK_EMAIL_TO = value;

      const res = await request(app.getHttpServer())
        .get('/api/v1/feedback/availability')
        .set('x-test-user', 'user-1');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ enabled: false });
    });

    it('sin sesión: 401', async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/v1/feedback/availability',
      );

      expect(res.status).toBe(401);
    });
  });

  describe('POST /feedback', () => {
    it('202 { received: true } y un correo al equipo con Reply-To de la persona', async () => {
      const res = await post({
        ...VALID_BODY,
        context: {
          path: '/cameras',
          viewport: '390x844',
          userAgent: 'Mozilla/5.0',
          appVersion: '1.4.0',
        },
      });

      expect(res.status).toBe(202);
      expect(res.body).toEqual({ received: true });
      expect(sent).toHaveLength(1);
      const [mail] = sent;
      expect(mail.to).toBe(TEAM);
      expect(mail.replyTo).toBe(PERSON);
      expect(mail.subject).toBe('Comentario de Vigilia: Algo no funciona');
      expect(mail.text).toContain('La cámara no carga.');
      expect(mail.text).toContain('Condominio San Lorenzo');
      expect(mail.text).toContain('org-1');
      expect(mail.text).toContain('Residente, Administrador');
      expect(mail.text).toContain('/cameras');
      expect(mail.html).toContain('La cámara no carga.');
    });

    it.each([
      ['problem', 'Algo no funciona'],
      ['idea', 'Una idea'],
      ['other', 'Otro'],
    ])('categoría %s -> asunto fijo "%s"', async (category, label) => {
      await post({ category, message: 'Hola' }).expect(202);

      expect(sent[0].subject).toBe(`Comentario de Vigilia: ${label}`);
    });

    it('el texto de la persona NUNCA va en el asunto', async () => {
      await post({
        category: 'idea',
        message: 'ASUNTO-SECRETO-123',
      }).expect(202);

      expect(sent[0].subject).not.toContain('ASUNTO-SECRETO-123');
    });

    it('escapa el HTML del mensaje y conserva los saltos de línea', async () => {
      await post({
        category: 'other',
        message: '<img src=x onerror=1>\nsegunda línea\r\ntercera',
      }).expect(202);

      const { html, text } = sent[0];
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;img src=x onerror=1&gt;<br>segunda línea');
      expect(html).toContain('segunda línea<br>tercera');
      expect(text).toContain('<img src=x onerror=1>\nsegunda línea\ntercera');
    });

    it('la sesión manda: un `email` o `userId` en el cuerpo se rechaza con 400', async () => {
      const res = await post({ ...VALID_BODY, email: 'otro@example.com' });

      expect(res.status).toBe(400);
      expect(sent).toHaveLength(0);
    });

    it('recorta el mensaje y quita caracteres de control y de formato', async () => {
      await post({
        category: 'idea',
        message: '  \u202Ehola\u200B mundo\u0007  ',
      }).expect(202);

      expect(sent[0].text).toContain('\nhola mundo\n');
      expect(hasInvisibleChars(sent[0].text)).toBe(false);
    });

    it('401 sin sesión y no manda nada', async () => {
      const res = await post(VALID_BODY, null);

      expect(res.status).toBe(401);
      expect(sent).toHaveLength(0);
    });

    it('503 con el mensaje del contrato si la función está apagada', async () => {
      env.FEEDBACK_EMAIL_TO = '';

      const res = await post(VALID_BODY);

      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({
        message: 'El envío de comentarios no está disponible.',
      });
      expect(sent).toHaveLength(0);
    });

    it('502 con el mensaje del contrato si el correo falla', async () => {
      sendMock.mockRejectedValueOnce(
        Object.assign(new Error(`550 <${TEAM}> rejected`), {
          code: 'EENVELOPE',
        }),
      );

      const res = await post(VALID_BODY);

      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({
        message:
          'No pudimos enviar tu comentario. Inténtalo de nuevo en unos minutos.',
      });
    });

    it('429 en español al 6.o comentario de la hora; otro usuario sigue pudiendo', async () => {
      for (let i = 0; i < 5; i++) {
        await post(VALID_BODY).expect(202);
      }

      const sixth = await post(VALID_BODY);

      expect(sixth.status).toBe(429);
      expect(sixth.body).toMatchObject({
        message:
          'Enviaste varios comentarios seguidos. Inténtalo de nuevo más tarde.',
      });
      expect(sent).toHaveLength(5);
      await post(VALID_BODY, 'user-2').expect(202);
    });

    describe('validación (400, mensajes en español)', () => {
      function messagesOf(body: unknown): string[] {
        const message = (body as { message?: unknown }).message;
        return Array.isArray(message)
          ? message.map((item) => String(item))
          : [String(message)];
      }

      it.each([
        [
          'mensaje vacío',
          { ...VALID_BODY, message: '' },
          'Escribe tu comentario',
        ],
        [
          'mensaje solo espacios y saltos',
          { ...VALID_BODY, message: ' \n \t ' },
          'Escribe tu comentario',
        ],
        [
          'mensaje solo caracteres invisibles',
          { ...VALID_BODY, message: '\u200B\u202E' },
          'Escribe tu comentario',
        ],
        [
          'mensaje de 2001 caracteres',
          { ...VALID_BODY, message: 'a'.repeat(2001) },
          'El comentario no puede superar los 2000 caracteres',
        ],
        [
          'mensaje que no es texto',
          { ...VALID_BODY, message: 42 },
          'El comentario debe ser un texto',
        ],
        [
          'categoría inválida',
          { ...VALID_BODY, category: 'queja' },
          'El tipo de comentario debe ser "problem", "idea" u "other"',
        ],
        [
          'sin categoría',
          { message: 'Hola' },
          'El tipo de comentario debe ser "problem", "idea" u "other"',
        ],
        [
          'path sin "/"',
          { ...VALID_BODY, context: { path: 'cameras' } },
          'context.La pantalla debe empezar con "/"',
        ],
        [
          'path de más de 200 caracteres',
          { ...VALID_BODY, context: { path: `/${'a'.repeat(200)}` } },
          'context.La pantalla no puede superar los 200 caracteres',
        ],
        [
          'viewport de más de 20 caracteres',
          { ...VALID_BODY, context: { viewport: '1'.repeat(21) } },
          'context.El tamaño de ventana no puede superar los 20 caracteres',
        ],
        [
          'userAgent de más de 300 caracteres',
          { ...VALID_BODY, context: { userAgent: 'a'.repeat(301) } },
          'context.El navegador no puede superar los 300 caracteres',
        ],
        [
          'appVersion de más de 40 caracteres',
          { ...VALID_BODY, context: { appVersion: '1'.repeat(41) } },
          'context.La versión de la app no puede superar los 40 caracteres',
        ],
        [
          'contexto que no es un objeto',
          { ...VALID_BODY, context: 'hola' },
          'El contexto debe ser un objeto',
        ],
      ])('%s', async (_name, body, expected) => {
        const res = await post(body);

        expect(res.status).toBe(400);
        expect(messagesOf(res.body)).toContain(expected);
        expect(sent).toHaveLength(0);
      });

      it('un campo desconocido en el contexto -> 400', async () => {
        const res = await post({
          ...VALID_BODY,
          context: { path: '/x', cookie: 'secreto' },
        });

        expect(res.status).toBe(400);
      });

      it('el contexto con caracteres de control o de formato se sanea (no llegan al correo)', async () => {
        await post({
          ...VALID_BODY,
          context: {
            path: '/pan\u0000talla\u202E',
            viewport: '390\u200Bx844',
            userAgent: 'Moz\r\nilla\u0007/5.0',
            appVersion: '\u0001',
          },
        }).expect(202);

        const { text, html } = sent[0];
        expect(text).toContain('Pantalla: /pantalla');
        expect(text).toContain('Tamaño de ventana: 390x844');
        expect(text).toContain('Navegador: Moz illa/5.0');
        expect(text).not.toContain('Versión de la app');
        expect(hasInvisibleChars(`${text}${html}`)).toBe(false);
      });

      it('el mensaje de exactamente 2000 caracteres (tras recortar) se acepta', async () => {
        await post({
          ...VALID_BODY,
          message: `  ${'a'.repeat(2000)}  `,
        }).expect(202);
      });
    });

    it('el log solo registra el tipo: ni el mensaje ni las direcciones', async () => {
      const calls = (): string =>
        logSpies
          .flatMap((spy) => spy.mock.calls as unknown[][])
          .map((args) => args.map((arg) => String(arg)).join(' '))
          .join('\n');

      await post({
        category: 'idea',
        message: 'TEXTO-PRIVADO-DEL-COMENTARIO',
      }).expect(202);
      sendMock.mockRejectedValueOnce(
        Object.assign(new Error(`550 ${PERSON} y ${TEAM} no existen`), {
          code: 'EENVELOPE',
        }),
      );
      await post({
        category: 'problem',
        message: 'OTRO-TEXTO-PRIVADO',
      }).expect(502);

      const logged = calls();
      expect(logged).toContain('Comentario enviado (tipo: idea)');
      expect(logged).toContain('Comentario no enviado (tipo: problem)');
      for (const secret of [
        'TEXTO-PRIVADO-DEL-COMENTARIO',
        'OTRO-TEXTO-PRIVADO',
        PERSON,
        TEAM,
      ]) {
        expect(logged).not.toContain(secret);
      }
    });
  });
});
