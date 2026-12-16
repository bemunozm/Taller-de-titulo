import { NotFoundException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import {
  type Notification,
  NotificationPriority,
  NotificationType,
} from '../notifications/entities/notification.entity';
import type { User } from '../users/entities/user.entity';
import type { Vehicle } from '../vehicles/entities/vehicle.entity';
import {
  type Visit,
  VisitStatus,
  VisitType,
} from '../visits/entities/visit.entity';
import {
  DATA_EXPORT_FORMAT_VERSION,
  dataExportFileName,
  DataExportService,
} from './data-export.service';

const USER_ID = '2d7f8f57-4b8c-4b75-9f38-7dab5a5e2c03';
const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const NOW = new Date('2026-10-09T15:30:00.000Z');
const T0 = new Date('2026-08-01T12:00:00.000Z');

/** Datos de TERCEROS que nunca deben salir en el archivo. */
const VISITOR_RUT = '11.111.111-1';
const VISITOR_PHONE = '+56987654321';
const VISITOR_PLATE = 'ZZXY99';
const QR_CODE = 'qr-secret-123';
const SHORT_CODE = 'K7M2X9PQ';

function user(): User {
  return {
    id: USER_ID,
    name: 'Ana Residente',
    email: 'ana@example.com',
    emailVerified: true,
    image: 'https://internal.example/avatar.png',
    createdAt: T0,
    updatedAt: T0,
    rut: '12.345.678-5',
    phone: '+56911111111',
    age: 34,
    profilePictureKey:
      'users/00000000-0000-4000-8000-000000000001/profile/00000000-0000-4000-8000-0000000000aa.jpg',
    profilePicture: null,
    deletedAt: null as unknown as Date,
    anonymizedAt: null,
    onboardingCompletedAt: T0,
    privacyPolicyAcceptedVersion: '1.0',
    privacyPolicyAcceptedAt: T0,
    termsAcceptedVersion: '1.0',
    termsAcceptedAt: T0,
    roles: [
      { id: 'r2', name: 'Residente' },
      { id: 'r1', name: 'Conserje' },
    ],
    tokens: [],
    family: {
      id: 'f1',
      organizationId: ORG_A,
      name: 'Familia Pérez',
      description: null,
      headUserId: USER_ID,
      active: true,
      digitalConciergeEnabled: true,
      createdAt: T0,
      updatedAt: T0,
      members: [],
      unit: {
        id: 'u1',
        organizationId: ORG_A,
        block: 'A',
        number: '101',
        identifier: 'A-101',
        floor: 1,
        type: 'departamento',
        active: true,
        families: [],
        createdAt: T0,
        updatedAt: T0,
      },
    },
  } as unknown as User;
}

const IDEMPOTENCY_KEY = '3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b';

function visit(): Visit {
  return {
    id: 'v1',
    organizationId: ORG_A,
    type: VisitType.VEHICULAR,
    status: VisitStatus.COMPLETED,
    visitorName: 'Pedro Visita',
    visitorRut: VISITOR_RUT,
    visitorPhone: VISITOR_PHONE,
    reason: 'Cumpleaños',
    requestedPlate: VISITOR_PLATE,
    qrCode: QR_CODE,
    shortCode: SHORT_CODE,
    idempotencyKey: IDEMPOTENCY_KEY,
    idempotencyActorId: 'actor-de-la-clave',
    maxUses: 1,
    usedCount: 1,
    validFrom: T0,
    validUntil: T0,
    entryTime: T0,
    exitTime: null,
    respondedById: null,
    respondedAt: null,
    anonymizedAt: null,
    createdAt: T0,
    updatedAt: T0,
    family: null,
    vehicle: { plate: VISITOR_PLATE },
  } as unknown as Visit;
}

function notification(): Notification {
  return {
    id: 'n1',
    organizationId: ORG_A,
    type: NotificationType.VISITOR_ARRIVAL,
    title: 'Visitante en Portería',
    message: `Pedro Visita está esperando en la entrada (Patente: ${VISITOR_PLATE})`,
    priority: NotificationPriority.URGENT,
    read: false,
    readAt: null,
    data: { visitor: { rut: VISITOR_RUT, phone: VISITOR_PHONE } },
    actionData: null,
    recipientId: USER_ID,
    createdAt: T0,
    deletedAt: null,
    expiresAt: null,
    requiresAction: true,
    actionTaken: false,
  } as unknown as Notification;
}

describe('DataExportService (Fase 4 · P7.R)', () => {
  let users: { findOne: jest.Mock };
  let vehicles: { find: jest.Mock };
  let visits: { find: jest.Mock };
  let notifications: { find: jest.Mock };
  let query: jest.Mock;
  let service: DataExportService;

  beforeEach(() => {
    users = { findOne: jest.fn().mockResolvedValue(user()) };
    vehicles = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'veh1',
          plate: 'AABB11',
          brand: 'Toyota',
          model: 'Yaris',
          color: 'Rojo',
          year: 2020,
          vehicleType: 'auto',
          accessLevel: 'residente',
          active: true,
          createdAt: T0,
          ownerId: USER_ID,
          owner: user(),
        },
      ]),
    };
    visits = { find: jest.fn().mockResolvedValue([visit()]) };
    notifications = { find: jest.fn().mockResolvedValue([notification()]) };
    query = jest.fn((sql: string) =>
      Promise.resolve(
        sql.includes('"pending_email_changes"')
          ? [
              {
                newEmail: 'nuevo@example.com',
                createdAt: T0,
                expiresAt: new Date(T0.getTime() + 3600_000),
                // Lo que el SELECT NO pide y nunca debe salir.
                tokenHash: 'hash-secreto-del-token',
              },
            ]
          : sql.includes('"face_identifications"')
            ? [
                {
                  crossedAt: T0,
                  cameraName: 'Acceso',
                  identified: true,
                  confirmed: false,
                },
              ]
            : sql.includes('"biometric_consents"')
              ? [
                  {
                    textVersion: '1.0',
                    grantedAt: T0,
                    revokedAt: null,
                    revokeReason: null,
                    ageAtGrant: 34,
                    adultDeclared: true,
                    ip: '203.0.113.7',
                    userAgent: 'Mozilla/5.0 (test)',
                    // Lo que el SELECT NO pide y nunca debe salir.
                    id: 'consent-secret',
                  },
                ]
              : sql.includes('"face_enrollments"')
                ? [
                    {
                      pose: 'front',
                      createdAt: T0,
                      quality: 0.93,
                      embedding: Buffer.from('vector-secreto'),
                      photoKey: 'users/u/face/clave-secreta.jpg',
                    },
                  ]
                : sql.includes('"household_invitations"')
                  ? [
                      {
                        id: 'inv-1',
                        name: 'Luis Pérez',
                        status: 'rejected',
                        createdAt: T0,
                        decidedAt: T0,
                        rejectionReason: 'Ya tiene cuenta',
                        // Datos del tercero que NO deben salir: el SELECT no los pide.
                        rut: '11.222.333-4',
                        email: 'luis@x.cl',
                      },
                    ]
                  : [{ id: ORG_A, name: 'San Lorenzo' }],
      ),
    );
    service = new DataExportService(
      users as unknown as Repository<User>,
      vehicles as unknown as Repository<Vehicle>,
      visits as unknown as Repository<Visit>,
      notifications as unknown as Repository<Notification>,
      { query } as unknown as DataSource,
    );
  });

  it('no expone la clave del objeto ni URLs de la foto: solo el indicador hasProfilePicture', async () => {
    const exported = await service.exportForUser(USER_ID, NOW);

    const serialized = JSON.stringify(exported);
    expect(exported.user.hasProfilePicture).toBe(true);
    expect(serialized).not.toContain('profilePictureKey');
    expect(serialized).not.toContain('/profile/');
    expect(serialized).not.toContain('cloudinary');
    expect(exported.user).not.toHaveProperty('profilePicture');
  });

  it('forma exacta del archivo', async () => {
    await expect(service.exportForUser(USER_ID, NOW)).resolves.toEqual({
      formatVersion: DATA_EXPORT_FORMAT_VERSION,
      generatedAt: '2026-10-09T15:30:00.000Z',
      user: {
        id: USER_ID,
        name: 'Ana Residente',
        email: 'ana@example.com',
        emailVerified: true,
        rut: '12.345.678-5',
        phone: '+56911111111',
        age: 34,
        hasProfilePicture: true,
        roles: ['Conserje', 'Residente'],
        condominium: { id: ORG_A, name: 'San Lorenzo' },
        onboardingCompletedAt: T0.toISOString(),
        privacyPolicyAcceptedVersion: '1.0',
        privacyPolicyAcceptedAt: T0.toISOString(),
        termsAcceptedVersion: '1.0',
        termsAcceptedAt: T0.toISOString(),
        createdAt: T0.toISOString(),
        updatedAt: T0.toISOString(),
      },
      family: {
        id: 'f1',
        name: 'Familia Pérez',
        description: null,
        isHouseholdHead: true,
        unit: {
          identifier: 'A-101',
          block: 'A',
          number: '101',
          floor: 1,
          type: 'departamento',
        },
      },
      vehicles: [
        {
          id: 'veh1',
          plate: 'AABB11',
          brand: 'Toyota',
          model: 'Yaris',
          color: 'Rojo',
          year: 2020,
          vehicleType: 'auto',
          accessLevel: 'residente',
          active: true,
          createdAt: T0.toISOString(),
        },
      ],
      householdInvitations: [
        {
          id: 'inv-1',
          guestName: 'Luis Pérez',
          status: 'rejected',
          createdAt: T0.toISOString(),
          decidedAt: T0.toISOString(),
          rejectionReason: 'Ya tiene cuenta',
        },
      ],
      visitsHosted: [
        {
          id: 'v1',
          type: 'vehicular',
          status: 'completed',
          visitorName: 'Pedro Visita',
          reason: 'Cumpleaños',
          validFrom: T0.toISOString(),
          validUntil: T0.toISOString(),
          entryTime: T0.toISOString(),
          exitTime: null,
          maxUses: 1,
          usedCount: 1,
          createdAt: T0.toISOString(),
          anonymized: false,
        },
      ],
      notifications: [
        {
          id: 'n1',
          type: 'VISITOR_ARRIVAL',
          title: 'Visitante en Portería',
          priority: 'urgent',
          read: false,
          readAt: null,
          createdAt: T0.toISOString(),
          deletedAt: null,
        },
      ],
      pendingEmailChange: {
        newEmail: 'nuevo@example.com',
        requestedAt: T0.toISOString(),
        expiresAt: new Date(T0.getTime() + 3600_000).toISOString(),
      },
      biometrics: {
        consents: [
          {
            textVersion: '1.0',
            grantedAt: T0.toISOString(),
            revokedAt: null,
            revokeReason: null,
            ageAtGrant: 34,
            adultDeclared: true,
            ip: '203.0.113.7',
            userAgent: 'Mozilla/5.0 (test)',
          },
        ],
        enrollments: [
          {
            pose: 'front',
            source: 'selfie',
            createdAt: T0.toISOString(),
            quality: 0.93,
          },
        ],
        faceIdentifications: [
          {
            crossedAt: T0.toISOString(),
            cameraName: 'Acceso',
            identifiedBySystem: true,
            confirmedByAdministrator: false,
          },
        ],
      },
    });
  });

  it('biometría: fechas, versión y poses con calidad; NUNCA el vector, el recorte ni su clave', async () => {
    const exported = await service.exportForUser(USER_ID, NOW);

    expect(exported.formatVersion).toBe(8);
    const serialized = JSON.stringify(exported.biometrics);
    for (const secret of [
      'embedding',
      'photoKey',
      'clave-secreta',
      'consent-secret',
      'vector-secreto',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        'FROM "face_enrollments" WHERE "userId" = $1 AND "deletedAt" IS NULL',
      ),
      [USER_ID],
    );
  });

  it('biometría: la evidencia del consentimiento es dato de la persona; anulada, sale null (y adultDeclared nunca null)', async () => {
    query.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('"biometric_consents"')
          ? [
              {
                textVersion: '1.0',
                grantedAt: T0,
                revokedAt: T0,
                revokeReason: 'self',
                ageAtGrant: null,
                adultDeclared: true,
                ip: null,
                userAgent: null,
              },
            ]
          : [],
      ),
    );

    const { biometrics } = await service.exportForUser(USER_ID, NOW);

    expect(biometrics.consents).toEqual([
      {
        textVersion: '1.0',
        grantedAt: T0.toISOString(),
        revokedAt: T0.toISOString(),
        revokeReason: 'self',
        ageAtGrant: null,
        adultDeclared: true,
        ip: null,
        userAgent: null,
      },
    ]);
    // El SELECT pide exactamente las columnas de la lista blanca.
    const calls = query.mock.calls as Array<[string, ...unknown[]]>;
    const sql = String(
      calls.find(([text]) => text.includes('"biometric_consents"'))?.[0],
    );
    for (const column of [
      'ageAtGrant',
      'adultDeclared',
      '"ip"',
      '"userAgent"',
    ]) {
      expect(sql).toContain(column);
    }
    expect(sql).not.toContain('textSha256');
  });

  it('sin datos de terceros: ni RUT, teléfono, patente ni QR del visitante', async () => {
    const serialized = JSON.stringify(
      await service.exportForUser(USER_ID, NOW),
    );

    for (const thirdParty of [
      VISITOR_RUT,
      VISITOR_PHONE,
      VISITOR_PLATE,
      QR_CODE,
      SHORT_CODE,
    ]) {
      expect(serialized).not.toContain(thirdParty);
    }
    // La clave de idempotencia es un dato interno de la creación.
    expect(serialized).not.toContain(IDEMPOTENCY_KEY);
    expect(serialized).not.toContain('actor-de-la-clave');
    expect(serialized.toLowerCase()).not.toContain('idempotency');
    // Campos internos del perfil tampoco.
    expect(serialized).not.toContain('internal.example');
    expect(serialized).not.toContain('anonymizedAt');
  });

  it('solo datos propios: cada consulta va filtrada por el id del titular', async () => {
    await service.exportForUser(USER_ID, NOW);

    expect(users.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: USER_ID } }),
    );
    expect(vehicles.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId: USER_ID } }),
    );
    expect(visits.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { host: { id: USER_ID } },
        // Las visitas eliminadas del historial siguen almacenadas.
        withDeleted: true,
      }),
    );
    expect(notifications.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { recipientId: USER_ID },
        withDeleted: true,
      }),
    );
    expect(query).toHaveBeenCalledWith(expect.any(String), [USER_ID]);
  });

  it('exporta las solicitudes de invitación que pidió el titular (del invitado, solo el nombre)', async () => {
    const exported = await service.exportForUser(USER_ID, NOW);

    expect(exported.householdInvitations).toEqual([
      {
        id: 'inv-1',
        guestName: 'Luis Pérez',
        status: 'rejected',
        createdAt: T0.toISOString(),
        decidedAt: T0.toISOString(),
        rejectionReason: 'Ya tiene cuenta',
      },
    ]);
    const serialized = JSON.stringify(exported.householdInvitations);
    expect(serialized).not.toContain('11.222.333-4');
    expect(serialized).not.toContain('luis@x.cl');
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE "requestedById" = $1'),
      [USER_ID],
    );
  });

  it('sin familia ni condominio: null', async () => {
    users.findOne.mockResolvedValueOnce({ ...user(), family: null });
    query.mockResolvedValueOnce([]);

    const exported = await service.exportForUser(USER_ID, NOW);

    expect(exported.family).toBeNull();
    expect(exported.user.condominium).toBeNull();
  });

  it('una visita ya anonimizada sale marcada', async () => {
    visits.find.mockResolvedValueOnce([
      {
        ...visit(),
        visitorName: '[anonimizado]',
        anonymizedAt: T0,
      },
    ]);

    const exported = await service.exportForUser(USER_ID, NOW);

    expect(exported.visitsHosted[0]).toMatchObject({
      visitorName: '[anonimizado]',
      anonymized: true,
    });
  });

  it('usuario inexistente: 404', async () => {
    users.findOne.mockResolvedValueOnce(null);

    await expect(service.exportForUser(USER_ID, NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('nombre del archivo: vigilia-mis-datos-<YYYY-MM-DD>.json', () => {
    expect(dataExportFileName('2026-10-09T15:30:00.000Z')).toBe(
      'vigilia-mis-datos-2026-10-09.json',
    );
  });
  it('cambio de correo pendiente: dirección nueva completa y fechas; nunca el hash del token; sin pendiente vigente, null', async () => {
    const exported = await service.exportForUser(USER_ID, NOW);

    expect(exported.pendingEmailChange?.newEmail).toBe('nuevo@example.com');
    expect(JSON.stringify(exported)).not.toContain('hash-secreto-del-token');
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('"expiresAt" > now()'),
      [USER_ID],
    );

    query.mockImplementation((sql: string) =>
      Promise.resolve(sql.includes('"pending_email_changes"') ? [] : []),
    );
    await expect(service.exportForUser(USER_ID, NOW)).resolves.toMatchObject({
      pendingEmailChange: null,
    });
  });
});
