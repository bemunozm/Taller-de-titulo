import {
  DEFAULT_PERMISSIONS,
  PLATFORM_PERMISSION_MODULE,
  PLATFORM_PERMISSION_PREFIX,
  isPlatformPermission,
} from './default-permissions.constant';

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
