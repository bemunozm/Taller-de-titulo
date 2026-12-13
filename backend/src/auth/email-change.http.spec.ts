import {
  BadRequestException,
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { AuditInterceptor } from '../audit/interceptors/audit.interceptor';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { MailService } from '../mail/mail.service';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { DataExportService } from '../privacy/data-export.service';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import {
  EMAIL_CHANGE_INVALID_LINK_MESSAGE,
  EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE,
} from './email-change.constants';
import { EmailChangeService } from './email-change.service';
import { AuthorizationGuard } from './guards/authorization.guard';

const NEW_ADDRESS = 'nuevo.correo@example.com';
const PASSWORD = 'clave-actual-SECRETA-1';

/**
 * Cambio del correo propio por HTTP: validación real, throttler real y
 * auditoría real (el `AuditInterceptor` de producción con un `AuditService`
 * falso que captura lo que se guardaría). La sesión es un doble que lee
 * `x-test-user`; el servicio, un doble: su lógica la prueba
 * `email-change.service.spec.ts`.
 */
describe('Cambio del correo propio (HTTP, auditoría y límites)', () => {
  let app: INestApplication<App>;
  let auditLog: jest.Mock;
  let emailChange: {
    requestChange: jest.Mock;
    findPending: jest.Mock;
    cancel: jest.Mock;
    confirm: jest.Mock;
  };

  const fakeAuthGuard = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: { id: string };
      }>();
      const userId = req.headers['x-test-user'];
      if (!userId) {
        throw new UnauthorizedException();
      }
      req.user = { id: userId };
      return true;
    },
  };

  beforeEach(async () => {
    auditLog = jest.fn().mockResolvedValue(undefined);
    emailChange = {
      requestChange: jest.fn().mockResolvedValue({
        message: 'Te enviamos un enlace',
        pendingEmail: 'n•••@e•••.com',
        pendingEmailExpiresAt: '2026-12-13T13:00:00.000Z',
      }),
      findPending: jest.fn().mockResolvedValue(null),
      cancel: jest.fn().mockResolvedValue({ message: 'ok', cancelled: true }),
      confirm: jest.fn().mockResolvedValue({
        userId: 'u-1',
        message: 'Tu correo se cambió.',
        email: 'n•••@e•••.com',
        sessionKept: false,
        otherSessionsRevoked: true,
      }),
    };
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: {} },
        { provide: DataExportService, useValue: {} },
        { provide: MailService, useValue: {} },
        { provide: EmailChangeService, useValue: emailChange },
        { provide: AuditService, useValue: { log: auditLog } },
        {
          provide: OrganizationMembershipService,
          useValue: { getOrganizationIdForUser: jest.fn() },
        },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue(fakeAuthGuard)
      .overrideGuard(AuthorizationGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const expressApp =
      moduleRef.createNestApplication<NestExpressApplication>();
    expressApp.setGlobalPrefix('api/v1');
    // Igual que main.ts.
    expressApp.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await expressApp.init();
    app = expressApp;
  });

  afterEach(async () => {
    await app?.close();
  });

  const flush = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));

  function asUser(req: request.Test, userId: string | null): request.Test {
    return userId ? req.set('x-test-user', userId) : req;
  }

  function requestChange(
    userId: string | null,
    body: Record<string, unknown> = {
      newEmail: NEW_ADDRESS,
      currentPassword: PASSWORD,
    },
  ) {
    return asUser(
      request(app.getHttpServer()).post('/api/v1/auth/email-change'),
      userId,
    ).send(body);
  }

  const entries = (): Array<Record<string, unknown>> =>
    auditLog.mock.calls.map(([entry]) => entry as Record<string, unknown>);

  describe('POST /auth/email-change', () => {
    it('200 con el cuerpo del contrato; el servicio recibe el usuario de la SESIÓN, el cuerpo y las cabeceras (cookie)', async () => {
      const response = await asUser(
        request(app.getHttpServer()).post('/api/v1/auth/email-change'),
        'u-1',
      )
        .set('cookie', 'better-auth.session_token=abc')
        .send({ newEmail: NEW_ADDRESS, currentPassword: PASSWORD });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        message: 'Te enviamos un enlace',
        pendingEmail: 'n•••@e•••.com',
        pendingEmailExpiresAt: '2026-12-13T13:00:00.000Z',
      });
      expect(emailChange.requestChange).toHaveBeenCalledTimes(1);
      const [userId, dto, headers] = emailChange.requestChange.mock
        .calls[0] as [string, Record<string, string>, Headers];
      expect(userId).toBe('u-1');
      expect(dto).toEqual({
        newEmail: NEW_ADDRESS,
        currentPassword: PASSWORD,
      });
      expect(headers.get('cookie')).toBe('better-auth.session_token=abc');
    });

    it('sin sesión: 401 y no llama al servicio', async () => {
      const response = await requestChange(null);

      expect(response.status).toBe(401);
      expect(emailChange.requestChange).not.toHaveBeenCalled();
    });

    it.each([
      ['sin contraseña', { newEmail: NEW_ADDRESS }],
      ['contraseña vacía', { newEmail: NEW_ADDRESS, currentPassword: '' }],
      ['sin correo nuevo', { currentPassword: PASSWORD }],
      [
        'correo con formato inválido',
        { newEmail: 'no-es-correo', currentPassword: PASSWORD },
      ],
      [
        'correo de más de 254 caracteres',
        { newEmail: `${'a'.repeat(250)}@x.cl`, currentPassword: PASSWORD },
      ],
      [
        'campo desconocido',
        { newEmail: NEW_ADDRESS, currentPassword: PASSWORD, role: 'admin' },
      ],
    ])('400 de validación: %s', async (_name, body) => {
      const response = await requestChange('u-1', body);

      expect(response.status).toBe(400);
      expect(emailChange.requestChange).not.toHaveBeenCalled();
    });

    it('se audita como EMAIL_CHANGE_REQUEST del usuario, SIN la dirección completa ni la contraseña (solo la enmascarada y el vencimiento)', async () => {
      await requestChange('u-1');
      await flush();

      expect(entries()).toHaveLength(1);
      const [entry] = entries();
      expect(entry).toMatchObject({
        module: AuditModule.AUTH,
        action: AuditAction.EMAIL_CHANGE_REQUEST,
        userId: 'u-1',
        entityType: 'User',
        entityId: 'u-1',
        description: 'Usuario pidió cambiar su correo',
      });
      expect(entry.newValue).toEqual({
        pendingEmail: 'n•••@e•••.com',
        pendingEmailExpiresAt: '2026-12-13T13:00:00.000Z',
      });
      const serialized = JSON.stringify(entry);
      expect(serialized).not.toContain(NEW_ADDRESS);
      expect(serialized).not.toContain('nuevo.correo');
      expect(serialized).not.toContain(PASSWORD);
    });

    it('una contraseña incorrecta también se audita (FAILED), sin la contraseña ni la dirección', async () => {
      emailChange.requestChange.mockRejectedValue(
        new BadRequestException(EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE),
      );

      const response = await requestChange('u-1');
      await flush();

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        message: EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE,
      });
      const [entry] = entries();
      expect(entry).toMatchObject({
        action: AuditAction.EMAIL_CHANGE_REQUEST,
        userId: 'u-1',
        entityId: 'u-1',
      });
      expect(String(entry.description)).toContain('FAILED');
      const serialized = JSON.stringify(entry);
      expect(serialized).not.toContain(PASSWORD);
      expect(serialized).not.toContain('nuevo.correo');
    });

    it('límite: 5 intentos por usuario cada 15 minutos (el de la contraseña); el 6.º responde 429 y otro usuario sigue pudiendo', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        statuses.push((await requestChange('u-1')).status);
      }

      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
      expect((await requestChange('u-2')).status).toBe(200);
    });
  });

  describe('GET /auth/email-change', () => {
    it('sin cambio pendiente: ambos campos en null', async () => {
      const response = await asUser(
        request(app.getHttpServer()).get('/api/v1/auth/email-change'),
        'u-1',
      );

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        pendingEmail: null,
        pendingEmailExpiresAt: null,
      });
      expect(emailChange.findPending).toHaveBeenCalledWith('u-1');
    });

    it('con cambio pendiente: la dirección enmascarada y el vencimiento (nada más)', async () => {
      emailChange.findPending.mockResolvedValue({
        pendingEmail: 'n•••@e•••.com',
        pendingEmailExpiresAt: '2026-12-13T13:00:00.000Z',
      });

      const response = await asUser(
        request(app.getHttpServer()).get('/api/v1/auth/email-change'),
        'u-1',
      );

      expect(response.body).toEqual({
        pendingEmail: 'n•••@e•••.com',
        pendingEmailExpiresAt: '2026-12-13T13:00:00.000Z',
      });
    });

    it('sin sesión: 401', async () => {
      expect(
        (await request(app.getHttpServer()).get('/api/v1/auth/email-change'))
          .status,
      ).toBe(401);
    });
  });

  describe('DELETE /auth/email-change', () => {
    it('cancela y se audita como EMAIL_CHANGE_CANCEL del usuario', async () => {
      const response = await asUser(
        request(app.getHttpServer()).delete('/api/v1/auth/email-change'),
        'u-1',
      );
      await flush();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ message: 'ok', cancelled: true });
      expect(emailChange.cancel).toHaveBeenCalledWith('u-1');
      expect(entries()).toHaveLength(1);
      expect(entries()[0]).toMatchObject({
        action: AuditAction.EMAIL_CHANGE_CANCEL,
        userId: 'u-1',
        entityId: 'u-1',
        description: 'Usuario canceló el cambio de su correo',
      });
    });

    it('sin cambio pendiente es idempotente (200, cancelled=false) y no se audita', async () => {
      emailChange.cancel.mockResolvedValue({ message: 'ok', cancelled: false });

      const response = await asUser(
        request(app.getHttpServer()).delete('/api/v1/auth/email-change'),
        'u-1',
      );
      await flush();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ message: 'ok', cancelled: false });
      expect(entries()).toHaveLength(0);
    });

    it('sin sesión: 401', async () => {
      expect(
        (await request(app.getHttpServer()).delete('/api/v1/auth/email-change'))
          .status,
      ).toBe(401);
      expect(emailChange.cancel).not.toHaveBeenCalled();
    });
  });

  describe('POST /auth/email-change/confirm (público)', () => {
    const confirm = (body: Record<string, unknown> = { token: 'tok-1' }) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/email-change/confirm')
        .set('cookie', 'better-auth.session_token=abc')
        .send(body);

    it('sin necesidad de sesión: 200 con el cuerpo del contrato, SIN el id de la cuenta', async () => {
      const response = await confirm();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        message: 'Tu correo se cambió.',
        email: 'n•••@e•••.com',
        sessionKept: false,
        otherSessionsRevoked: true,
      });
      const [token, headers] = emailChange.confirm.mock.calls[0] as [
        string,
        Headers,
      ];
      expect(token).toBe('tok-1');
      expect(headers.get('cookie')).toBe('better-auth.session_token=abc');
    });

    it('se audita como EMAIL_CHANGE_CONFIRM a nombre de la cuenta que cambió (el token, no una sesión, la identifica), sin la dirección completa', async () => {
      await confirm();
      await flush();

      expect(entries()).toHaveLength(1);
      const [entry] = entries();
      expect(entry).toMatchObject({
        module: AuditModule.AUTH,
        action: AuditAction.EMAIL_CHANGE_CONFIRM,
        userId: 'u-1',
        entityId: 'u-1',
        description: 'Usuario confirmó el cambio de su correo',
      });
      expect(entry.newValue).toEqual({ pendingEmail: 'n•••@e•••.com' });
      expect(JSON.stringify(entry)).not.toContain('tok-1');
    });

    it('enlace inválido, usado o vencido: 400 con el mensaje genérico; se audita el intento fallido SIN atribuirlo a nadie', async () => {
      emailChange.confirm.mockRejectedValue(
        new BadRequestException(EMAIL_CHANGE_INVALID_LINK_MESSAGE),
      );

      const response = await confirm({ token: 'tok-malo' });
      await flush();

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        message: EMAIL_CHANGE_INVALID_LINK_MESSAGE,
      });
      const [entry] = entries();
      expect(entry.userId).toBeUndefined();
      expect(String(entry.description)).toContain('FAILED');
      expect(JSON.stringify(entry)).not.toContain('tok-malo');
    });

    it.each([
      ['sin token', {}],
      ['token vacío', { token: '' }],
      ['token que no es texto', { token: 12345 }],
      ['token enorme', { token: 'x'.repeat(129) }],
      ['campo desconocido', { token: 'tok-1', userId: 'u-2' }],
    ])('400 de validación: %s', async (_name, body) => {
      const response = await confirm(body);

      expect(response.status).toBe(400);
      expect(emailChange.confirm).not.toHaveBeenCalled();
    });

    it('límite por IP: 10 cada 15 minutos; el 11.º responde 429', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        statuses.push((await confirm()).status);
      }

      expect(statuses).toEqual([...Array<number>(10).fill(200), 429]);
    });
  });
});
