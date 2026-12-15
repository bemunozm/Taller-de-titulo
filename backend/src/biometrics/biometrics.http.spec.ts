import {
  BadRequestException,
  ConflictException,
  type ExecutionContext,
  type INestApplication,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Readable } from 'node:stream';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { AuditInterceptor } from '../audit/interceptors/audit.interceptor';
import { AuthGuard } from '../auth/auth.guard';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { fakeJpeg } from '../test-utils/face-fixtures';
import { User } from '../users/entities/user.entity';
import { BiometricsController } from './biometrics.controller';
import { BiometricsService } from './biometrics.service';
import { faceBusy, faceInProgress } from './face-analysis-limiter';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const ENROLLMENT_ID = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';
const TARGET_USER = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const CONSENT_ID = '11111111-2222-4333-8444-555555555555';

interface TestActor {
  id: string;
  permissions: string[];
  tenantContext: TenantContext;
}

const ACTORS: Record<string, TestActor> = {
  resident: {
    id: 'resident-1',
    permissions: ['biometrics.manage-own'],
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  // El Administrador tiene los dos permisos.
  admin: {
    id: 'admin-1',
    permissions: ['biometrics.manage', 'biometrics.manage-own'],
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  // Solo administra: no tiene el permiso propio.
  adminOnly: {
    id: 'admin-2',
    permissions: ['biometrics.manage'],
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  conserje: {
    id: 'conserje-1',
    permissions: ['visits.read'],
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  // Sin condominio en la sesión: ve todos y debe indicar cuál al revocar.
  superAdmin: {
    id: 'super-1',
    permissions: ['biometrics.manage'],
    tenantContext: { organizationId: null, isSuperAdmin: true },
  },
  otherOrg: {
    id: 'resident-9',
    permissions: ['biometrics.manage-own'],
    tenantContext: { organizationId: ORG_B, isSuperAdmin: false },
  },
};

const STATE = { enabled: true, enrolled: false };
const consentRow = {
  id: CONSENT_ID,
  organizationId: ORG_A,
  userId: 'resident-1',
  textVersion: '1.0',
  adultDeclared: false,
  grantedAt: new Date('2026-12-10T12:00:00Z'),
  revokedAt: null,
  revokedById: null,
  revokeReason: null,
};
const enrollmentRow = {
  id: ENROLLMENT_ID,
  organizationId: ORG_A,
  userId: 'resident-1',
  consentId: CONSENT_ID,
  pose: 'front',
  model: 'face-model-test',
  quality: 0.93,
  source: 'selfie',
  createdAt: new Date('2026-12-10T12:30:00Z'),
  // Lo que nunca debe llegar a la respuesta ni a la auditoría.
  embedding: Buffer.from('vector-secreto'),
  photoKey: 'users/u/face/clave-secreta.jpg',
};

/**
 * Rutas de `BiometricsController` por HTTP, con `AuthorizationGuard`,
 * `ValidationPipe` (como `main.ts`), throttler y `AuditInterceptor` REALES. La
 * sesión es un doble que lee `x-test-actor`; el servicio, un doble.
 */
describe('Rutas de /biometrics (enrolamiento facial)', () => {
  let app: INestApplication<App>;
  let auditLog: jest.Mock;
  let service: {
    getState: jest.Mock;
    grantConsent: jest.Mock;
    revokeOwnConsent: jest.Mock;
    enroll: jest.Mock;
    deleteEnrollment: jest.Mock;
    readOwnImage: jest.Mock;
    listConsentedUsers: jest.Mock;
    revokeForAdmin: jest.Mock;
  };

  const fakeAuthGuard = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
        tenantContext?: TenantContext;
      }>();
      const actor = ACTORS[req.headers['x-test-actor'] ?? ''];
      if (!actor) {
        throw new UnauthorizedException();
      }
      req.user = {
        id: actor.id,
        roles: [
          {
            name: 'Rol',
            permissions: actor.permissions.map((name) => ({ name })),
          },
        ],
        family: null,
      };
      req.tenantContext = actor.tenantContext;
      return true;
    },
  };

  beforeEach(async () => {
    auditLog = jest.fn().mockResolvedValue(undefined);
    service = {
      getState: jest.fn().mockResolvedValue(STATE),
      grantConsent: jest.fn().mockResolvedValue({
        state: STATE,
        consent: consentRow,
        changed: true,
        purgedEnrollments: 0,
      }),
      revokeOwnConsent: jest.fn().mockResolvedValue({
        state: STATE,
        consent: { ...consentRow, revokedAt: new Date(), revokeReason: 'self' },
        changed: true,
        purgedEnrollments: 3,
      }),
      enroll: jest.fn().mockResolvedValue({
        kind: 'enrolled',
        enrollment: enrollmentRow,
        state: STATE,
      }),
      deleteEnrollment: jest
        .fn()
        .mockResolvedValue({ enrollment: enrollmentRow, state: STATE }),
      readOwnImage: jest.fn().mockResolvedValue({
        stream: Readable.from([fakeJpeg(300)]),
        contentType: 'image/jpeg',
        contentLength: 300,
      }),
      listConsentedUsers: jest
        .fn()
        .mockResolvedValue({ items: [], total: 0, page: 1, limit: 25 }),
      revokeForAdmin: jest.fn().mockResolvedValue({
        userId: TARGET_USER,
        revoked: true,
        purgedEnrollments: 2,
        consent: {
          ...consentRow,
          userId: TARGET_USER,
          revokedAt: new Date('2026-12-10T14:00:00Z'),
          revokedById: 'admin-1',
          revokeReason: 'admin_on_request',
        },
        note: 'Lo pidió por correo',
      }),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [BiometricsController],
      providers: [
        { provide: BiometricsService, useValue: service },
        { provide: getRepositoryToken(User), useValue: {} },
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

  function call(
    method: 'get' | 'post' | 'delete',
    path: string,
    actor: string | null,
    body?: object,
  ) {
    let req = request(app.getHttpServer())[method](`/api/v1/biometrics${path}`);
    if (actor) {
      req = req.set('x-test-actor', actor);
    }
    return body ? req.send(body) : req;
  }

  function enrollRequest(
    actor: string | null,
    fields: { pose?: string; extra?: Record<string, string> } = {
      pose: 'front',
    },
    file: { content: Buffer; filename?: string; type?: string } | null = {
      content: fakeJpeg(800),
    },
  ) {
    let req = request(app.getHttpServer()).post(
      '/api/v1/biometrics/me/enrollments',
    );
    if (actor) req = req.set('x-test-actor', actor);
    if (fields.pose !== undefined) req = req.field('pose', fields.pose);
    for (const [key, value] of Object.entries(fields.extra ?? {})) {
      req = req.field(key, value);
    }
    if (file) {
      req = req.attach('file', file.content, {
        filename: file.filename ?? 'selfie.jpg',
        contentType: file.type ?? 'image/jpeg',
      });
    }
    return req;
  }

  const wait = () => new Promise((resolve) => setImmediate(resolve));

  describe('autenticación y permisos', () => {
    const OWN_ROUTES: Array<[string, string, object?]> = [
      ['get', '/me', undefined],
      ['post', '/me/consent', { textVersion: '1.0' }],
      ['delete', '/me/consent', undefined],
      ['delete', `/me/enrollments/${ENROLLMENT_ID}`, undefined],
      ['get', `/me/enrollments/${ENROLLMENT_ID}/image`, undefined],
    ];
    const ADMIN_ROUTES: Array<[string, string, object?]> = [
      ['get', '/users', undefined],
      ['delete', `/users/${TARGET_USER}/consent`, undefined],
    ];

    it.each([...OWN_ROUTES, ...ADMIN_ROUTES])(
      '%s %s sin sesión: 401 sin llegar al servicio',
      async (method, path, body) => {
        const response = await call(method as 'get', path, null, body);
        expect(response.status).toBe(401);
        expect(
          Object.values(service).every((fn) => fn.mock.calls.length === 0),
        ).toBe(true);
      },
    );

    it.each(OWN_ROUTES)(
      'ruta propia %s %s: sin biometrics.manage-own (Conserje o solo-administrador) responde 403',
      async (method, path, body) => {
        for (const actor of ['conserje', 'adminOnly']) {
          const response = await call(method as 'get', path, actor, body);
          expect(response.status).toBe(403);
        }
        expect(
          Object.values(service).every((fn) => fn.mock.calls.length === 0),
        ).toBe(true);
      },
    );

    it('enrolar: sin el permiso propio responde 403 y nunca llama al servicio', async () => {
      const response = await enrollRequest('conserje');
      expect(response.status).toBe(403);
      expect(service.enroll).not.toHaveBeenCalled();
    });

    it.each(ADMIN_ROUTES)(
      'ruta de administración %s %s: un Residente (solo manage-own) responde 403',
      async (method, path) => {
        const response = await call(method as 'get', path, 'resident');
        expect(response.status).toBe(403);
        expect(service.listConsentedUsers).not.toHaveBeenCalled();
        expect(service.revokeForAdmin).not.toHaveBeenCalled();
      },
    );

    it('el Administrador puede ambas familias de rutas', async () => {
      expect((await call('get', '/me', 'admin')).status).toBe(200);
      expect((await call('get', '/users', 'admin')).status).toBe(200);
    });
  });

  describe('rutas propias (me): el usuario y el condominio salen de la sesión', () => {
    it('GET /me responde el estado con el actor de la sesión', async () => {
      const response = await call('get', '/me', 'resident');

      expect(response.status).toBe(200);
      expect(response.body).toEqual(STATE);
      expect(service.getState).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'resident-1',
          organizationId: ORG_A,
        }),
      );
    });

    it('un residente de otro condominio entra con SU condominio (nunca el de otro)', async () => {
      await call('get', '/me', 'otherOrg');
      expect(service.getState).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'resident-9',
          organizationId: ORG_B,
        }),
      );
    });

    it('POST /me/consent: 201 con el estado; el body solo trae textVersion y adultDeclared', async () => {
      const response = await call('post', '/me/consent', 'resident', {
        textVersion: '1.0',
        adultDeclared: true,
      });

      expect(response.status).toBe(201);
      expect(response.body).toEqual(STATE);
      expect(service.grantConsent).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'resident-1' }),
        { textVersion: '1.0', adultDeclared: true },
        { ip: expect.any(String) as string, userAgent: null },
      );
    });

    it.each([
      ['sin textVersion', {}],
      ['textVersion vacío', { textVersion: '' }],
      ['textVersion largo', { textVersion: 'x'.repeat(17) }],
      ['textVersion numérico', { textVersion: 1 }],
      ['adultDeclared como texto', { textVersion: '1.0', adultDeclared: 'si' }],
      [
        'userId en el body (no se acepta)',
        { textVersion: '1.0', userId: TARGET_USER },
      ],
      [
        'organizationId en el body (no se acepta)',
        { textVersion: '1.0', organizationId: ORG_B },
      ],
    ])(
      'POST /me/consent %s: 400 sin llegar al servicio',
      async (_name, body) => {
        const response = await call('post', '/me/consent', 'resident', body);
        expect(response.status).toBe(400);
        expect(service.grantConsent).not.toHaveBeenCalled();
      },
    );

    it('POST /me/consent pasa la IP y el user-agent de la request como evidencia', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/biometrics/me/consent')
        .set('x-test-actor', 'resident')
        .set('user-agent', 'Jest/1.0')
        .send({ textVersion: '1.0', adultDeclared: true });
      expect(service.grantConsent).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        { ip: expect.any(String) as string, userAgent: 'Jest/1.0' },
      );
    });

    it('DELETE /me/consent: 200 con el estado', async () => {
      const response = await call('delete', '/me/consent', 'resident');
      expect(response.status).toBe(200);
      expect(response.body).toEqual(STATE);
    });

    it('DELETE /me/enrollments/:id exige un UUID y pasa el id al servicio', async () => {
      expect(
        (await call('delete', '/me/enrollments/no-es-uuid', 'resident')).status,
      ).toBe(400);
      expect(
        (await call('delete', `/me/enrollments/${ENROLLMENT_ID}`, 'resident'))
          .status,
      ).toBe(200);
      expect(service.deleteEnrollment).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'resident-1' }),
        ENROLLMENT_ID,
      );
    });

    it('DELETE de la pose de otra persona u otro condominio: 404 (lo decide el servicio)', async () => {
      service.deleteEnrollment.mockRejectedValue(
        new NotFoundException('Registro no encontrado'),
      );
      expect(
        (await call('delete', `/me/enrollments/${ENROLLMENT_ID}`, 'otherOrg'))
          .status,
      ).toBe(404);
    });
  });

  describe('POST /me/enrollments (multipart)', () => {
    it('201 con la pose registrada y el estado; sin vector ni clave en la respuesta', async () => {
      const response = await enrollRequest('resident');

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        accepted: true,
        enrollment: {
          id: ENROLLMENT_ID,
          pose: 'front',
          quality: 0.93,
          createdAt: '2026-12-10T12:30:00.000Z',
        },
        state: STATE,
      });
      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain('embedding');
      expect(serialized).not.toContain('photoKey');
      expect(serialized).not.toContain('clave-secreta');
      const [actor, file, pose] = (
        service.enroll.mock.calls as unknown[][]
      )[0] as [{ userId: string }, { buffer: Buffer; size: number }, string];
      expect(actor.userId).toBe('resident-1');
      expect(file.buffer.length).toBe(800);
      expect(pose).toBe('front');
    });

    it('un rechazo del análisis responde 422 { accepted:false, reason, detectedPose, yaw, pitch } y NO se audita', async () => {
      service.enroll.mockResolvedValue({
        kind: 'rejected',
        reason: 'blurry',
        detectedPose: 'left',
        yaw: 0.2517,
        pitch: null,
      });

      const response = await enrollRequest('resident');
      await wait();

      expect(response.status).toBe(422);
      expect(response.body).toEqual({
        accepted: false,
        reason: 'blurry',
        detectedPose: 'left',
        yaw: 0.2517,
        pitch: null,
      });
      expect(auditLog).not.toHaveBeenCalled();
    });

    it('un registro exitoso se audita como FACE_ENROLL con el actor y sin vector ni clave', async () => {
      await enrollRequest('resident');
      await wait();

      expect(auditLog).toHaveBeenCalledTimes(1);
      const entry = (auditLog.mock.calls as unknown[][])[0][0] as Record<
        string,
        unknown
      >;
      expect(entry).toMatchObject({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.FACE_ENROLL,
        userId: 'resident-1',
        organizationId: ORG_A,
        entityType: 'FaceEnrollment',
        entityId: ENROLLMENT_ID,
      });
      const serialized = JSON.stringify(entry);
      for (const forbidden of [
        'embedding',
        'photoKey',
        'clave-secreta',
        'vector-secreto',
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
      expect(entry.newValue).toMatchObject({ pose: 'front', quality: 0.93 });
    });

    it.each([
      ['pose inválida', { pose: 'back' }],
      ['sin pose', {}],
      ['campo extra', { pose: 'front', extra: { userId: TARGET_USER } }],
    ])('%s: 400 sin llegar al servicio', async (_name, fields) => {
      const response = await enrollRequest('resident', fields);
      expect(response.status).toBe(400);
      expect(service.enroll).not.toHaveBeenCalled();
    });

    describe('límites del multipart (con la función apagada también: se aplican antes del handler)', () => {
      it('muchos campos de texto: 400 y el servicio nunca se llama', async () => {
        const extra: Record<string, string> = {};
        for (let i = 0; i < 200; i++) extra[`campo${i}`] = 'x';
        const response = await enrollRequest('resident', {
          pose: 'front',
          extra,
        });
        expect(response.status).toBe(400);
        expect(service.enroll).not.toHaveBeenCalled();
      });

      it('un campo de texto enorme (1 MB): 400 sin inflar memoria y sin llegar al servicio', async () => {
        const response = await enrollRequest('resident', {
          pose: 'x'.repeat(1024 * 1024),
        });
        expect(response.status).toBe(400);
        expect(service.enroll).not.toHaveBeenCalled();
      });

      it('un segundo campo (aunque sea corto) y los nombres largos o anidados: 400', async () => {
        const extras: Array<Record<string, string>> = [
          { otro: '1' },
          { ['n'.repeat(64)]: '1' },
          { 'a[b][c]': '1' },
          { 'a[0]': '1' },
        ];
        for (const extra of extras) {
          const response = await enrollRequest('resident', {
            pose: 'front',
            extra,
          });
          expect(response.status).toBe(400);
        }
        expect(service.enroll).not.toHaveBeenCalled();
      });

      it('dos archivos: 400', async () => {
        const response = await enrollRequest('resident').attach(
          'file',
          fakeJpeg(300),
          'otra.jpg',
        );
        expect(response.status).toBe(400);
        expect(service.enroll).not.toHaveBeenCalled();
      });

      it('la subida normal (un archivo y la pose) sigue funcionando', async () => {
        const response = await enrollRequest('resident');
        expect(response.status).toBe(201);
      });

      it('clientYaw y clientPitch opcionales: llegan normalizados al servicio', async () => {
        const response = await enrollRequest('resident', {
          pose: 'front',
          extra: { clientYaw: '0.0412', clientPitch: '-0.31' },
        });
        expect(response.status).toBe(201);
        expect((service.enroll.mock.calls as unknown[][])[0][3]).toEqual({
          yaw: '0.0412',
          pitch: '-0.3100',
        });
      });

      it.each([
        ['vacíos', { clientYaw: '', clientPitch: '' }],
        ['no numéricos', { clientYaw: 'abc', clientPitch: 'NaN' }],
        ['fuera de rango', { clientYaw: '100', clientPitch: '-99.5' }],
        [
          'de más de 16 caracteres (pero dentro del tope del campo)',
          { clientYaw: '0.1234567890123456789', clientPitch: '1'.repeat(30) },
        ],
      ])(
        'clientYaw/clientPitch %s: se ignoran, nunca 400',
        async (_name, extra) => {
          const response = await enrollRequest('resident', {
            pose: 'front',
            extra,
          });
          expect(response.status).toBe(201);
          expect((service.enroll.mock.calls as unknown[][])[0][3]).toEqual({
            yaw: null,
            pitch: null,
          });
        },
      );

      it('sin los campos nuevos el servicio recibe ambos en null', async () => {
        await enrollRequest('resident');
        expect((service.enroll.mock.calls as unknown[][])[0][3]).toEqual({
          yaw: null,
          pitch: null,
        });
      });

      it('un tercer campo desconocido junto a los de calibración sigue dando 400', async () => {
        const response = await enrollRequest('resident', {
          pose: 'front',
          extra: { clientYaw: '0.1', clientPitch: '0.1', userId: TARGET_USER },
        });
        expect(response.status).toBe(400);
        expect(service.enroll).not.toHaveBeenCalled();
      });

      it('un valor de calibración enorme (1 MB) sigue dando 400 por el tope del campo', async () => {
        const response = await enrollRequest('resident', {
          pose: 'front',
          extra: { clientYaw: '1'.repeat(1024 * 1024) },
        });
        expect(response.status).toBe(400);
        expect(service.enroll).not.toHaveBeenCalled();
      });
    });

    it('un archivo de más de 2 MB: 400 (no 413) sin llegar al servicio', async () => {
      const response = await enrollRequest(
        'resident',
        { pose: 'front' },
        { content: fakeJpeg(2 * 1024 * 1024 + 10) },
      );
      expect(response.status).toBe(400);
      expect(service.enroll).not.toHaveBeenCalled();
    });

    it('sin archivo: el servicio decide (400) y se audita el intento fallido', async () => {
      service.enroll.mockRejectedValue(
        new BadRequestException('No se proporcionó una imagen'),
      );
      const response = await enrollRequest('resident', { pose: 'front' }, null);

      expect(response.status).toBe(400);
      expect((service.enroll.mock.calls as unknown[][])[0][1]).toBeUndefined();
    });

    it('un cuerpo JSON (no multipart): llega sin archivo y el servicio responde 400', async () => {
      service.enroll.mockRejectedValue(new BadRequestException('sin imagen'));
      const response = await call('post', '/me/enrollments', 'resident', {
        pose: 'front',
      });
      expect(response.status).toBe(400);
      expect((service.enroll.mock.calls as unknown[][])[0][1]).toBeUndefined();
    });

    it.each([
      [
        'FACE_UNAVAILABLE',
        new ServiceUnavailableException({
          code: 'FACE_UNAVAILABLE',
          message: 'x',
        }),
        503,
      ],
      [
        'CONSENT_REQUIRED',
        new ConflictException({ code: 'CONSENT_REQUIRED', message: 'x' }),
        409,
      ],
      [
        'FRONT_REQUIRED',
        new ConflictException({ code: 'FRONT_REQUIRED', message: 'x' }),
        409,
      ],
      ['FACE_BUSY', faceBusy(), 429],
      ['FACE_IN_PROGRESS', faceInProgress(), 429],
    ])(
      'el %s del servicio llega al cliente con su código',
      async (code, error, status) => {
        service.enroll.mockRejectedValue(error);

        const response = await enrollRequest('resident');

        expect(response.status).toBe(status);
        expect(response.body).toMatchObject({ code });
      },
    );

    it('rate limit: 30 subidas por 10 minutos por usuario; la 31 responde 429 y otro usuario sigue', async () => {
      for (let i = 0; i < 30; i++) {
        const ok = await enrollRequest('resident');
        expect(ok.status).toBe(201);
      }
      const limited = await enrollRequest('resident');
      expect(limited.status).toBe(429);
      expect((await enrollRequest('admin')).status).toBe(201);
    });
  });

  describe('auditoría del consentimiento y las poses', () => {
    it('dar el consentimiento: CONSENT_GRANT con el actor y la instantánea del consentimiento', async () => {
      await call('post', '/me/consent', 'resident', { textVersion: '1.0' });
      await wait();

      expect(auditLog).toHaveBeenCalledTimes(1);
      expect((auditLog.mock.calls as unknown[][])[0][0]).toMatchObject({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.CONSENT_GRANT,
        userId: 'resident-1',
        organizationId: ORG_A,
        entityType: 'BiometricConsent',
        entityId: CONSENT_ID,
        newValue: expect.objectContaining({
          textVersion: '1.0',
          userId: 'resident-1',
        }) as unknown,
      });
    });

    it('un consentimiento idempotente (sin cambios) no se audita', async () => {
      service.grantConsent.mockResolvedValue({
        state: STATE,
        consent: consentRow,
        changed: false,
        purgedEnrollments: 0,
      });

      expect(
        (await call('post', '/me/consent', 'resident', { textVersion: '1.0' }))
          .status,
      ).toBe(201);
      await wait();

      expect(auditLog).not.toHaveBeenCalled();
    });

    it('revocar: CONSENT_REVOKE con el actor, el motivo self y las poses purgadas', async () => {
      await call('delete', '/me/consent', 'resident');
      await wait();

      expect((auditLog.mock.calls as unknown[][])[0][0]).toMatchObject({
        action: AuditAction.CONSENT_REVOKE,
        module: AuditModule.BIOMETRICS,
        userId: 'resident-1',
        entityId: CONSENT_ID,
        newValue: expect.objectContaining({
          revokeReason: 'self',
          purgedEnrollments: 3,
        }) as unknown,
      });
    });

    it('revocar sin nada que revocar no deja rastro (idempotente)', async () => {
      service.revokeOwnConsent.mockResolvedValue({
        state: STATE,
        consent: null,
        changed: false,
        purgedEnrollments: 0,
      });

      expect((await call('delete', '/me/consent', 'resident')).status).toBe(
        200,
      );
      await wait();

      expect(auditLog).not.toHaveBeenCalled();
    });

    it('borrar una pose: FACE_DELETE con el id de la pose', async () => {
      await call('delete', `/me/enrollments/${ENROLLMENT_ID}`, 'resident');
      await wait();

      expect((auditLog.mock.calls as unknown[][])[0][0]).toMatchObject({
        action: AuditAction.FACE_DELETE,
        module: AuditModule.BIOMETRICS,
        entityType: 'FaceEnrollment',
        entityId: ENROLLMENT_ID,
        userId: 'resident-1',
      });
      expect(
        JSON.stringify((auditLog.mock.calls as unknown[][])[0][0]),
      ).not.toContain('clave-secreta');
    });
  });

  describe('GET /me/enrollments/:id/image', () => {
    it('devuelve el recorte sin caché, con rate limit, y la lectura queda auditada', async () => {
      const response = await call(
        'get',
        `/me/enrollments/${ENROLLMENT_ID}/image`,
        'resident',
      );
      await wait();

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('image/jpeg');
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(service.readOwnImage).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'resident-1' }),
        ENROLLMENT_ID,
      );
      expect((auditLog.mock.calls as unknown[][])[0][0]).toMatchObject({
        action: AuditAction.READ,
        module: AuditModule.BIOMETRICS,
        userId: 'resident-1',
        entityType: 'FaceEnrollment',
        entityId: ENROLLMENT_ID,
      });
    });

    it('ajeno, purgado o inexistente: 404', async () => {
      service.readOwnImage.mockResolvedValue(null);
      expect(
        (
          await call(
            'get',
            `/me/enrollments/${ENROLLMENT_ID}/image`,
            'resident',
          )
        ).status,
      ).toBe(404);
    });

    it('rate limit: 120 lecturas por minuto; la 121 responde 429', async () => {
      service.readOwnImage.mockImplementation(() =>
        Promise.resolve({
          stream: Readable.from([fakeJpeg(50)]),
          contentType: 'image/jpeg',
          contentLength: 50,
        }),
      );
      let last = 0;
      for (let i = 0; i < 121; i++) {
        last = (
          await call(
            'get',
            `/me/enrollments/${ENROLLMENT_ID}/image`,
            'resident',
          )
        ).status;
      }
      expect(last).toBe(429);
    });
  });

  describe('administración', () => {
    it('GET /users: lista paginada y el servicio recibe al actor y la query', async () => {
      const response = await call('get', '/users?page=2&limit=10', 'admin');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        items: [],
        total: 0,
        page: 1,
        limit: 25,
      });
      expect(service.listConsentedUsers).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1', organizationId: ORG_A }),
        { page: 2, limit: 10 },
      );
      // Listar queda registrado como lectura (sin la respuesta).
      await wait();
      expect(auditLog).toHaveBeenCalledTimes(1);
      const [entry] = auditLog.mock.calls[0] as [{ newValue?: unknown }];
      expect(entry).toMatchObject({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.READ,
        entityType: 'BiometricConsent',
        userId: 'admin-1',
      });
      expect(entry.newValue).toBeUndefined();
    });

    it.each([
      'page=0',
      'limit=0',
      'limit=101',
      'page=x',
      'search=ana',
      'status=1',
    ])('GET /users?%s: 400', async (query) => {
      const response = await call('get', `/users?${query}`, 'admin');
      expect(response.status).toBe(400);
      expect(service.listConsentedUsers).not.toHaveBeenCalled();
    });

    it('GET /users?userId=: llega al servicio en minúsculas', async () => {
      const response = await call(
        'get',
        `/users?userId=${TARGET_USER.toUpperCase()}`,
        'admin',
      );

      expect(response.status).toBe(200);
      expect(service.listConsentedUsers).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1' }),
        { userId: TARGET_USER.toLowerCase() },
      );
    });

    it.each(['userId=x', 'userId=', 'userId=1234'])(
      'GET /users?%s: 400 y no llega al servicio',
      async (query) => {
        const response = await call('get', `/users?${query}`, 'admin');
        expect(response.status).toBe(400);
        expect(service.listConsentedUsers).not.toHaveBeenCalled();
      },
    );

    it('DELETE /users/:userId/consent: revoca a pedido, 200 y auditoría con el actor administrador y la nota', async () => {
      const response = await call(
        'delete',
        `/users/${TARGET_USER}/consent`,
        'admin',
        { reason: 'Lo pidió por correo' },
      );
      await wait();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        userId: TARGET_USER,
        revoked: true,
        purgedEnrollments: 2,
      });
      expect(service.revokeForAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1', organizationId: ORG_A }),
        TARGET_USER,
        'Lo pidió por correo',
        undefined,
      );
      expect((auditLog.mock.calls as unknown[][])[0][0]).toMatchObject({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.CONSENT_REVOKE,
        userId: 'admin-1',
        organizationId: ORG_A,
        entityType: 'BiometricConsent',
        entityId: CONSENT_ID,
        newValue: expect.objectContaining({
          revokeReason: 'admin_on_request',
          revokedById: 'admin-1',
          purgedEnrollments: 2,
          note: 'Lo pidió por correo',
        }) as unknown,
      });
    });

    it('sin body también funciona; con motivo de más de 300 caracteres o campos extra: 400', async () => {
      expect(
        (await call('delete', `/users/${TARGET_USER}/consent`, 'admin')).status,
      ).toBe(200);
      expect(
        (
          await call('delete', `/users/${TARGET_USER}/consent`, 'admin', {
            reason: 'x'.repeat(301),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await call('delete', `/users/${TARGET_USER}/consent`, 'admin', {
            campoAjeno: 'x',
          })
        ).status,
      ).toBe(400);
      expect(
        (await call('delete', '/users/no-es-uuid/consent', 'admin')).status,
      ).toBe(400);
    });

    describe('organizationId del super-administrador (query o body, UUID)', () => {
      const path = `/users/${TARGET_USER}/consent`;

      it('por query: llega al servicio como cuarto argumento', async () => {
        const response = await call(
          'delete',
          `${path}?organizationId=${ORG_B}`,
          'superAdmin',
        );
        expect(response.status).toBe(200);
        expect(service.revokeForAdmin).toHaveBeenCalledWith(
          expect.objectContaining({ isSuperAdmin: true, organizationId: null }),
          TARGET_USER,
          undefined,
          ORG_B,
        );
      });

      it('por body: llega al servicio como cuarto argumento', async () => {
        const response = await call('delete', path, 'superAdmin', {
          reason: 'por escrito',
          organizationId: ORG_B,
        });
        expect(response.status).toBe(200);
        expect(service.revokeForAdmin).toHaveBeenCalledWith(
          expect.objectContaining({ isSuperAdmin: true }),
          TARGET_USER,
          'por escrito',
          ORG_B,
        );
      });

      it('query y body que coinciden (sin distinguir mayúsculas) pasan; si difieren: 400', async () => {
        expect(
          (
            await call(
              'delete',
              `${path}?organizationId=${ORG_B.toUpperCase()}`,
              'superAdmin',
              { organizationId: ORG_B },
            )
          ).status,
        ).toBe(200);
        service.revokeForAdmin.mockClear();
        expect(
          (
            await call(
              'delete',
              `${path}?organizationId=${ORG_A}`,
              'superAdmin',
              { organizationId: ORG_B },
            )
          ).status,
        ).toBe(400);
        expect(service.revokeForAdmin).not.toHaveBeenCalled();
      });

      it.each(['no-es-uuid', '123', ''])(
        'organizationId=%p no es un UUID: 400 y no se llama al servicio',
        async (value) => {
          const response = await call(
            'delete',
            `${path}?organizationId=${value}`,
            'superAdmin',
          );
          expect(response.status).toBe(400);
          expect(service.revokeForAdmin).not.toHaveBeenCalled();
        },
      );

      it('el administrador de condominio puede mandarlo: el servicio lo ignora y usa el de la sesión', async () => {
        const response = await call(
          'delete',
          `${path}?organizationId=${ORG_B}`,
          'admin',
        );
        expect(response.status).toBe(200);
        expect(service.revokeForAdmin).toHaveBeenCalledWith(
          expect.objectContaining({ organizationId: ORG_A }),
          TARGET_USER,
          undefined,
          ORG_B,
        );
      });
    });

    it('una persona de otro condominio: 404 (lo decide el servicio) y no se audita como éxito', async () => {
      service.revokeForAdmin.mockRejectedValue(
        new NotFoundException('La persona no tiene biometría registrada'),
      );

      const response = await call(
        'delete',
        `/users/${TARGET_USER}/consent`,
        'admin',
      );
      await wait();

      expect(response.status).toBe(404);
      const actions = (auditLog.mock.calls as unknown[][]).map(
        (call) => (call[0] as { description?: string }).description ?? '',
      );
      expect(
        actions.every((description) => description.includes('FAILED')),
      ).toBe(true);
    });

    it('idempotente: ya revocado responde 200 y no deja rastro', async () => {
      service.revokeForAdmin.mockResolvedValue({
        userId: TARGET_USER,
        revoked: false,
        purgedEnrollments: 0,
        consent: null,
        note: null,
      });

      const response = await call(
        'delete',
        `/users/${TARGET_USER}/consent`,
        'admin',
      );
      await wait();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        userId: TARGET_USER,
        revoked: false,
        purgedEnrollments: 0,
      });
      expect(auditLog).not.toHaveBeenCalled();
    });
  });

  describe('orden de rutas', () => {
    it('/users y /me no se pisan con las rutas con parámetro', async () => {
      await call('get', '/users', 'admin');
      await call('get', '/me', 'resident');

      expect(service.listConsentedUsers).toHaveBeenCalledTimes(1);
      expect(service.getState).toHaveBeenCalledTimes(1);
      expect(service.readOwnImage).not.toHaveBeenCalled();
      expect(service.deleteEnrollment).not.toHaveBeenCalled();
    });

    it('/me/enrollments/:id/image y /me/enrollments/:id son rutas distintas', async () => {
      await call('get', `/me/enrollments/${ENROLLMENT_ID}/image`, 'resident');
      expect(service.readOwnImage).toHaveBeenCalledTimes(1);
      expect(service.deleteEnrollment).not.toHaveBeenCalled();
    });
  });
});
