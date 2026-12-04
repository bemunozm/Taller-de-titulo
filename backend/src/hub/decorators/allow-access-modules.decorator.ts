import { SetMetadata } from '@nestjs/common';

/** Clave de metadata que lee `HubAuthGuard`. */
export const ALLOW_ACCESS_MODULES_KEY = 'hub:allow-access-modules';

/**
 * Lista blanca EXPLÍCITA de rutas HTTP que aceptan la credencial de un módulo
 * de acceso (ESP32 con `accessType` vehicular|pedestrian). Hoy solo
 * `GET /hubs/firmware/:file`.
 *
 * Fail-closed: el módulo se despliega sellado y su credencial puede
 * extraerse (flash sin cifrar, WLAN en claro). Por eso solo sirve para el
 * socket `/hub` y para bajar su firmware; en cualquier otra ruta protegida por
 * credencial de hub, `HubAuthGuard` responde 403 salvo que la ruta (o su
 * controlador) lleve este decorador. Una ruta nueva queda denegada por defecto.
 */
export const AllowAccessModules = (): ClassDecorator & MethodDecorator =>
  SetMetadata(ALLOW_ACCESS_MODULES_KEY, true);
