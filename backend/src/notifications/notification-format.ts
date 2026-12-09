import { NOTIFICATIONS_TIME_ZONE } from './preferences/do-not-disturb';

/**
 * Fecha y hora para el texto de un aviso, SIEMPRE en horario de Chile: el
 * servidor corre en UTC y `toLocaleString('es-CL')` sin zona mostraría la hora
 * del servidor.
 */
export function formatNoticeDateTime(date: Date): string {
  return date.toLocaleString('es-CL', {
    timeZone: NOTIFICATIONS_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/**
 * Texto ÚNICO de "visita vencida": lo usan la carga perezosa (`VisitsService`)
 * y el cron (`ExpirationService`); antes cada uno tenía su propio texto para el
 * mismo hecho.
 */
export function visitExpiredMessage(
  visitorName: string,
  validUntil: Date,
): string {
  return `La visita de ${visitorName} venció. Era válida hasta ${formatNoticeDateTime(validUntil)}.`;
}
