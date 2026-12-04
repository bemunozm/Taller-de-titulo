import {
  ForbiddenException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { BrowserSessionGuard } from '../common/http/browser-session.guard';
import { PlatformSuperAdminGuard } from '../common/tenant/platform-super-admin.guard';
import type { TenantContextService } from '../common/tenant/tenant-context.service';

const ctx = (request: object): ExecutionContext =>
  ({
    switchToHttp: () => ({ getRequest: () => request }),
  }) as unknown as ExecutionContext;

describe('BrowserSessionGuard (anti-CSRF)', () => {
  const guard = (frontendUrl: string | null = 'https://app.test/ruta') =>
    new BrowserSessionGuard({
      get: () => frontendUrl ?? undefined,
    } as unknown as ConfigService);

  const request = (headers: Record<string, string>, method = 'POST') => ({
    method,
    headers,
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])('%s: no exige nada', (method) => {
    expect(guard().canActivate(ctx(request({}, method)))).toBe(true);
  });

  it.each(['POST', 'PATCH', 'PUT', 'DELETE'])(
    '%s con JSON y el Origin del frontend (con ruta en FRONTEND_URL): pasa',
    (method) => {
      expect(
        guard().canActivate(
          ctx(
            request(
              {
                'content-type': 'application/json; charset=UTF-8',
                origin: 'https://app.test',
              },
              method,
            ),
          ),
        ),
      ).toBe(true);
    },
  );

  it.each([
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x',
    'text/plain',
    '',
  ])('Content-Type %p: 415', (contentType) => {
    const headers: Record<string, string> = { origin: 'https://app.test' };
    if (contentType) {
      headers['content-type'] = contentType;
    }

    expect(() => guard().canActivate(ctx(request(headers)))).toThrow(
      UnsupportedMediaTypeException,
    );
  });

  it.each([
    undefined,
    'null',
    'https://evil.test',
    'http://app.test',
    'https://app.test.evil.com',
  ])('Origin %p: 403', (origin) => {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (origin !== undefined) {
      headers.origin = origin;
    }

    expect(() => guard().canActivate(ctx(request(headers)))).toThrow(
      ForbiddenException,
    );
  });

  it.each([null, 'no es una url'])(
    'sin FRONTEND_URL válida (%p): deniega todo (fail-closed)',
    (frontendUrl) => {
      expect(() =>
        guard(frontendUrl).canActivate(
          ctx(
            request({
              'content-type': 'application/json',
              origin: 'https://app.test',
            }),
          ),
        ),
      ).toThrow(ForbiddenException);
    },
  );
});

describe('PlatformSuperAdminGuard', () => {
  const guard = (isSuperAdmin: boolean) =>
    new PlatformSuperAdminGuard({
      getContext: () => Promise.resolve({ isSuperAdmin, organizationId: null }),
    } as unknown as TenantContextService);

  it('super-admin: pasa', async () => {
    await expect(guard(true).canActivate()).resolves.toBe(true);
  });

  it('cualquier otro (aunque tenga el permiso platform.manage-hubs): 403', async () => {
    await expect(guard(false).canActivate()).rejects.toThrow(
      ForbiddenException,
    );
  });
});
