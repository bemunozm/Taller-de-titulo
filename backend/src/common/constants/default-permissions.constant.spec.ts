import {
  DEFAULT_PERMISSIONS,
  NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
  NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
  PLATFORM_PERMISSION_MODULE,
  PLATFORM_PERMISSION_PREFIX,
  isAudiencePermission,
  isPlatformPermission,
} from './default-permissions.constant';
import { DEFAULT_ROLES } from './default-roles.constant';

describe('isPlatformPermission (veto único a permisos de plataforma)', () => {
  it.each([
    [{ name: 'platform.manage-hubs', module: 'platform' }],
    [{ name: 'platform.manage-hubs', module: 'hubs' }],
    [{ name: 'platform.manage-hubs' }],
    [{ name: 'hubs.manage', module: 'platform' }],
    [{ name: 'hubs.manage', module: 'Platform' }],
    [{ name: 'hubs.manage', module: ' PLATFORM ' }],
    [{ name: 'Platform.manage-hubs', module: 'x' }],
    [{ name: '  platform.x', module: 'x' }],
    [{ name: 'hubs.manage', module: 'platform\t' }],
  ])('%j es de plataforma', (permission) => {
    expect(isPlatformPermission(permission)).toBe(true);
  });

  it.each([
    [{ name: 'users.read', module: 'users' }],
    [{ name: 'reports.platform-usage', module: 'reports' }],
    [{ name: 'platformer.read', module: 'platformer' }],
    [{ name: 'users.read', module: null }],
    [{ name: 'users.read' }],
  ])('%j NO es de plataforma', (permission) => {
    expect(isPlatformPermission(permission)).toBe(false);
  });

  it('coincide con los permisos de plataforma sembrados (módulo y prefijo)', () => {
    const platform = DEFAULT_PERMISSIONS.filter((permission) =>
      isPlatformPermission(permission),
    );

    expect(platform.length).toBeGreaterThan(0);
    for (const permission of platform) {
      expect(permission.module).toBe(PLATFORM_PERMISSION_MODULE);
      expect(permission.name.startsWith(PLATFORM_PERMISSION_PREFIX)).toBe(true);
    }
  });
});

describe('permisos de avisos (rediseño de Notificaciones)', () => {
  it('todo rol de sistema puede leer, marcar y borrar SUS avisos (nadie queda sin su propia campana)', () => {
    for (const role of DEFAULT_ROLES) {
      if (role.name === 'Super Administrador') continue; // recibe todos los permisos al sembrar
      expect(role.permissions).toEqual(
        expect.arrayContaining([
          'notifications.read',
          'notifications.mark-read',
          'notifications.delete',
        ]),
      );
    }
  });

  it('solo quienes pueden enviar el aviso de prueba tienen notifications.create', () => {
    const withCreate = DEFAULT_ROLES.filter((role) =>
      role.permissions.includes('notifications.create'),
    ).map((role) => role.name);
    expect(withCreate.sort()).toEqual([
      'Administrador',
      'Conserje',
      'Seguridad',
    ]);
  });

  it('las audiencias de avisos: Conserje recibe los de portería y Administrador los de administración, no al revés', () => {
    const byName = Object.fromEntries(
      DEFAULT_ROLES.map((role) => [role.name, role.permissions]),
    );
    expect(byName.Conserje).toContain(NOTIFICATIONS_RECEIVE_GATE_PERMISSION);
    expect(byName.Conserje).not.toContain(
      NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
    );
    expect(byName.Administrador).toContain(
      NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
    );
    expect(byName.Administrador).not.toContain(
      NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
    );
    for (const name of ['Residente', 'Seguridad', 'Desarrollador']) {
      expect(byName[name]).not.toContain(NOTIFICATIONS_RECEIVE_GATE_PERMISSION);
      expect(byName[name]).not.toContain(
        NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
      );
    }
  });

  it('los permisos de audiencia existen en el seed y solo `receive-gate` queda exento del no-escalamiento de roles', () => {
    const seeded = DEFAULT_PERMISSIONS.map((permission) => permission.name);
    expect(seeded).toEqual(
      expect.arrayContaining([
        NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
        NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
      ]),
    );
    expect(isAudiencePermission(NOTIFICATIONS_RECEIVE_GATE_PERMISSION)).toBe(
      true,
    );
    // SOLO `receive-gate` está exento: sin `receive-admin` no se pueden dar a
    // otros los avisos de administración.
    expect(isAudiencePermission(NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION)).toBe(
      false,
    );
    // Un permiso que sí da acceso nunca se exime.
    expect(isAudiencePermission('notifications.create')).toBe(false);
    expect(isAudiencePermission('users.delete')).toBe(false);
  });
});

describe('digital-concierge.virtual-access (acceso virtual por QR impreso)', () => {
  const NAME = 'digital-concierge.virtual-access';

  it('existe en el catálogo, no es de plataforma ni de audiencia', () => {
    const permission = DEFAULT_PERMISSIONS.find((entry) => entry.name === NAME);

    expect(permission).toMatchObject({ module: 'digital-concierge' });
    expect(isPlatformPermission(permission ?? { name: '' })).toBe(false);
    expect(isAudiencePermission(NAME)).toBe(false);
  });

  it('solo el Administrador lo recibe explícito (el Super Administrador, que los recibe todos, lo hereda); Conserje y el resto, no', () => {
    const holders = DEFAULT_ROLES.filter((role) =>
      role.permissions.includes(NAME),
    ).map((role) => role.name);

    expect(holders).toEqual(['Administrador']);
    const superAdmin = DEFAULT_ROLES.find(
      (role) => role.name === 'Super Administrador',
    );
    // Sin lista explícita: la siembra le asigna todos los permisos.
    expect(superAdmin?.permissions).toEqual([]);
  });
});
