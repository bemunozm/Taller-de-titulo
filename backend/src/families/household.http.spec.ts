import {
  ConflictException,
  type ExecutionContext,
  type INestApplication,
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
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { User } from '../users/entities/user.entity';
import { FamiliesController } from './families.controller';
import { FamiliesService } from './families.service';
import { HouseholdInvitationsService } from './household-invitations.service';
import { HouseholdService } from './household.service';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const FAMILY_ID = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const OTHER_USER = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const INVITATION_ID = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';

interface TestActor {
  id: string;
  permissions: string[];
  familyId: string | null;
  tenantContext: TenantContext;
}

const ACTORS: Record<string, TestActor> = {
  // Residente: puede leer su familia e invitar (si es titular).
  resident: {
    id: 'head-1',
    permissions: ['families.read', 'families.invite-own-member'],
    familyId: FAMILY_ID,
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  // Conserje: lee familias, sin permiso de invitar.
  conserje: {
    id: 'conserje-1',
    permissions: ['families.read', 'condominium.view-all'],
    familyId: null,
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  admin: {
    id: 'admin-1',
    permissions: [
      'families.read',
      'families.update',
      'users.create',
      'condominium.view-all',
      'families.invite-own-member',
    ],
    familyId: null,
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  // Plataforma: sin condominio propio (la bitácora debe quedar en el de la solicitud).
  superadmin: {
    id: 'super-1',
    permissions: ['users.create', 'families.read'],
    familyId: null,
    tenantContext: { organizationId: null, isSuperAdmin: true },
  },
};

/**
 * Rutas del hogar de `FamiliesController` por HTTP, con `AuthorizationGuard`,
 * `ValidationPipe` (como `main.ts`), throttler y `AuditInterceptor` REALES. La
 * sesión es un doble que lee `x-test-actor`; el servicio del hogar y el de
 * familias, dobles.
 */
describe('Rutas del hogar y de las invitaciones de /families (onboarding del residente)', () => {
  let app: INestApplication<App>;
  let auditLog: jest.Mock;
  let household: {
    getMine: jest.Mock;
    resendActivation: jest.Mock;
    setHead: jest.Mock;
  };
  let invitations: {
    request: jest.Mock;
    cancel: jest.Mock;
    list: jest.Mock;
    approve: jest.Mock;
    reject: jest.Mock;
    presentForAdmin: jest.Mock;
  };
  let families: { findOne: jest.Mock; findOneDetailed: jest.Mock };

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
        family: actor.familyId ? { id: actor.familyId } : null,
      };
      req.tenantContext = actor.tenantContext;
      return true;
    },
  };

  beforeEach(async () => {
    auditLog = jest.fn().mockResolvedValue(undefined);
    household = {
      getMine: jest.fn().mockResolvedValue({ id: FAMILY_ID, members: [] }),
      resendActivation: jest.fn().mockResolvedValue({ message: 'ok' }),
      setHead: jest.fn().mockResolvedValue({ previousHeadUserId: 'old-head' }),
    };
    invitations = {
      request: jest.fn().mockResolvedValue({
        id: INVITATION_ID,
        organizationId: ORG_A,
        familyId: FAMILY_ID,
        requestedById: 'head-1',
        rut: '11.222.333-4',
        name: 'Pedro Pérez',
        email: 'pedro@correo.cl',
        phone: null,
        age: null,
        status: 'pending',
        decidedById: null,
        decidedAt: null,
        createdUserId: null,
        createdAt: new Date('2026-12-01T10:00:00Z'),
      }),
      cancel: jest.fn().mockResolvedValue({
        id: INVITATION_ID,
        organizationId: ORG_A,
        familyId: FAMILY_ID,
        requestedById: 'head-1',
        status: 'cancelled',
        decidedAt: new Date('2026-12-02T10:00:00Z'),
      }),
      list: jest
        .fn()
        .mockResolvedValue({ items: [], total: 0, page: 1, limit: 25 }),
      approve: jest.fn().mockResolvedValue({
        invitation: {
          id: INVITATION_ID,
          family: { id: FAMILY_ID, name: 'F', unit: null },
          requestedBy: { id: 'head-1', name: 'Rosa' },
          email: 'pedro@correo.cl',
          status: 'approved',
          decidedAt: new Date('2026-12-02T10:00:00Z'),
          createdUserId: 'new-1',
        },
        user: {
          id: 'new-1',
          name: 'Pedro',
          email: 'pedro@correo.cl',
          status: 'pending',
        },
        activationEmailSent: true,
        organizationId: ORG_A,
      }),
      reject: jest.fn().mockResolvedValue({
        id: INVITATION_ID,
        organizationId: ORG_A,
        familyId: FAMILY_ID,
        requestedById: 'head-1',
        status: 'rejected',
        decidedById: 'admin-1',
        rejectionReason: 'No corresponde',
      }),
      presentForAdmin: jest
        .fn()
        .mockResolvedValue({ id: INVITATION_ID, status: 'rejected' }),
    };
    families = {
      findOne: jest.fn().mockResolvedValue({
        id: FAMILY_ID,
        organizationId: ORG_A,
        headUserId: 'old-head',
        members: [],
      }),
      findOneDetailed: jest
        .fn()
        .mockRejectedValue(new Error('no debe llamarse con "mine"')),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [FamiliesController],
      providers: [
        { provide: FamiliesService, useValue: families },
        { provide: HouseholdService, useValue: household },
        { provide: HouseholdInvitationsService, useValue: invitations },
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
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    actor: string | null,
    body?: object,
  ) {
    let req = request(app.getHttpServer())[method](`/api/v1/families${path}`);
    if (actor) {
      req = req.set('x-test-actor', actor);
    }
    return body ? req.send(body) : req;
  }

  const validInvite = {
    rut: '11222333-4',
    name: 'Pedro Pérez',
    email: 'pedro@correo.cl',
  };

  describe('GET /families/:id (administración)', () => {
    it('incluye headUserId y, por miembro, isHead', async () => {
      families.findOneDetailed.mockResolvedValue({
        id: FAMILY_ID,
        headUserId: 'm-2',
        members: [
          { id: 'm-1', name: 'A' },
          { id: 'm-2', name: 'B' },
        ],
      });

      const response = await call('get', `/${FAMILY_ID}`, 'admin');

      expect(response.status).toBe(200);
      const body = response.body as {
        headUserId: string;
        members: Array<{ id: string; isHead: boolean }>;
      };
      expect(body.headUserId).toBe('m-2');
      expect(body.members.map((m) => [m.id, m.isHead])).toEqual([
        ['m-1', false],
        ['m-2', true],
      ]);
    });
  });

  describe('GET /families/mine', () => {
    it('responde la familia de la sesión y NO cae en GET /families/:id', async () => {
      const response = await call('get', '/mine', 'resident');

      expect(response.status).toBe(200);
      expect(household.getMine).toHaveBeenCalledTimes(1);
      const [actor] = household.getMine.mock.calls[0] as [
        { userId: string; familyId: string },
      ];
      expect(actor).toMatchObject({ userId: 'head-1', familyId: FAMILY_ID });
      expect(families.findOneDetailed).not.toHaveBeenCalled();
    });

    it('sin sesión: 401', async () => {
      expect((await call('get', '/mine', null)).status).toBe(401);
    });
  });

  describe('POST /families/mine/invitations', () => {
    it('crea la SOLICITUD con 201 y entrega solo la persona al servicio (el actor viene de la sesión)', async () => {
      const response = await call('post', '/mine/invitations', 'resident', {
        ...validInvite,
        phone: '+56911112222',
        age: 40,
      });

      expect(response.status).toBe(201);
      expect(invitations.request).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'head-1', familyId: FAMILY_ID }),
        expect.objectContaining({ ...validInvite, phone: '+56911112222' }),
      );
      expect(response.body).toEqual({
        id: INVITATION_ID,
        status: 'pending',
        name: 'Pedro Pérez',
        email: 'pedro@correo.cl',
        createdAt: '2026-12-01T10:00:00.000Z',
      });
    });

    it('la vía anterior POST /families/mine/members ya no crea cuentas: cae en la ruta de administración y el titular recibe 403', async () => {
      const response = await call(
        'post',
        '/mine/members',
        'resident',
        validInvite,
      );

      expect(response.status).toBe(403);
      expect(invitations.request).not.toHaveBeenCalled();
    });

    it.each([
      ['roleIds', { roleIds: ['3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f61'] }],
      ['familyId', { familyId: OTHER_USER }],
      ['organizationId', { organizationId: ORG_A }],
      ['isHouseholdHead', { isHouseholdHead: true }],
    ])(
      'el cliente no puede elegir %s: 400 y no se invoca el servicio',
      async (_field, extra) => {
        const response = await call('post', '/mine/invitations', 'resident', {
          ...validInvite,
          ...extra,
        });

        expect(response.status).toBe(400);
        expect(invitations.request).not.toHaveBeenCalled();
      },
    );

    it('datos inválidos (correo, RUT vacío o largo, nombre largo): 400', async () => {
      for (const override of [
        { email: 'no-es-correo' },
        { rut: '' },
        { rut: '1'.repeat(13) },
        { name: 'x'.repeat(101) },
      ]) {
        const response = await call('post', '/mine/invitations', 'resident', {
          ...validInvite,
          ...override,
        });
        expect(response.status).toBe(400);
      }
      expect(invitations.request).not.toHaveBeenCalled();
    });

    it('sin el permiso families.invite-own-member (Conserje): 403 sin llegar al servicio', async () => {
      const response = await call(
        'post',
        '/mine/invitations',
        'conserje',
        validInvite,
      );

      expect(response.status).toBe(403);
      expect(invitations.request).not.toHaveBeenCalled();
    });

    it('sin sesión: 401', async () => {
      expect(
        (await call('post', '/mine/invitations', null, validInvite)).status,
      ).toBe(401);
    });

    it('un duplicado en el propio hogar llega como 409 con el campo', async () => {
      invitations.request.mockRejectedValue(
        new ConflictException({
          message: 'Ya hay una solicitud pendiente',
          field: 'email',
        }),
      );

      const response = await call(
        'post',
        '/mine/invitations',
        'resident',
        validInvite,
      );

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ field: 'email' });
    });

    it('rate limit: 10 por hora por usuario; el 11 responde 429 y otro usuario sigue pudiendo', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        statuses.push(
          (await call('post', '/mine/invitations', 'resident', validInvite))
            .status,
        );
      }

      expect(statuses).toEqual([...Array<number>(10).fill(201), 429]);
      expect(
        (await call('post', '/mine/invitations', 'admin', validInvite)).status,
      ).toBe(201);
    });

    it('se audita como INVITATION_REQUEST en FAMILIES con el titular como actor y el correo enmascarado', async () => {
      await call('post', '/mine/invitations', 'resident', validInvite);
      await new Promise((resolve) => setImmediate(resolve));

      expect(auditLog).toHaveBeenCalledTimes(1);
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        module: AuditModule.FAMILIES,
        action: AuditAction.INVITATION_REQUEST,
        entityType: 'HouseholdInvitation',
        entityId: INVITATION_ID,
        userId: 'head-1',
      });
      expect(entry.newValue).toMatchObject({
        id: INVITATION_ID,
        familyId: FAMILY_ID,
        requestedById: 'head-1',
        status: 'pending',
      });
      const newValue = JSON.stringify(entry.newValue);
      // PII redactada: ni el correo completo, ni el RUT, ni el nombre del invitado.
      expect(newValue).not.toContain('pedro@correo.cl');
      expect(newValue).not.toContain('Pedro');
      expect(newValue).not.toContain('11.222.333');
    });
  });

  describe('DELETE /families/mine/invitations/:id', () => {
    it('el titular cancela: 200 con { id, status, decidedAt } y queda auditado', async () => {
      const response = await call(
        'delete',
        `/mine/invitations/${INVITATION_ID}`,
        'resident',
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: INVITATION_ID,
        status: 'cancelled',
        decidedAt: '2026-12-02T10:00:00.000Z',
      });
      expect(invitations.cancel).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'head-1' }),
        INVITATION_ID,
      );
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        module: AuditModule.FAMILIES,
        action: AuditAction.INVITATION_CANCEL,
        entityType: 'HouseholdInvitation',
        entityId: INVITATION_ID,
        userId: 'head-1',
      });
    });

    it('el id pasa por ParseUUIDPipe; sin permiso 403; sin sesión 401', async () => {
      expect(
        (await call('delete', '/mine/invitations/no-uuid', 'resident')).status,
      ).toBe(400);
      expect(
        (await call('delete', `/mine/invitations/${INVITATION_ID}`, 'conserje'))
          .status,
      ).toBe(403);
      expect(
        (await call('delete', `/mine/invitations/${INVITATION_ID}`, null))
          .status,
      ).toBe(401);
    });

    it('409 de una solicitud que ya no está pendiente llega tal cual', async () => {
      invitations.cancel.mockRejectedValue(
        new ConflictException('La solicitud ya no está pendiente'),
      );

      const response = await call(
        'delete',
        `/mine/invitations/${INVITATION_ID}`,
        'resident',
      );

      expect(response.status).toBe(409);
    });
  });

  describe('administración: GET /families/invitations y approve / reject', () => {
    it('GET lista con permiso users.create, antes de :id (no cae en GET /families/:id)', async () => {
      const response = await call(
        'get',
        `/invitations?status=pending&familyId=${FAMILY_ID}&page=2&limit=10`,
        'admin',
      );

      expect(response.status).toBe(200);
      expect(invitations.list).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1' }),
        expect.objectContaining({
          status: 'pending',
          familyId: FAMILY_ID,
          page: 2,
          limit: 10,
        }),
      );
      expect(families.findOneDetailed).not.toHaveBeenCalled();
    });

    it.each([
      ['status inválido', '?status=otro'],
      ['familyId no UUID', '?familyId=abc'],
      ['limit fuera de rango', '?limit=1000'],
      ['parámetro desconocido', '?search=x'],
    ])('GET con %s: 400', async (_name, query) => {
      expect((await call('get', `/invitations${query}`, 'admin')).status).toBe(
        400,
      );
      expect(invitations.list).not.toHaveBeenCalled();
    });

    it('el titular (sin users.create) y el conserje no ven la lista: 403', async () => {
      expect((await call('get', '/invitations', 'resident')).status).toBe(403);
      expect((await call('get', '/invitations', 'conserje')).status).toBe(403);
      expect(invitations.list).not.toHaveBeenCalled();
    });

    it('aprobar: 200 con { invitation, user, activationEmailSent } y audita INVITATION_APPROVE con quién pidió y la cuenta creada', async () => {
      const response = await call(
        'post',
        `/invitations/${INVITATION_ID}/approve`,
        'admin',
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        invitation: { id: INVITATION_ID, status: 'approved' },
        user: { id: 'new-1', status: 'pending' },
        activationEmailSent: true,
      });
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        module: AuditModule.FAMILIES,
        action: AuditAction.INVITATION_APPROVE,
        entityType: 'HouseholdInvitation',
        entityId: INVITATION_ID,
        userId: 'admin-1',
      });
      expect(entry.newValue).toMatchObject({
        requestedById: 'head-1',
        decidedById: 'admin-1',
        createdUserId: 'new-1',
        familyId: FAMILY_ID,
        status: 'approved',
      });
    });

    it('aprobar como super-administrador: la bitácora queda en el condominio de la solicitud y la respuesta NO trae organizationId', async () => {
      const response = await call(
        'post',
        `/invitations/${INVITATION_ID}/approve`,
        'superadmin',
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(response.status).toBe(200);
      expect(response.body).not.toHaveProperty('organizationId');
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        action: AuditAction.INVITATION_APPROVE,
        organizationId: ORG_A,
        userId: 'super-1',
      });
    });

    it('rechazar como super-administrador: la bitácora queda en el condominio de la solicitud', async () => {
      const response = await call(
        'post',
        `/invitations/${INVITATION_ID}/reject`,
        'superadmin',
        { reason: 'No corresponde' },
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(response.status).toBe(200);
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        action: AuditAction.INVITATION_REJECT,
        organizationId: ORG_A,
      });
    });

    it('aprobar con conflicto de RUT/correo/teléfono: 409 con el campo y queda auditado como fallido', async () => {
      invitations.approve.mockRejectedValue(
        new ConflictException({
          message: 'El RUT ya está en uso',
          field: 'rut',
        }),
      );

      const response = await call(
        'post',
        `/invitations/${INVITATION_ID}/approve`,
        'admin',
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ field: 'rut' });
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        action: AuditAction.INVITATION_APPROVE,
        entityId: INVITATION_ID,
      });
      expect(String(entry.description)).toContain('FAILED');
    });

    it('rechazar: 200, el motivo viaja al servicio y la auditoría solo dice que hubo motivo', async () => {
      const response = await call(
        'post',
        `/invitations/${INVITATION_ID}/reject`,
        'admin',
        { reason: 'No corresponde' },
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(response.status).toBe(200);
      expect(invitations.reject).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-1' }),
        INVITATION_ID,
        'No corresponde',
      );
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        action: AuditAction.INVITATION_REJECT,
        entityId: INVITATION_ID,
        userId: 'admin-1',
      });
      expect(entry.newValue).toMatchObject({
        status: 'rejected',
        decidedById: 'admin-1',
        rejectionReasonProvided: true,
      });
      expect(JSON.stringify(entry.newValue)).not.toContain('No corresponde');
    });

    it('rechazar sin cuerpo es válido; un motivo de más de 300 caracteres o un campo extra: 400', async () => {
      expect(
        (await call('post', `/invitations/${INVITATION_ID}/reject`, 'admin'))
          .status,
      ).toBe(200);
      expect(
        (
          await call('post', `/invitations/${INVITATION_ID}/reject`, 'admin', {
            reason: 'x'.repeat(301),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await call('post', `/invitations/${INVITATION_ID}/reject`, 'admin', {
            reason: 'ok',
            otro: 1,
          })
        ).status,
      ).toBe(400);
    });

    it('aprobar y rechazar exigen users.create: el titular y el conserje reciben 403', async () => {
      for (const actor of ['resident', 'conserje']) {
        expect(
          (await call('post', `/invitations/${INVITATION_ID}/approve`, actor))
            .status,
        ).toBe(403);
        expect(
          (await call('post', `/invitations/${INVITATION_ID}/reject`, actor))
            .status,
        ).toBe(403);
      }
      expect(invitations.approve).not.toHaveBeenCalled();
      expect(invitations.reject).not.toHaveBeenCalled();
    });
  });

  describe('POST /families/mine/members/:id/resend-activation', () => {
    it('200 para el titular; el userId pasa por ParseUUIDPipe', async () => {
      const ok = await call(
        'post',
        `/mine/members/${OTHER_USER}/resend-activation`,
        'resident',
      );
      expect(ok.status).toBe(200);
      expect(household.resendActivation).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'head-1' }),
        OTHER_USER,
      );
      // Acción de auditoría PROPIA (filtrable), sobre la cuenta reenviada.
      await new Promise((resolve) => setImmediate(resolve));
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        module: AuditModule.FAMILIES,
        action: AuditAction.ACTIVATION_RESEND,
        entityType: 'User',
        entityId: OTHER_USER,
        userId: 'head-1',
      });

      const bad = await call(
        'post',
        '/mine/members/no-uuid/resend-activation',
        'resident',
      );
      expect(bad.status).toBe(400);
    });

    it('sin el permiso: 403', async () => {
      const response = await call(
        'post',
        `/mine/members/${OTHER_USER}/resend-activation`,
        'conserje',
      );

      expect(response.status).toBe(403);
      expect(household.resendActivation).not.toHaveBeenCalled();
    });

    it('rate limit: 10 por hora; el 11 responde 429', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        statuses.push(
          (
            await call(
              'post',
              `/mine/members/${OTHER_USER}/resend-activation`,
              'resident',
            )
          ).status,
        );
      }

      expect(statuses[10]).toBe(429);
      expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(
        true,
      );
    });
  });

  describe('quitar miembros sigue siendo del administrador (no hay DELETE en mine)', () => {
    it('DELETE /families/mine/members/:id cae en la ruta de administración: el residente recibe 403', async () => {
      const response = await request(app.getHttpServer())
        .delete(`/api/v1/families/mine/members/${OTHER_USER}`)
        .set('x-test-actor', 'resident');

      expect(response.status).toBe(403);
    });
  });

  describe('PATCH /families/:id/head', () => {
    it('administración con families.update: fija el titular y audita el valor anterior', async () => {
      const response = await call('patch', `/${FAMILY_ID}/head`, 'admin', {
        userId: OTHER_USER,
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(response.status).toBe(200);
      expect(household.setHead).toHaveBeenCalledWith(
        expect.objectContaining({ id: FAMILY_ID }),
        OTHER_USER,
      );
      const [[entry]] = auditLog.mock.calls as [[Record<string, unknown>]];
      expect(entry).toMatchObject({
        module: AuditModule.FAMILIES,
        action: AuditAction.UPDATE,
        entityType: 'Family',
      });
      expect(entry.oldValue).toMatchObject({ headUserId: 'old-head' });
    });

    it('userId null deja la familia sin titular', async () => {
      const response = await call('patch', `/${FAMILY_ID}/head`, 'admin', {
        userId: null,
      });

      expect(response.status).toBe(200);
      expect(household.setHead).toHaveBeenCalledWith(expect.anything(), null);
    });

    it.each([
      ['sin userId', {}],
      ['userId no UUID', { userId: 'abc' }],
      ['campo extra', { userId: OTHER_USER, otra: 1 }],
    ])('cuerpo inválido (%s): 400', async (_name, body) => {
      const response = await call('patch', `/${FAMILY_ID}/head`, 'admin', body);

      expect(response.status).toBe(400);
      expect(household.setHead).not.toHaveBeenCalled();
    });

    it('el residente (sin families.update) no puede cambiar el titular: 403', async () => {
      const response = await call('patch', `/${FAMILY_ID}/head`, 'resident', {
        userId: OTHER_USER,
      });

      expect(response.status).toBe(403);
      expect(household.setHead).not.toHaveBeenCalled();
    });
  });
});
