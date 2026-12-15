import type { Camera } from './entities/camera.entity';

/** Permiso que da la vista COMPLETA (administración) de las cámaras. */
export const CAMERA_ADMIN_PERMISSION = 'cameras.update';

/** Permiso para ENCENDER o cambiar el análisis (patentes y Guardián) de una cámara. */
export const CAMERA_ENABLE_IA_PERMISSION = 'cameras.enable-ia';

/** Quien crea o edita una cámara: lo único que hace falta saber es qué permisos tiene. */
export interface CameraAnalysisActor {
  permissionNames: ReadonlySet<string>;
}

/** Roles del usuario autenticado tal como los deja `AuthGuard` (con permisos). */
export interface CameraActor {
  roles?: Array<
    | string
    | {
        id: string;
        name?: string;
        permissions?: Array<{ name: string }>;
      }
  >;
}

/**
 * Vista reducida de una cámara para quien NO administra cámaras (por ejemplo
 * el Residente): solo lo que necesita el visor. Sin zonas del Guardián, línea
 * de paso, configuración LPR, flags de IA ni roles.
 */
export interface CameraSummary {
  id: string;
  name: string;
  location: string | null;
  mountPath: string;
  active: boolean;
  registeredInMediamtx: boolean;
  /** La app puede pedir el sub-stream (calidad normal) de esta cámara; nunca expone la URL de origen. */
  hasSubStream: boolean;
}

/** Ids de los roles del actor (acepta ids sueltos o roles poblados). */
export function roleIdsOf(actor: CameraActor | null | undefined): string[] {
  return (actor?.roles ?? []).map((role) =>
    typeof role === 'string' ? role : role.id,
  );
}

/**
 * `true` si alguno de los roles dados está asignado a la cámara
 * (`camera_roles`). Criterio único de `CameraViewGuard` (WHEP) y de los
 * listados filtrados de `GET /cameras`.
 */
export function isCameraAssignedToRoles(
  camera: Pick<Camera, 'roles'>,
  roleIds: readonly string[],
): boolean {
  if (roleIds.length === 0) return false;
  const cameraRoleIds = (camera.roles ?? []).map((role) => role.id);
  return roleIds.some((roleId) => cameraRoleIds.includes(roleId));
}

export function toCameraSummary(
  camera: Camera,
  hasSubStream: boolean,
): CameraSummary {
  return {
    id: camera.id,
    name: camera.name,
    location: camera.location ?? null,
    mountPath: camera.mountPath,
    active: camera.active,
    registeredInMediamtx: camera.registeredInMediamtx,
    hasSubStream,
  };
}
