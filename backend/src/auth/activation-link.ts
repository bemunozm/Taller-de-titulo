/** Parámetro de consulta que marca el enlace de ACTIVACIÓN (solo presentación para el frontend). */
export const ACTIVATION_INTENT_QUERY = 'intent=activate';

/**
 * `redirectTo` del enlace de ACTIVACIÓN de una cuenta nueva: la misma vista que
 * la recuperación (`/auth/new-password`) más `intent=activate`. Es un
 * indicador de presentación (el frontend muestra "crea tu contraseña" en vez
 * de "restablecer"): el token, su vigencia, las validaciones y los permisos no
 * dependen de él y el backend nunca lo lee. better-auth arma el destino final
 * con `URL.searchParams.set('token', ...)`, así que el parámetro se conserva:
 * `/auth/new-password?intent=activate&token=...`.
 *
 * El enlace de RECUPERACIÓN ("olvidé mi contraseña") no lo lleva.
 */
export function activationRedirectUrl(frontendUrl: string): string {
  return `${frontendUrl}/auth/new-password?${ACTIVATION_INTENT_QUERY}`;
}
