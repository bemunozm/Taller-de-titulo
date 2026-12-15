import { redactPersonalData } from '../common/privacy/pii-redaction';
import {
  biometricConsentAuditSnapshot,
  faceEnrollmentAuditSnapshot,
  cameraAuditSnapshot,
  familyAuditSnapshot,
  householdInvitationAuditSnapshot,
  permissionAuditSnapshot,
  roleAuditSnapshot,
  userAuditSnapshot,
  vehicleAuditSnapshot,
  visitAuditSnapshot,
  notificationPreferencesAuditSnapshot,
  pushDeviceAuditSnapshot,
} from './audit-snapshots';

describe('instantáneas de auditoría', () => {
  it('no son entidades: devuelven null si no hay objeto', () => {
    for (const snapshot of [
      cameraAuditSnapshot,
      familyAuditSnapshot,
      householdInvitationAuditSnapshot,
      permissionAuditSnapshot,
      roleAuditSnapshot,
      userAuditSnapshot,
      vehicleAuditSnapshot,
      visitAuditSnapshot,
    ]) {
      expect(snapshot(null)).toBeNull();
      expect(snapshot('texto')).toBeNull();
      expect(snapshot([])).toBeNull();
    }
  });

  describe('cámara', () => {
    const camera = {
      id: 'cam-1',
      organizationId: 'org-1',
      name: 'Portón',
      location: 'Acceso norte',
      encryptedSourceUrl: 'rtsp://admin:secreto@10.0.0.9/stream',
      mountPath: 'live/porton',
      registeredInMediamtx: true,
      enableLpr: true,
      enableGuardian: false,
      guardianZones: [{ points: [] }],
      lprSettings: { action: 'x' },
      active: true,
      roles: [
        { id: 'r1', name: 'Conserje', permissions: [{ name: 'a' }] },
        { id: 'r2', name: 'Admin', users: [{ name: 'Ana' }] },
      ],
    };

    it('solo los campos de configuración y los roles por id y nombre', () => {
      expect(cameraAuditSnapshot(camera)).toEqual({
        id: 'cam-1',
        organizationId: 'org-1',
        name: 'Portón',
        location: 'Acceso norte',
        mountPath: 'live/porton',
        registeredInMediamtx: true,
        enableLpr: true,
        enableGuardian: false,
        active: true,
        roles: [
          { id: 'r1', name: 'Conserje' },
          { id: 'r2', name: 'Admin' },
        ],
      });
    });

    it('nunca la URL de origen (credencial) ni zonas ni ajustes', () => {
      const text = JSON.stringify(cameraAuditSnapshot(camera));

      expect(text).not.toContain('secreto');
      expect(text).not.toContain('rtsp://');
      expect(text).not.toContain('guardianZones');
      expect(text).not.toContain('lprSettings');
    });

    it('con la redacción de catálogo conserva el nombre de la cámara y de los roles', () => {
      const redacted = redactPersonalData(cameraAuditSnapshot(camera), {
        catalogRoot: true,
      }) as { name: string; roles: { name: string }[] };

      expect(redacted.name).toBe('Portón');
      expect(redacted.roles.map((role) => role.name)).toEqual([
        'Conserje',
        'Admin',
      ]);
    });
  });

  it('permiso: todos sus campos (son de catálogo)', () => {
    expect(
      permissionAuditSnapshot({
        id: 'p1',
        name: 'users.read',
        description: 'Ver usuarios',
        module: 'users',
        action: 'read',
        roles: [{ name: 'x' }],
      }),
    ).toEqual({
      id: 'p1',
      name: 'users.read',
      description: 'Ver usuarios',
      module: 'users',
      action: 'read',
    });
  });

  describe('rol', () => {
    const role = {
      id: 'role-1',
      name: 'Jardinero',
      description: 'Áreas verdes',
      permissions: [
        { id: 'p2', name: 'visits.read', module: 'visits', action: 'read' },
        { id: 'p1', name: 'cameras.read', module: 'cameras', action: 'read' },
      ],
    };
    const expected = {
      id: 'role-1',
      name: 'Jardinero',
      description: 'Áreas verdes',
      permissions: ['cameras.read', 'visits.read'],
    };

    it('{ id, name, description, permissions: nombres ordenados } desde la entidad', () => {
      expect(roleAuditSnapshot(role)).toEqual(expected);
    });

    it('la respuesta completa (conteos, isSystem, fechas) da la MISMA forma que el rol cargado', () => {
      const response = {
        ...role,
        isSystem: false,
        userCount: 4,
        cameraCount: 2,
        cameraTotal: 9,
        deletedAt: null,
        deletedById: null,
      };

      expect(roleAuditSnapshot(response)).toEqual(roleAuditSnapshot(role));
    });

    it('acepta permisos que ya son nombres (la instantánea anterior)', () => {
      expect(
        roleAuditSnapshot({ ...role, permissions: ['visits.read', 'a.b'] }),
      ).toMatchObject({ permissions: ['a.b', 'visits.read'] });
    });

    it('desempaqueta la respuesta de PUT /roles/:id/permissions ({ message, role })', () => {
      expect(roleAuditSnapshot({ message: 'ok', role })).toEqual(expected);
    });

    it('sin descripción -> null; sin permisos -> []', () => {
      expect(
        roleAuditSnapshot({ id: 'r', name: 'X', permissions: [] }),
      ).toEqual({ id: 'r', name: 'X', description: null, permissions: [] });
      expect(roleAuditSnapshot({ id: 'r', name: 'X' })).toMatchObject({
        permissions: [],
      });
    });

    it('no filtra relaciones ni datos de las personas con el rol', () => {
      const snapshot = roleAuditSnapshot({
        ...role,
        users: [{ id: 'u1', name: 'Ana Pérez', email: 'ana@x.cl' }],
      });

      expect(JSON.stringify(snapshot)).not.toContain('Pérez');
      expect(snapshot).not.toHaveProperty('users');
    });

    it('sobrevive a la redacción del interceptor (rol de catálogo: nombre y descripción se conservan)', () => {
      expect(
        redactPersonalData(roleAuditSnapshot(role), { catalogRoot: true }),
      ).toEqual(expected);
    });
  });

  describe('familia', () => {
    const family = {
      id: 'f1',
      organizationId: 'org-1',
      name: 'Familia Pérez',
      description: 'Familia de Juan Pérez',
      active: true,
      digitalConciergeEnabled: false,
      deletedAt: null,
      unit: { id: 'u1', identifier: 'A-101', floor: 1 },
      members: [{ name: 'Juan' }, { name: 'Ana' }],
    };

    it('banderas, unidad y cantidad de miembros; sin nombre, descripción ni miembros', () => {
      const snapshot = familyAuditSnapshot(family);

      expect(snapshot).toEqual({
        id: 'f1',
        organizationId: 'org-1',
        active: true,
        digitalConciergeEnabled: false,
        deletedAt: null,
        unit: { id: 'u1', identifier: 'A-101' },
        memberCount: 2,
      });
      expect(JSON.stringify(snapshot)).not.toContain('Pérez');
      expect(JSON.stringify(snapshot)).not.toContain('Juan');
    });

    it('una familia sin unidad registra unit: null (se vació la relación)', () => {
      expect(familyAuditSnapshot({ ...family, unit: null })).toMatchObject({
        unit: null,
      });
    });
  });

  describe('usuario', () => {
    const user = {
      id: 'user-1',
      name: 'Ana Pérez',
      email: 'ana@correo.cl',
      rut: '12.345.678-5',
      phone: '+56912345678',
      age: 30,
      emailVerified: true,
      deletedAt: null,
      anonymizedAt: null,
      profilePictureKey: 'users/user-1.jpg',
      roles: [{ id: 'r1', name: 'Residente', permissions: [{ name: 'x' }] }],
      family: { id: 'f1', name: 'Familia Pérez' },
    };

    it('estado, roles, familia por id y foto como booleano; sin nombre ni edad', () => {
      const snapshot = userAuditSnapshot(user);

      expect(snapshot).toMatchObject({
        id: 'user-1',
        status: 'active',
        roles: [{ id: 'r1', name: 'Residente' }],
        familyId: 'f1',
        hasProfilePicture: true,
      });
      expect(snapshot).not.toHaveProperty('name');
      expect(snapshot).not.toHaveProperty('age');
      expect(snapshot).not.toHaveProperty('profilePictureKey');
    });

    it('RUT, teléfono y email salen enmascarados tras la redacción', () => {
      const redacted = JSON.stringify(
        redactPersonalData(userAuditSnapshot(user)),
      );

      expect(redacted).not.toContain('12.345.678');
      expect(redacted).not.toContain('345678');
      expect(redacted).not.toContain('ana@correo.cl');
      expect(redacted).toContain('***-5');
    });

    it('estados de la cuenta', () => {
      expect(userAuditSnapshot({ ...user, emailVerified: false })?.status).toBe(
        'pending',
      );
      expect(
        userAuditSnapshot({ ...user, deletedAt: new Date('2026-12-01') })
          ?.status,
      ).toBe('disabled');
      expect(
        userAuditSnapshot({ ...user, anonymizedAt: new Date('2026-12-01') })
          ?.status,
      ).toBe('anonymized');
    });
  });

  describe('vehículo', () => {
    const vehicle = {
      id: 'v1',
      organizationId: 'org-1',
      plate: 'ABCD12',
      brand: 'Toyota',
      model: 'Yaris',
      color: 'Rojo',
      year: 2020,
      vehicleType: 'car',
      accessLevel: 'residente',
      active: true,
      owner: { id: 'user-1', name: 'Ana', email: 'ana@x.cl' },
      scopeSince: new Date(),
    };

    it('ficha y acceso; el dueño solo por id', () => {
      const snapshot = vehicleAuditSnapshot(vehicle);

      expect(snapshot).toMatchObject({
        id: 'v1',
        plate: 'ABCD12',
        brand: 'Toyota',
        accessLevel: 'residente',
        ownerId: 'user-1',
      });
      expect(JSON.stringify(snapshot)).not.toContain('Ana');
      expect(snapshot).not.toHaveProperty('scopeSince');
    });

    it('la patente sale enmascarada tras la redacción', () => {
      const redacted = redactPersonalData(vehicleAuditSnapshot(vehicle)) as {
        plate: string;
      };

      expect(redacted.plate).toBe('AB**12');
    });
  });

  describe('visita', () => {
    const visit = {
      id: 'vis-1',
      organizationId: 'org-1',
      type: 'vehicular',
      status: 'pending',
      visitorName: 'Juan Pérez',
      visitorRut: '12.345.678-5',
      visitorPhone: '+56912345678',
      reason: 'Reunión',
      requestedPlate: 'ABCD12',
      qrCode: 'QR-SECRETO',
      shortCode: 'K7M2X9PQ',
      maxUses: 1,
      usedCount: 0,
      validFrom: new Date('2026-12-08T10:00:00.000Z'),
      validUntil: new Date('2026-12-08T12:00:00.000Z'),
      host: { id: 'user-1', name: 'Ana' },
      family: { id: 'f1', unit: { identifier: 'A-101' } },
      vehicle: { id: 'v1', plate: 'ABCD12' },
    };

    it('tipo, estado, ventana y relaciones por id; sin nombre, RUT, teléfono, motivo ni credenciales', () => {
      const snapshot = visitAuditSnapshot(visit);
      const text = JSON.stringify(snapshot);

      expect(snapshot).toMatchObject({
        id: 'vis-1',
        type: 'vehicular',
        status: 'pending',
        validFrom: '2026-12-08T10:00:00.000Z',
        hostId: 'user-1',
        familyId: 'f1',
        vehicleId: 'v1',
        unitIdentifier: 'A-101',
      });
      for (const secret of [
        'Juan',
        '345678',
        'Reunión',
        'QR-SECRETO',
        'K7M2X9PQ',
        'visitorName',
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    it('la patente solicitada sale enmascarada tras la redacción', () => {
      const redacted = redactPersonalData(visitAuditSnapshot(visit)) as {
        requestedPlate: string;
      };

      expect(redacted.requestedPlate).toBe('AB**12');
    });
  });

  it('la misma entidad y su respuesta presentada dan la MISMA forma (se pueden comparar)', () => {
    const entity = {
      id: 'v1',
      plate: 'ABCD12',
      owner: { id: 'u1' },
      ownerId: 'u1',
    };
    const presented = {
      id: 'v1',
      plate: 'ABCD12',
      owner: { id: 'u1', name: 'Ana' },
    };

    expect(vehicleAuditSnapshot(entity)).toEqual(
      vehicleAuditSnapshot(presented),
    );
  });
});

describe('instantáneas de avisos con la app cerrada y preferencias (rediseño de Notificaciones)', () => {
  it('el equipo suscrito solo deja su id y su etiqueta: nunca el endpoint ni las claves', () => {
    const snapshot = pushDeviceAuditSnapshot({
      id: 'd-1',
      label: 'Chrome en Windows',
      endpoint: 'https://fcm.googleapis.com/fcm/send/secreto',
      p256dh: 'clave-publica',
      auth: 'secreto-auth',
      userId: 'u-1',
    });

    expect(snapshot).toEqual({ id: 'd-1', label: 'Chrome en Windows' });
    expect(JSON.stringify(snapshot)).not.toMatch(/fcm|secreto|clave/);
    expect(pushDeviceAuditSnapshot(null)).toBeNull();
  });

  it('las preferencias dejan lo que cambió por aviso y el horario de no molestar, acotado', () => {
    const snapshot = notificationPreferencesAuditSnapshot({
      overrides: {
        'visit.arrived': {
          inApp: false,
          push: null,
          userId: 'u-1',
          extra: 'x',
        },
      },
      doNotDisturb: {
        enabled: true,
        from: '22:00',
        to: '07:00',
        allowUrgent: true,
        zona: 'x',
      },
    });

    expect(snapshot).toEqual({
      overrides: { 'visit.arrived': { inApp: false, push: null } },
      doNotDisturb: {
        enabled: true,
        from: '22:00',
        to: '07:00',
        allowUrgent: true,
      },
    });
  });

  it('acota la cantidad de avisos de la instantánea', () => {
    const overrides = Object.fromEntries(
      Array.from({ length: 200 }, (_value, index) => [
        `evento-${index}`,
        { inApp: true, push: null },
      ]),
    );
    const snapshot = notificationPreferencesAuditSnapshot({
      overrides,
    });
    expect(
      Object.keys((snapshot as { overrides: object }).overrides),
    ).toHaveLength(60);
  });

  describe('solicitud de invitación del hogar y aceptación de la política', () => {
    const invitation = {
      id: 'inv-1',
      organizationId: 'org-1',
      familyId: 'fam-1',
      requestedById: 'head-1',
      rut: '11.222.333-9',
      name: 'Pedro Pérez',
      email: 'pedro@correo.cl',
      phone: '+56911112222',
      age: 40,
      status: 'approved',
      decidedById: 'admin-1',
      decidedAt: new Date('2026-12-02T10:00:00.000Z'),
      rejectionReason: 'texto libre con datos',
      createdUserId: 'user-9',
    };

    it('guarda quién la pidió, el hogar, el estado, quién decidió y la cuenta creada; nunca RUT, teléfono, edad, nombre ni motivo', () => {
      const snapshot = householdInvitationAuditSnapshot(invitation);

      expect(snapshot).toEqual({
        id: 'inv-1',
        organizationId: 'org-1',
        familyId: 'fam-1',
        requestedById: 'head-1',
        email: 'pedro@correo.cl',
        status: 'approved',
        decidedById: 'admin-1',
        decidedAt: '2026-12-02T10:00:00.000Z',
        createdUserId: 'user-9',
      });
      const serialized = JSON.stringify(snapshot);
      for (const forbidden of [
        '11.222.333',
        '+56911112222',
        'Pedro',
        'texto libre',
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    });

    it('tras la redacción de la bitácora el correo del invitado sale enmascarado', () => {
      const redacted = JSON.stringify(
        redactPersonalData(householdInvitationAuditSnapshot(invitation)),
      );

      expect(redacted).not.toContain('pedro@correo.cl');
      expect(redacted).toContain('requestedById');
      expect(redacted).toContain('head-1');
      expect(redacted).toContain('user-9');
    });

    it('la titularidad del hogar (headUserId) forma parte de la instantánea de la familia', () => {
      expect(
        familyAuditSnapshot({ id: 'f1', headUserId: 'head-1' }),
      ).toMatchObject({ headUserId: 'head-1' });
    });

    it('la aceptación de la política conserva versión y fecha tras la redacción (IP y user-agent van en metadata)', () => {
      const redacted = redactPersonalData({
        version: '3.0',
        acceptedAt: new Date('2026-12-02T10:00:00.000Z'),
      }) as Record<string, unknown>;

      expect(redacted.version).toBe('3.0');
      expect(redacted.acceptedAt).toEqual(new Date('2026-12-02T10:00:00.000Z'));
    });
  });
});

describe('instantáneas de biometría (consentimiento y poses del rostro)', () => {
  const consent = {
    id: 'consent-1',
    organizationId: 'org-1',
    userId: 'user-1',
    textVersion: '1.0',
    adultDeclared: true,
    grantedAt: new Date('2026-12-10T12:00:00.000Z'),
    revokedAt: new Date('2026-12-11T09:00:00.000Z'),
    revokedById: 'admin-1',
    revokeReason: 'admin_on_request',
    // Cualquier relación cargada no debe pasar.
    user: { name: 'Ana Residente', email: 'ana@example.com' },
  };

  it('consentimiento: quién, versión, mayoría declarada, fechas y motivo; nada más', () => {
    expect(biometricConsentAuditSnapshot(consent)).toEqual({
      id: 'consent-1',
      organizationId: 'org-1',
      userId: 'user-1',
      textVersion: '1.0',
      adultDeclared: true,
      grantedAt: '2026-12-10T12:00:00.000Z',
      revokedAt: '2026-12-11T09:00:00.000Z',
      revokedById: 'admin-1',
      revokeReason: 'admin_on_request',
    });
    expect(
      JSON.stringify(biometricConsentAuditSnapshot(consent)),
    ).not.toContain('Ana');
  });

  it('pose: id, persona, pose, modelo y calidad; NUNCA el vector, la clave del objeto ni imágenes', () => {
    const snapshot = faceEnrollmentAuditSnapshot({
      id: 'enroll-1',
      organizationId: 'org-1',
      userId: 'user-1',
      consentId: 'consent-1',
      pose: 'front',
      model: 'face-model',
      quality: 0.93,
      source: 'selfie',
      createdAt: new Date('2026-12-10T12:30:00.000Z'),
      embedding: Buffer.from('vector-secreto'),
      photoKey: 'users/u/face/clave-secreta.jpg',
      imageB64: '/9j/AAAA',
      alignedJpeg: Buffer.from('jpeg'),
    });

    expect(snapshot).toEqual({
      id: 'enroll-1',
      organizationId: 'org-1',
      userId: 'user-1',
      consentId: 'consent-1',
      pose: 'front',
      model: 'face-model',
      quality: 0.93,
      source: 'selfie',
      createdAt: '2026-12-10T12:30:00.000Z',
    });
    const serialized = JSON.stringify(snapshot);
    for (const forbidden of [
      'embedding',
      'photoKey',
      'clave-secreta',
      'vector-secreto',
      '/9j/',
      'alignedJpeg',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('no son entidades: devuelven null si no hay objeto', () => {
    expect(biometricConsentAuditSnapshot(null)).toBeNull();
    expect(faceEnrollmentAuditSnapshot('texto')).toBeNull();
  });

  it('sobreviven a la redacción de la bitácora con sus ids y su motivo', () => {
    const redacted = JSON.stringify(
      redactPersonalData(biometricConsentAuditSnapshot(consent)),
    );
    expect(redacted).toContain('admin_on_request');
    expect(redacted).toContain('user-1');
  });
});
