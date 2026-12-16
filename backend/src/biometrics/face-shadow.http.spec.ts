/* eslint-disable @typescript-eslint/no-unsafe-member-access -- los dobles de jest.fn() devuelven any en mock.calls */
import { Readable } from 'node:stream';
import {
  type ExecutionContext,
  type INestApplication,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { AuditInterceptor } from '../audit/interceptors/audit.interceptor';
import { AuthGuard } from '../auth/auth.guard';
import { ServiceApiKeyGuard } from '../auth/guards/service-api-key.guard';
import { CamerasController } from '../cameras/cameras.controller';
import { CameraStatusService } from '../cameras/camera-status.service';
import { CamerasService } from '../cameras/cameras.service';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { User } from '../users/entities/user.entity';
import { FaceGalleryController } from './face-gallery.controller';
import { FaceGalleryService } from './face-gallery.service';
import { FaceReviewController } from './face-review.controller';
import { FaceReviewService } from './face-review.service';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const PASSAGE = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';
const PERSON = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const CAMERA = '11111111-2222-4333-8444-555555555555';

interface TestActor {
  id: string;
  permissions: string[];
  tenantContext: TenantContext;
}

const inOrg = (organizationId: string | null): TenantContext => ({
  organizationId,
  isSuperAdmin: organizationId === null,
});

const ACTORS: Record<string, TestActor> = {
  admin: {
    id: 'admin-1',
    permissions: [
      'biometrics.manage',
      'biometrics.review',
      'cameras.enable-ia',
    ],
    tenantContext: inOrg(ORG_A),
  },
  // Administra el consentimiento pero NO revisa.
  manager: {
    id: 'manager-1',
    permissions: ['biometrics.manage', 'cameras.enable-ia'],
    tenantContext: inOrg(ORG_A),
  },
  // Puede cambiar el análisis de cámaras, pero no administra biometría.
  cameraOnly: {
    id: 'camera-1',
    permissions: ['cameras.enable-ia'],
    tenantContext: inOrg(ORG_A),
  },
  conserje: {
    id: 'conserje-1',
    permissions: ['detections.read', 'condominium.view-all', 'visits.read'],
    tenantContext: inOrg(ORG_A),
  },
  resident: {
    id: 'resident-1',
    permissions: ['biometrics.manage-own', 'detections.read'],
    tenantContext: inOrg(ORG_A),
  },
  superAdmin: {
    id: 'super-1',
    permissions: ['biometrics.review'],
    tenantContext: inOrg(null),
  },
};

const REVIEW_ITEM = {
  passageId: PASSAGE,
  cameraId: CAMERA,
  cameraName: 'Acceso',
  direction: 'entry',
  crossedAt: '2026-12-10T12:00:00.000Z',
  hasFace: true,
  hasSnapshot: true,
  identification: {
    matched: { id: PERSON, name: 'Ana' },
    score: 0.6,
    margin: 0.2,
    votes: 5,
    frames: 7,
    reason: 'identified',
    proposalHidden: false,
    model: 'm',
    threshold: 0.4,
    minMargin: 0.05,
    createdAt: '2026-12-10T12:00:01.000Z',
  },
  review: null,
};

/**
 * Revisión de la identificación en sombra, galería del worker y el nivel
 * `shadow` de la cámara, por HTTP con los guards de autorización, el
 * `ValidationPipe` de `main.ts`, el throttler y la auditoría REALES.
 */
describe('Identificación facial en sombra por HTTP', () => {
  let app: INestApplication<App>;
  let auditLog: jest.Mock;
  let review: Record<
    | 'listPassages'
    | 'reviewPassage'
    | 'metrics'
    | 'duplicates'
    | 'people'
    | 'proposal'
    | 'shotImage'
    | 'listCameraVectors'
    | 'retractCameraVectors',
    jest.Mock
  >;
  let gallery: { getGallery: jest.Mock };
  let cameraRepo: { save: jest.Mock };
  let camera: { id: string; name: string; guardianFaceMode: string };
  let faceFlag: string | undefined;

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

  /** Guard de la llave de servicio: `x-test-key: org` simula la llave de ese condominio. */
  const fakeServiceKeyGuard = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        serviceKey?: unknown;
      }>();
      const key = req.headers['x-test-key'];
      if (!key) {
        throw new UnauthorizedException();
      }
      const faceGallery = req.headers['x-test-no-gallery'] === undefined;
      req.serviceKey =
        key === 'orphan'
          ? {
              keyId: 'k',
              organizationId: undefined,
              ownerUserId: 'o',
              faceGallery,
            }
          : { keyId: 'k', organizationId: key, ownerUserId: 'o', faceGallery };
      return true;
    },
  };

  beforeEach(async () => {
    auditLog = jest.fn().mockResolvedValue(undefined);
    review = {
      listPassages: jest.fn().mockResolvedValue({
        items: [REVIEW_ITEM],
        total: 1,
        page: 1,
        limit: 25,
        pendingCount: 4,
      }),
      people: jest.fn().mockResolvedValue({ items: [] }),
      listCameraVectors: jest.fn().mockResolvedValue({
        organizationId: ORG_A,
        items: [
          {
            id: 'a0000000-0000-4000-8000-000000000001',
            createdAt: new Date('2026-12-10T12:00:00Z'),
            quality: 0.8,
            sourcePassageId: PASSAGE,
          },
        ],
      }),
      retractCameraVectors: jest
        .fn()
        .mockResolvedValue({ organizationId: ORG_A, removed: 2 }),
      shotImage: jest.fn().mockResolvedValue({
        organizationId: ORG_A,
        image: {
          stream: Readable.from([Buffer.from([0xff, 0xd8, 0xff, 0xd9])]),
          contentType: 'image/jpeg',
          contentLength: 4,
        },
      }),
      proposal: jest.fn().mockResolvedValue({
        organizationId: ORG_A,
        proposal: {
          passageId: PASSAGE,
          matched: { id: PERSON, name: 'Ana' },
          score: 0.6,
          margin: 0.2,
          votes: 5,
          frames: 7,
          reason: 'identified',
          proposalSeenAt: '2026-12-10T12:05:00.000Z',
        },
      }),
      reviewPassage: jest.fn().mockResolvedValue({
        item: REVIEW_ITEM,
        changed: true,
        audit: {
          organizationId: ORG_A,
          identificationPassageId: PASSAGE,
          previousOutcome: null,
          outcome: 'confirmed',
        },
      }),
      metrics: jest.fn().mockResolvedValue({ totals: {} }),
      duplicates: jest.fn().mockResolvedValue({ items: [] }),
    };
    gallery = {
      getGallery: jest
        .fn()
        .mockResolvedValue({ version: 'v', model: 'm', people: [] }),
    };
    camera = { id: CAMERA, name: 'Acceso', guardianFaceMode: 'off' };
    faceFlag = 'true';
    cameraRepo = { save: jest.fn((c: unknown) => Promise.resolve(c)) };

    // Servicio de cámaras: el `updateGuardianFace` REAL sobre dobles mínimos.
    const camerasService = {
      loadScopedOrFail: jest.fn(() => Promise.resolve(camera)),
      cameraRepository: cameraRepo,
      logger: { log: jest.fn(), error: jest.fn() },
      config: { get: () => faceFlag },
      findOne: jest.fn(() => Promise.resolve(camera)),
    };
    const updateGuardianFace = (
      faceMode: string,
      actor: unknown,
    ): Promise<unknown> =>
      (
        CamerasService.prototype.updateGuardianFace as unknown as (
          this: typeof camerasService,
          id: string,
          mode: string,
          actor: unknown,
        ) => Promise<unknown>
      ).call(camerasService, CAMERA, faceMode, actor) as Promise<unknown>;
    (camerasService as Record<string, unknown>).updateGuardianFace = (
      _id: string,
      faceMode: string,
      actor: unknown,
    ) => updateGuardianFace(faceMode, actor);

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [
        FaceReviewController,
        FaceGalleryController,
        CamerasController,
      ],
      providers: [
        { provide: FaceReviewService, useValue: review },
        { provide: FaceGalleryService, useValue: gallery },
        { provide: CamerasService, useValue: camerasService },
        { provide: CameraStatusService, useValue: { invalidate: jest.fn() } },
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
      .overrideGuard(ServiceApiKeyGuard)
      .useValue(fakeServiceKeyGuard)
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

  const as = (
    method: 'get' | 'put' | 'patch' | 'delete',
    path: string,
    actor: string | null,
    body?: object,
  ) => {
    let req = request(app.getHttpServer())[method](`/api/v1${path}`);
    if (actor) req = req.set('x-test-actor', actor);
    return body ? req.send(body) : req;
  };

  const wait = () => new Promise((resolve) => setImmediate(resolve));

  describe('revisión: permiso biometrics.review (solo Administrador)', () => {
    const ROUTES: Array<['get' | 'put' | 'delete', string, object?]> = [
      ['get', '/biometrics/review/passages', undefined],
      ['get', '/biometrics/review/metrics', undefined],
      ['get', '/biometrics/review/duplicates', undefined],
      ['get', '/biometrics/review/people?search=ana', undefined],
      ['get', `/biometrics/review/passages/${PASSAGE}/proposal`, undefined],
      ['get', `/biometrics/review/passages/${PASSAGE}/shots/0`, undefined],
      ['get', `/biometrics/review/people/${PERSON}/camera-vectors`, undefined],
      [
        'delete',
        `/biometrics/review/people/${PERSON}/camera-vectors`,
        undefined,
      ],
      [
        'delete',
        `/biometrics/review/people/${PERSON}/camera-vectors/${PASSAGE}`,
        undefined,
      ],
      ['put', `/biometrics/review/passages/${PASSAGE}`, { outcome: 'unknown' }],
    ];

    it.each(ROUTES)(
      '%s %s sin sesión: 401 y no llega al servicio',
      async (method, path, body) => {
        await as(method, path, null, body).expect(401);

        expect(
          Object.values(review).every((fn) => fn.mock.calls.length === 0),
        ).toBe(true);
      },
    );

    it.each(['conserje', 'resident', 'manager', 'cameraOnly'])(
      '%s NO accede a ninguna ruta de revisión: 403 y no llega al servicio',
      async (actor) => {
        for (const [method, path, body] of ROUTES) {
          await as(method, path, actor, body).expect(403);
        }

        expect(
          Object.values(review).every((fn) => fn.mock.calls.length === 0),
        ).toBe(true);
      },
    );

    it('el Administrador lee la lista, las métricas y los duplicados', async () => {
      const list = await as(
        'get',
        '/biometrics/review/passages?reviewed=false&reason=low_score&limit=10',
        'admin',
      ).expect(200);
      await as(
        'get',
        '/biometrics/review/metrics?from=2026-12-01T00:00:00.000Z',
        'admin',
      ).expect(200);
      await as(
        'get',
        '/biometrics/review/duplicates?minSimilarity=0.6',
        'admin',
      ).expect(200);

      expect(list.body).toEqual({
        items: [REVIEW_ITEM],
        total: 1,
        page: 1,
        limit: 25,
        pendingCount: 4,
      });
      expect(review.listPassages.mock.calls[0][1]).toMatchObject({
        reviewed: false,
        reason: 'low_score',
        limit: 10,
      });
      expect(review.duplicates.mock.calls[0][1]).toMatchObject({
        minSimilarity: 0.6,
      });
    });

    it('pasa el actor de la sesión al servicio (el condominio sale de la sesión, no del cliente)', async () => {
      await as(
        'get',
        '/biometrics/review/passages?organizationId=' + ORG_B,
        'admin',
      ).expect(200);

      const actor = review.listPassages.mock.calls[0][0] as {
        organizationId: string;
      };
      expect(actor.organizationId).toBe(ORG_A);
    });

    it('el super-administrador pasa organizationId explícito', async () => {
      await as(
        'get',
        '/biometrics/review/metrics?organizationId=' + ORG_B,
        'superAdmin',
      ).expect(200);

      expect(review.metrics.mock.calls[0][1]).toMatchObject({
        organizationId: ORG_B,
      });
    });

    it.each([
      ['reviewed inválido', '/biometrics/review/passages?reviewed=quizas'],
      ['reason desconocido', '/biometrics/review/passages?reason=otro'],
      ['from sin hora', '/biometrics/review/passages?from=2026-12-01'],
      ['limit 101', '/biometrics/review/passages?limit=101'],
      ['organizationId no UUID', '/biometrics/review/metrics?organizationId=x'],
      [
        'minSimilarity fuera de 0..1',
        '/biometrics/review/duplicates?minSimilarity=2',
      ],
      ['clave desconocida', '/biometrics/review/passages?foo=1'],
      ['cameraId no UUID', '/biometrics/review/passages?cameraId=x'],
    ])('400 con %s', async (_n, path) => {
      await as('get', path, 'admin').expect(400);

      expect(review.listPassages).not.toHaveBeenCalled();
    });

    it('las lecturas se auditan como READ (BIOMETRICS) sin la respuesta', async () => {
      await as('get', '/biometrics/review/passages', 'admin').expect(200);
      await wait();

      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          module: AuditModule.BIOMETRICS,
          action: AuditAction.READ,
          entityType: 'FaceIdentification',
          userId: 'admin-1',
        }),
      );
      expect(JSON.stringify(auditLog.mock.calls)).not.toContain('Ana');
    });
  });

  describe('revisión a ciegas y búsqueda de personas', () => {
    it('cameraId se pasa al servicio', async () => {
      await as(
        'get',
        `/biometrics/review/passages?cameraId=${CAMERA}`,
        'admin',
      ).expect(200);

      expect(review.listPassages.mock.calls[0][1]).toMatchObject({
        cameraId: CAMERA,
      });
    });

    it('metrics?blind=true llega como booleano; un valor que no es true/false: 400', async () => {
      await as('get', '/biometrics/review/metrics?blind=true', 'admin').expect(
        200,
      );
      await as('get', '/biometrics/review/metrics?blind=false', 'admin').expect(
        200,
      );
      await as('get', '/biometrics/review/metrics?blind=si', 'admin').expect(
        400,
      );

      expect(
        review.metrics.mock.calls.map(
          (c) => (c[1] as { blind: boolean }).blind,
        ),
      ).toEqual([true, false]);
    });

    it('GET people: pasa search (recortado) y limit numérico, con el actor de la sesión', async () => {
      await as(
        'get',
        '/biometrics/review/people?search=%20Ana%20&limit=5',
        'admin',
      ).expect(200);

      expect(review.people.mock.calls[0][1]).toMatchObject({
        search: 'Ana',
        limit: 5,
      });
      expect(
        (review.people.mock.calls[0][0] as { organizationId: string })
          .organizationId,
      ).toBe(ORG_A);
    });

    it('GET people: el super-administrador pasa organizationId', async () => {
      await as(
        'get',
        `/biometrics/review/people?search=ana&organizationId=${ORG_B}`,
        'superAdmin',
      ).expect(200);

      expect(review.people.mock.calls[0][1]).toMatchObject({
        organizationId: ORG_B,
      });
    });

    it.each([
      ['limit 0', '?search=ana&limit=0'],
      ['limit 21', '?search=ana&limit=21'],
      ['limit decimal', '?search=ana&limit=1.5'],
      ['search de 81 caracteres', `?search=${'a'.repeat(81)}`],
      ['search repetido', '?search=a&search=b'],
      ['clave desconocida', '?search=ana&foo=1'],
      ['organizationId no UUID', '?search=ana&organizationId=x'],
    ])('GET people: 400 con %s', async (_n, query) => {
      await as('get', `/biometrics/review/people${query}`, 'admin').expect(400);

      expect(review.people).not.toHaveBeenCalled();
    });

    it('GET people: la auditoría es READ y NO guarda el término buscado (ni en la ruta)', async () => {
      await as(
        'get',
        '/biometrics/review/people?search=Maria%20Gonzalez',
        'admin',
      ).expect(200);
      await wait();

      expect(auditLog).toHaveBeenCalledTimes(1);
      const entry = auditLog.mock.calls[0][0] as {
        action: AuditAction;
        metadata: { endpoint: string };
      };
      expect(entry.action).toBe(AuditAction.READ);
      expect(entry.metadata.endpoint).toBe('/api/v1/biometrics/review/people');
      expect(JSON.stringify(entry)).not.toMatch(/Maria|Gonzalez|search/i);
    });

    it('GET people: la auditoría guarda la longitud del término y cuántos resultados hubo, nunca el término', async () => {
      review.people.mockResolvedValueOnce({
        items: [
          { userId: PERSON, name: 'Ana' },
          { userId: 'x', name: 'Bea' },
        ],
      });
      await as(
        'get',
        '/biometrics/review/people?search=%20Maria%20Gonzalez%20',
        'admin',
      ).expect(200);
      await wait();

      const entry = auditLog.mock.calls[0][0] as { newValue?: unknown };
      expect(entry.newValue).toEqual({ termLength: 14, resultCount: 2 });
      expect(JSON.stringify(entry)).not.toMatch(/Maria|Gonzalez/i);
    });

    it('GET proposal: devuelve la propuesta, audita READ con solo { passageId } y sin la identidad', async () => {
      const res = await as(
        'get',
        `/biometrics/review/passages/${PASSAGE}/proposal`,
        'admin',
      ).expect(200);
      await wait();

      expect(res.body).toEqual({
        passageId: PASSAGE,
        matched: { id: PERSON, name: 'Ana' },
        score: 0.6,
        margin: 0.2,
        votes: 5,
        frames: 7,
        reason: 'identified',
        proposalSeenAt: '2026-12-10T12:05:00.000Z',
      });
      expect(review.proposal).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1' }),
        PASSAGE,
        undefined,
      );
      const entry = auditLog.mock.calls[0][0] as Record<string, unknown>;
      expect(entry).toMatchObject({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.READ,
        entityType: 'FaceIdentification',
        entityId: PASSAGE,
        organizationId: ORG_A,
        newValue: { passageId: PASSAGE },
      });
      expect(JSON.stringify(entry)).not.toContain(PERSON);
      expect(JSON.stringify(entry)).not.toContain('Ana');
    });

    it('GET proposal: passageId que no es UUID: 400; paso ajeno (servicio 404): 404', async () => {
      await as(
        'get',
        '/biometrics/review/passages/xyz/proposal',
        'admin',
      ).expect(400);
      review.proposal.mockRejectedValue(new NotFoundException());
      await as(
        'get',
        `/biometrics/review/passages/${PASSAGE}/proposal`,
        'admin',
      ).expect(404);
    });

    it('GET shots/:position: sirve el recorte (image/jpeg, no-store) y audita READ con { passageId, position } sin imagen ni clave', async () => {
      const res = await as(
        'get',
        `/biometrics/review/passages/${PASSAGE}/shots/2`,
        'admin',
      ).expect(200);
      await wait();

      expect(res.headers['content-type']).toContain('image/jpeg');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(review.shotImage).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1' }),
        PASSAGE,
        2,
        undefined,
      );
      const entry = auditLog.mock.calls[0][0] as Record<string, unknown>;
      expect(entry).toMatchObject({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.READ,
        entityType: 'FaceIdentification',
        entityId: PASSAGE,
        organizationId: ORG_A,
        newValue: { passageId: PASSAGE, position: 2 },
      });
      expect(JSON.stringify(entry)).not.toMatch(/-shot|\.jpg|jpeg/i);
    });

    it.each(['5', '-1', 'x', '1.5'])(
      'GET shots/%s: posición fuera de 0..4 o no entera: 400 sin llegar al servicio',
      async (position) => {
        await as(
          'get',
          `/biometrics/review/passages/${PASSAGE}/shots/${position}`,
          'admin',
        ).expect(400);

        expect(review.shotImage).not.toHaveBeenCalled();
      },
    );

    it('GET camera-vectors: lista sin vectores ni imágenes y audita READ con solo el conteo', async () => {
      const res = await as(
        'get',
        `/biometrics/review/people/${PERSON}/camera-vectors`,
        'admin',
      ).expect(200);
      await wait();

      expect(res.body.items).toHaveLength(1);
      expect(JSON.stringify(res.body)).not.toMatch(/embedding|photoKey/i);
      expect(auditLog.mock.calls[0][0]).toMatchObject({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.READ,
        entityType: 'FaceEnrollment',
        entityId: PERSON,
        organizationId: ORG_A,
        newValue: { resultCount: 1 },
      });
    });

    it('DELETE camera-vectors: retira todos (condominio de la sesión) y audita FACE_CAMERA_RETRACT con solo el conteo', async () => {
      const res = await as(
        'delete',
        `/biometrics/review/people/${PERSON}/camera-vectors`,
        'admin',
      ).expect(200);
      await wait();

      expect(res.body).toEqual({ removed: 2 });
      expect(review.retractCameraVectors).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1' }),
        PERSON,
        null,
        undefined,
      );
      expect(auditLog.mock.calls[0][0]).toMatchObject({
        action: AuditAction.FACE_CAMERA_RETRACT,
        entityType: 'FaceEnrollment',
        entityId: PERSON,
        newValue: { removed: 2, scope: 'all' },
      });
    });

    it('DELETE camera-vectors/:id: retira uno; 404 si no existe; ids que no son UUID: 400', async () => {
      await as(
        'delete',
        `/biometrics/review/people/${PERSON}/camera-vectors/${PASSAGE}`,
        'admin',
      ).expect(200);
      expect(review.retractCameraVectors).toHaveBeenCalledWith(
        expect.anything(),
        PERSON,
        PASSAGE,
        undefined,
      );

      review.retractCameraVectors.mockRejectedValue(new NotFoundException());
      await as(
        'delete',
        `/biometrics/review/people/${PERSON}/camera-vectors/${PASSAGE}`,
        'admin',
      ).expect(404);
      await as(
        'delete',
        `/biometrics/review/people/xyz/camera-vectors`,
        'admin',
      ).expect(400);
    });

    it('GET shots: sin recorte (o paso ajeno) responde 404 con el mismo mensaje', async () => {
      review.shotImage.mockResolvedValue({
        organizationId: ORG_A,
        image: null,
      });

      const res = await as(
        'get',
        `/biometrics/review/passages/${PASSAGE}/shots/0`,
        'admin',
      ).expect(404);

      expect(JSON.stringify(res.body)).toContain('Recorte no encontrado');
    });

    it('PUT: el cliente NO puede mandar proposalSeen (400 por propiedad desconocida)', async () => {
      await as('put', `/biometrics/review/passages/${PASSAGE}`, 'admin', {
        outcome: 'unknown',
        proposalSeen: false,
      }).expect(400);

      expect(review.reviewPassage).not.toHaveBeenCalled();
    });
  });

  describe('PUT /biometrics/review/passages/:passageId', () => {
    it('confirma a una persona: devuelve el paso y audita FACE_IDENTIFICATION_REVIEW sin datos de imagen', async () => {
      const res = await as(
        'put',
        `/biometrics/review/passages/${PASSAGE}`,
        'admin',
        {
          outcome: 'confirmed',
          userId: PERSON,
        },
      ).expect(200);
      await wait();

      expect(res.body).toEqual(REVIEW_ITEM);
      expect(review.reviewPassage).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1' }),
        PASSAGE,
        { outcome: 'confirmed', userId: PERSON },
        undefined,
      );
      const entry = auditLog.mock.calls
        .map((call) => call[0] as Record<string, unknown>)
        .find((c) => c.action === AuditAction.FACE_IDENTIFICATION_REVIEW);
      expect(entry).toMatchObject({
        module: AuditModule.BIOMETRICS,
        entityType: 'FaceIdentification',
        entityId: PASSAGE,
        userId: 'admin-1',
        newValue: {
          passageId: PASSAGE,
          previousOutcome: null,
          outcome: 'confirmed',
        },
      });
      // La auditoría NO guarda a la persona confirmada (ni en oldValue ni en newValue).
      expect(JSON.stringify(entry)).not.toContain(PERSON);
      expect(entry?.oldValue).toBeUndefined();
      expect(JSON.stringify(entry)).not.toMatch(/photo|embedding|jpeg|score/i);
    });

    it.each([
      ['outcome desconocido', { outcome: 'quizas' }],
      ['sin outcome', {}],
      ['userId que no es UUID', { outcome: 'confirmed', userId: 'ana' }],
      ['userId null', { outcome: 'confirmed', userId: null }],
      ['clave desconocida', { outcome: 'unknown', extra: 1 }],
    ])('400 con %s', async (_n, body) => {
      await as(
        'put',
        `/biometrics/review/passages/${PASSAGE}`,
        'admin',
        body,
      ).expect(400);

      expect(review.reviewPassage).not.toHaveBeenCalled();
    });

    it('un passageId que no es UUID: 400', async () => {
      await as('put', '/biometrics/review/passages/xyz', 'admin', {
        outcome: 'unknown',
      }).expect(400);
    });
  });

  describe('GET /workers/face-gallery (llave de servicio)', () => {
    const gal = (query: string, key: string | null, withGallery = true) => {
      let req = request(app.getHttpServer()).get(
        `/api/v1/workers/face-gallery${query}`,
      );
      if (key) req = req.set('x-test-key', key);
      if (!withGallery) req = req.set('x-test-no-gallery', '1');
      return req;
    };

    it('sin llave: 401', async () => {
      await gal('?model=m', null).expect(401);

      expect(gallery.getGallery).not.toHaveBeenCalled();
    });

    it('llave sin condominio: 403', async () => {
      await gal('?model=m', 'orphan').expect(403);

      expect(gallery.getGallery).not.toHaveBeenCalled();
    });

    it('un humano con sesión NO es una llave: no hay camino por la sesión', async () => {
      await as('get', '/workers/face-gallery?model=m', 'admin').expect(401);
    });

    it('con llave: usa el condominio de la LLAVE, responde la galería y va Cache-Control: no-store', async () => {
      const res = await gal(`?model=m&version=${'a'.repeat(64)}`, ORG_A).expect(
        200,
      );

      expect(res.body).toEqual({ version: 'v', model: 'm', people: [] });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(gallery.getGallery).toHaveBeenCalledWith(
        ORG_A,
        'm',
        'a'.repeat(64),
      );
    });

    it.each([
      ['sin model', ''],
      ['model vacío', '?model='],
      ['model de 65 caracteres', `?model=${'m'.repeat(65)}`],
      ['version de 65 caracteres', `?model=m&version=${'v'.repeat(65)}`],
      ['clave desconocida', '?model=m&organizationId=x'],
    ])('400 con %s', async (_n, query) => {
      await gal(query, ORG_A).expect(400);

      expect(gallery.getGallery).not.toHaveBeenCalled();
    });

    it('llave SIN el permiso face:gallery: 403, no consulta la galería y el intento denegado queda auditado (sin datos de personas)', async () => {
      const res = await gal('?model=m', ORG_A, false).expect(403);

      expect(JSON.stringify(res.body)).toContain('galería de rostros');
      expect(gallery.getGallery).not.toHaveBeenCalled();
      await wait();
      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(auditLog.mock.calls[0][0]).toMatchObject({
        action: AuditAction.READ,
        entityType: 'ApiKey',
        entityId: 'k',
        organizationId: ORG_A,
        metadata: expect.objectContaining({ statusCode: 403 }) as unknown,
      });
    });

    it('una entrega COMPLETA se audita solo con metadatos (llave, cantidad, versión): nunca vectores ni ids de personas', async () => {
      gallery.getGallery.mockResolvedValue({
        version: 'ver-1',
        model: 'm',
        people: [{ userId: PERSON, vectors: ['QUJD'.repeat(10)] }],
      });

      await gal('?model=m', ORG_A).expect(200);
      await wait();

      expect(auditLog).toHaveBeenCalledTimes(1);
      const entry = auditLog.mock.calls[0][0] as Record<string, unknown>;
      expect(entry).toMatchObject({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.READ,
        entityType: 'ApiKey',
        entityId: 'k',
        organizationId: ORG_A,
        newValue: { peopleCount: 1, galleryVersion: 'ver-1' },
      });
      const text = JSON.stringify(entry);
      expect(text).not.toContain(PERSON);
      expect(text).not.toContain('QUJD');
      expect(text).not.toContain('vectors');
    });

    it('una respuesta unchanged NO se audita', async () => {
      gallery.getGallery.mockResolvedValue({
        version: 'ver-1',
        model: 'm',
        unchanged: true,
      });

      await gal('?model=m&version=ver-1', ORG_A).expect(200);
      await wait();

      expect(auditLog).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /cameras/:id/guardian-face con shadow', () => {
    const patch = (faceMode: string, actor: string) =>
      as('patch', `/cameras/${CAMERA}/guardian-face`, actor, { faceMode });

    it('shadow sin biometrics.manage: 403 claro y no se guarda', async () => {
      const res = await patch('shadow', 'cameraOnly').expect(403);

      expect(JSON.stringify(res.body)).toContain('biometrics.manage');
      expect(cameraRepo.save).not.toHaveBeenCalled();
      expect(camera.guardianFaceMode).toBe('off');
    });

    it('shadow con cameras.enable-ia y biometrics.manage: se guarda', async () => {
      const res = await patch('shadow', 'manager').expect(200);

      expect(res.body).toMatchObject({
        id: CAMERA,
        guardianFaceMode: 'shadow',
      });
    });

    it('shadow con el interruptor FACE_ENROLLMENT_ENABLED apagado: 409 claro y no se guarda', async () => {
      faceFlag = 'false';

      const res = await patch('shadow', 'manager').expect(409);

      expect(JSON.stringify(res.body)).toContain('FACE_ENROLLMENT_ENABLED');
      expect(cameraRepo.save).not.toHaveBeenCalled();
      expect(camera.guardianFaceMode).toBe('off');
    });

    it('con el interruptor apagado bestshot y off siguen permitidos', async () => {
      faceFlag = 'false';

      await patch('bestshot', 'manager').expect(200);
      await patch('off', 'manager').expect(200);
    });

    it('sin cameras.enable-ia ni siquiera el permiso de biometría alcanza: 403', async () => {
      ACTORS.onlyBio = {
        id: 'bio-1',
        permissions: ['biometrics.manage'],
        tenantContext: inOrg(ORG_A),
      };

      await patch('shadow', 'onlyBio').expect(403);
      delete ACTORS.onlyBio;
    });

    it('bajar de shadow a bestshot/off solo exige cameras.enable-ia', async () => {
      camera.guardianFaceMode = 'shadow';

      await patch('bestshot', 'cameraOnly').expect(200);
      await patch('off', 'cameraOnly').expect(200);
    });

    it('un nivel inexistente (identify) sigue siendo 400', async () => {
      await patch('identify', 'manager').expect(400);
    });
  });
});
