import { isLoopbackHost, parseBooleanFlag } from './env.validation';

/**
 * Exposición del servidor HTTP al arrancar (Fase 4 · P9): interfaz de escucha
 * frente a TRUST_PROXY y Swagger UI. Funciones puras: main.ts las aplica y
 * loguea.
 */

/**
 * Advertencia si se confía en `X-Forwarded-For` (TRUST_PROXY > 0) y el
 * servidor escucha en una interfaz NO loopback: si el puerto se alcanza sin
 * pasar por el proxy, cualquiera falsifica `X-Forwarded-For`, elige su IP y
 * anula el límite de login por IP (la barrera contra fuerza bruta). `null`
 * si no aplica.
 */
export function trustProxyExposureWarning(
  trustProxy: false | number,
  host: string,
): string | null {
  if (trustProxy === false || trustProxy <= 0 || isLoopbackHost(host)) {
    return null;
  }
  return (
    `TRUST_PROXY=${trustProxy} y HOST=${host}: con TRUST_PROXY activo el puerto debe ser accesible solo desde el proxy (firewall) o usar HOST=127.0.0.1. ` +
    'Si se llega directo al puerto, X-Forwarded-For se puede falsificar y el límite de login por IP deja de proteger.'
  );
}

/**
 * ¿Se monta Swagger UI (`/api`)? En producción, solo con
 * `SWAGGER_ENABLED=true` (la documentación lista toda la superficie de la
 * API). Fuera de producción, sí salvo `SWAGGER_ENABLED=false`. Lee
 * `NODE_ENV` y `SWAGGER_ENABLED`. Un valor que no sea true/false lanza
 * (fail-closed; `validateEnv` ya lo rechaza).
 */
export function isSwaggerEnabled(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return parseBooleanFlag(
    'SWAGGER_ENABLED',
    env.SWAGGER_ENABLED,
    env.NODE_ENV !== 'production',
  );
}

/**
 * Tiempo que Node mantiene abierto un socket HTTP inactivo (keep-alive).
 *
 * POR QUÉ 15 s: los módulos de acceso (ESP32, arduinoWebSockets 2.7.2) abren el
 * handshake de polling de Engine.IO con `Connection: keep-alive` y mandan el
 * upgrade a WebSocket por el MISMO socket. El cuerpo del polling no termina en
 * salto de línea, así que la librería queda ~5 s en `readStringUntil('\n')`
 * hasta su timeout TCP antes de hacer el upgrade. El `keepAliveTimeout` por
 * defecto de Node también es 5 s: el servidor cerraba el socket justo antes
 * del upgrade y el módulo nunca conectaba. Debe superar con holgura esos 5 s.
 */
export const HTTP_KEEP_ALIVE_TIMEOUT_MS = 15_000;

/**
 * `headersTimeout` DEBE ser mayor que `keepAliveTimeout`: si no, Node puede
 * cerrar un socket reutilizado mientras espera los headers de la siguiente
 * request y el cliente ve un reset intermitente.
 */
export const HTTP_HEADERS_TIMEOUT_MS = HTTP_KEEP_ALIVE_TIMEOUT_MS + 1_000;

/** Lo mínimo que se ajusta de un `http.Server`. */
export interface HttpServerTimeouts {
  keepAliveTimeout: number;
  headersTimeout: number;
}

/** Aplica los timeouts del servidor HTTP (ver `HTTP_KEEP_ALIVE_TIMEOUT_MS`). */
export function applyHttpServerTimeouts(server: HttpServerTimeouts): void {
  server.keepAliveTimeout = HTTP_KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
}
