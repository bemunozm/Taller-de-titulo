import { type CanActivate, Injectable } from '@nestjs/common';
import { TenantContextService } from './tenant-context.service';
import { assertPlatformSuperAdmin } from './tenant-context.util';

/**
 * Exige super-admin de plataforma (403 si no), además del permiso de la ruta:
 * un permiso se puede asignar por error a otro rol; el rol de plataforma no.
 * Va DESPUÉS de `AuthGuard` (necesita la sesión).
 */
@Injectable()
export class PlatformSuperAdminGuard implements CanActivate {
  constructor(private readonly tenantContext: TenantContextService) {}

  async canActivate(): Promise<boolean> {
    assertPlatformSuperAdmin(await this.tenantContext.getContext());
    return true;
  }
}
