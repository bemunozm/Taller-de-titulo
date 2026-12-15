import type { AccessRequirement } from '@/helpers/accessRequirement'
import { SETTINGS_MODULES, type SettingsModule } from '@/components/settings/settingsModules'
import { usePermissions } from './usePermissions'

/** Módulos de Configuración que la persona puede abrir, en el orden de la portada. */
export function useSettingsModules(): SettingsModule[] {
  const { hasPermission, hasAnyPermission, hasAllPermissions, hasRole, hasAnyRole, isSuperAdmin } = usePermissions()

  const meets = (requirement: AccessRequirement): boolean =>
    (!requirement.permission || hasPermission(requirement.permission)) &&
    (!requirement.anyPermission || hasAnyPermission(...requirement.anyPermission)) &&
    (!requirement.allPermissions || hasAllPermissions(...requirement.allPermissions)) &&
    (!requirement.role || hasRole(requirement.role)) &&
    (!requirement.anyRole || hasAnyRole(...requirement.anyRole)) &&
    (!requirement.superAdminOnly || isSuperAdmin)

  return SETTINGS_MODULES.filter((module) => meets(module.requires))
}
