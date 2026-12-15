/**
 * Etiqueta legible de un equipo ("Chrome en Windows") a partir del user agent.
 *
 * Parser ACOTADO a propósito: el user agent lo manda el cliente, así que se
 * recorta antes de mirarlo y solo se usan búsquedas de subcadena (sin regex
 * con cuantificadores sobre el texto: costo lineal y pequeño aunque venga
 * basura). Nunca falla: lo que no reconoce se llama "Navegador" / "equipo".
 */

/** Largo máximo del user agent que se examina. */
export const MAX_USER_AGENT_LENGTH = 512;

const FALLBACK_LABEL = 'Navegador desconocido';

function browserOf(ua: string): string | null {
  // Orden: los derivados de Chromium incluyen "Chrome/" y "Safari/".
  if (ua.includes('Edg/') || ua.includes('EdgA/') || ua.includes('EdgiOS/')) {
    return 'Edge';
  }
  if (ua.includes('OPR/') || ua.includes('Opera')) {
    return 'Opera';
  }
  if (ua.includes('SamsungBrowser/')) {
    return 'Samsung Internet';
  }
  if (ua.includes('Firefox/') || ua.includes('FxiOS/')) {
    return 'Firefox';
  }
  if (ua.includes('Chrome/') || ua.includes('CriOS/')) {
    return 'Chrome';
  }
  if (ua.includes('Safari/')) {
    return 'Safari';
  }
  return null;
}

function systemOf(ua: string): string | null {
  // iPad/iPhone antes que "Mac OS X" (los iOS la incluyen) y Android antes que Linux.
  if (ua.includes('iPhone')) {
    return 'iPhone';
  }
  if (ua.includes('iPad')) {
    return 'iPad';
  }
  if (ua.includes('Android')) {
    return 'Android';
  }
  if (ua.includes('Windows')) {
    return 'Windows';
  }
  if (ua.includes('Mac OS X') || ua.includes('Macintosh')) {
    return 'Mac';
  }
  if (ua.includes('CrOS')) {
    return 'ChromeOS';
  }
  if (ua.includes('Linux')) {
    return 'Linux';
  }
  return null;
}

export function describeUserAgent(
  userAgent: string | null | undefined,
): string {
  const ua = (userAgent ?? '').slice(0, MAX_USER_AGENT_LENGTH);
  const browser = browserOf(ua);
  const system = systemOf(ua);
  if (browser && system) {
    return `${browser} en ${system}`;
  }
  if (browser) {
    return browser;
  }
  if (system) {
    return `Equipo ${system}`;
  }
  return FALLBACK_LABEL;
}
