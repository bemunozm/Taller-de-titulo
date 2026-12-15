import {
  type ExecutionContext,
  type INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuditService } from '../audit/audit.service';
import { AuditInterceptor } from '../audit/interceptors/audit.interceptor';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { MailService } from '../mail/mail.service';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { DataExportService } from '../privacy/data-export.service';
import { CURRENT_PRIVACY_POLICY_VERSION } from '../privacy/privacy-policy-version';
import {
  CURRENT_TERMS_VERSION,
  LEGAL_VERSION_OUTDATED_CODE,
} from '../privacy/terms-version';
import { UsersService } from '../users/users.service';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { EmailChangeService } from './email-change.service';
import { AuthorizationGuard } from './guards/authorization.guard';

/**
 * `POST /auth/onboarding/accept-privacy` por HTTP: `ValidationPipe` con las
 * MISMAS opciones de `main.ts` (whitelist + forbidNonWhitelisted + transform),
 * throttler y `AuditInterceptor` reales, y la lógica REAL de
 * `UsersService.acceptPrivacyPolicy` sobre un repositorio doble.
 */
describe('POST /auth/onboarding/accept-privacy (HTTP)', () => {
  let app: INestApplication<App>;
  let update: jest.Mock;
  let auditLog: jest.Mock;

  const fakeAuthGuard = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string>;
        user?: { id: string };
      }>();
      req.user = { id: req.headers['x-test-user'] ?? 'user-1' };
      return true;
    },
  };

  beforeEach(async () => {
    update = jest.fn().mockResolvedValue(undefined);
    auditLog = jest.fn().mockResolvedValue(undefined);
    const usersLike = {
      userRepository: { update },
      findOnboardingState: jest.fn().mockResolvedValue({
        id: 'user-1',
        onboardingCompletedAt: null,
        privacyPolicyAcceptedVersion: null,
        privacyPolicyAcceptedAt: null,
        termsAcceptedVersion: null,
        termsAcceptedAt: null,
      }),
    };
    const authService = {
      acceptPrivacyPolicy: (
        userId: string,
        version: string,
        termsVersion: string,
      ): Promise<unknown> =>
        UsersService.prototype.acceptPrivacyPolicy.call(
          usersLike,
          userId,
          version,
          termsVersion,
        ) as Promise<unknown>,
    };
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: DataExportService, useValue: {} },
        { provide: MailService, useValue: {} },
        { provide: EmailChangeService, useValue: {} },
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

  function bodyOf(response: { body: unknown }): Record<string, unknown> {
    return response.body as Record<string, unknown>;
  }

  function accept(body: Record<string, unknown>, userId = 'user-1') {
    return request(app.getHttpServer())
      .post('/api/v1/auth/onboarding/accept-privacy')
      .set('x-test-user', userId)
      .send(body);
  }

  it('el par vigente: 200 con ambas versiones y fechas, y se guarda', async () => {
    const response = await accept({
      version: CURRENT_PRIVACY_POLICY_VERSION,
      termsVersion: CURRENT_TERMS_VERSION,
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      version: CURRENT_PRIVACY_POLICY_VERSION,
      termsVersion: CURRENT_TERMS_VERSION,
    });
    expect(typeof bodyOf(response).acceptedAt).toBe('string');
    expect(typeof bodyOf(response).termsAcceptedAt).toBe('string');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('cuerpo antiguo { version } sin termsVersion: 400 de validación y no guarda', async () => {
    const response = await accept({ version: CURRENT_PRIVACY_POLICY_VERSION });

    expect(response.status).toBe(400);
    expect(bodyOf(response).code).toBeUndefined();
    expect(JSON.stringify(bodyOf(response).message)).toContain('términos');
    expect(update).not.toHaveBeenCalled();
  });

  it('un campo desconocido se rechaza (forbidNonWhitelisted)', async () => {
    const response = await accept({
      version: CURRENT_PRIVACY_POLICY_VERSION,
      termsVersion: CURRENT_TERMS_VERSION,
      extra: 1,
    });

    expect(response.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });

  it('política desactualizada: 400 con code LEGAL_VERSION_OUTDATED y document privacy', async () => {
    const response = await accept({
      version: '5.0',
      termsVersion: CURRENT_TERMS_VERSION,
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      statusCode: 400,
      code: LEGAL_VERSION_OUTDATED_CODE,
      document: 'privacy',
    });
    expect(typeof bodyOf(response).message).toBe('string');
    expect(update).not.toHaveBeenCalled();
  });

  it('términos desactualizados: 400 con code LEGAL_VERSION_OUTDATED y document terms', async () => {
    const response = await accept({
      version: CURRENT_PRIVACY_POLICY_VERSION,
      termsVersion: '0.9',
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      statusCode: 400,
      code: 'LEGAL_VERSION_OUTDATED',
      document: 'terms',
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('rate limit: 20 por 15 minutos por usuario; el 21 responde 429 y otro usuario sigue pudiendo', async () => {
    const body = {
      version: CURRENT_PRIVACY_POLICY_VERSION,
      termsVersion: CURRENT_TERMS_VERSION,
    };
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      statuses.push((await accept(body)).status);
    }

    expect(statuses.slice(0, 20).every((code) => code === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    expect((await accept(body, 'user-2')).status).toBe(200);
  });
});
