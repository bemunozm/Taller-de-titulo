import { METRICS_TIME_ZONE } from '../../dashboard/metrics/metrics.constants';

/**
 * Limits of the voice calls placed from a visitor's phone (virtual kiosk,
 * docs/modulos/kiosco-virtual.md). Constants in code on purpose: no new
 * environment variables.
 */

/**
 * Calls a client IP (IPv6: its /64) may actually START inside the window: only
 * attempts that passed every check and went on to create the call count.
 */
export const VIRTUAL_CALL_MAX_STARTS_PER_IP = 3;
/**
 * REJECTED attempts (house not available, line busy, daily cap) a client IP may
 * make inside the window. Looser than the start limit, so a mistyped house
 * behind a shared IP (CGNAT) does not lock a legitimate visitor out, and still
 * low enough that the answers cannot be used to enumerate houses at speed.
 */
export const VIRTUAL_CALL_MAX_REJECTIONS_PER_IP = 10;
/**
 * Calls a client IP (IPv6: its /64) may start per calendar day (Chile). It
 * bounds how much of the condominium's daily cap one network can use.
 */
export const VIRTUAL_CALL_MAX_STARTS_PER_IP_PER_DAY = 6;
/** Window of both per-IP limits. */
export const VIRTUAL_CALL_IP_WINDOW_MS = 10 * 60_000;
/** Client IPs with call attempts kept in memory (each counter). */
export const VIRTUAL_CALL_MAX_TRACKED_IPS = 10_000;

/** Visitor calls in progress (or being created) per condominium at once. */
export const VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB = 2;

/** Calls a condominium accepts through the virtual kiosk per calendar day. */
export const VIRTUAL_CALL_DAILY_CAP_PER_ORG = 60;

/** Time zone that defines that calendar day (Chile, same as the metrics). */
export const VIRTUAL_CALL_DAY_TIME_ZONE = METRICS_TIME_ZONE;

/** Calls to the SAME house through the virtual kiosk inside the window. */
export const VIRTUAL_CALL_MAX_PER_HOUSE = 3;
export const VIRTUAL_CALL_HOUSE_WINDOW_MS = 30 * 60_000;

/** Rejected call attempts (all phones of a condominium) that alert the gate staff. */
export const VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD = 10;
/** Window of those rejections; also the minimum time between two such alerts. */
export const VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS = 10 * 60_000;

/** Minimum time between two "daily cap reached" alerts of a condominium. */
export const VIRTUAL_CALL_DAILY_ALERT_WINDOW_MS = 12 * 60 * 60_000;

/** Condominiums with alert state kept in memory (each map). */
export const VIRTUAL_CALL_LIMITER_MAX_ORGS = 1_000;

/** `/visitor` socket: connections per client IP (or IPv6 /64). */
export const VISITOR_SOCKET_MAX_PER_IP = 6;
/** `/visitor` socket: connections per condominium (virtual hub). */
export const VISITOR_SOCKET_MAX_PER_HUB = 40;
/** `/visitor` socket: connections per visitor session (tab reload overlap). */
export const VISITOR_SOCKET_MAX_PER_VISITOR = 2;
/** `/visitor` socket: rejected handshakes per IP inside the window before it is blocked. */
export const VISITOR_SOCKET_MAX_FAILURES_PER_IP = 20;
export const VISITOR_SOCKET_FAILURE_WINDOW_MS = 10 * 60_000;
/** `/visitor` socket: IPs with failures kept in memory. */
export const VISITOR_SOCKET_MAX_TRACKED_IPS = 10_000;

/** Messages shown to the visitor (the frontend tells them apart by `code`). */
export const VIRTUAL_CALL_DEVICE_BUSY_MESSAGE =
  'Ya tienes una llamada en curso desde este teléfono.';
export const VIRTUAL_CALL_LINE_BUSY_MESSAGE =
  'La línea está ocupada, intenta en un momento.';
export const VIRTUAL_CALL_DAILY_LIMIT_MESSAGE =
  'Por hoy no es posible llamar desde este acceso; pide ayuda en portería.';
/** Same answer for an unknown house, a house without residents or a house over its cap. */
export const VIRTUAL_CALL_HOUSE_UNAVAILABLE_MESSAGE =
  'No fue posible llamar a esa casa en este momento; pide ayuda en portería.';
export const VIRTUAL_CALL_TOO_MANY_MESSAGE =
  'Demasiadas llamadas desde esta conexión. Intenta en unos minutos.';
