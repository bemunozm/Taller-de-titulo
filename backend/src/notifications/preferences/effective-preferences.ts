import {
  isLockedEvent,
  isUrgentEvent,
  supportsPush,
  type NotificationEventDefinition,
} from '../catalog/notification-catalog';
import {
  isWithinDoNotDisturb,
  type DoNotDisturbWindow,
} from './do-not-disturb';

/** Lo que el usuario cambió de un aviso (`null`: usa el valor de fábrica). */
export interface PreferenceOverride {
  inApp: boolean | null;
  push: boolean | null;
}

/** "No molestar" de un usuario. */
export interface DoNotDisturbSettings extends DoNotDisturbWindow {
  /** Lo urgente suena igual aunque "No molestar" esté activo. */
  allowUrgent: boolean;
}

/** Ajustes de fábrica (sin fila en `notification_settings`). */
export const DEFAULT_DO_NOT_DISTURB: DoNotDisturbSettings = {
  enabled: false,
  from: '22:00',
  to: '07:00',
  allowUrgent: true,
};

/** Valor de fábrica del canal dentro de Vigilia. */
export function inAppFactoryDefault(
  definition: NotificationEventDefinition,
): boolean {
  return definition.inApp !== 'off';
}

/** Valor de fábrica del canal con la app cerrada (`false` si no se envía así). */
export function pushFactoryDefault(
  definition: NotificationEventDefinition,
): boolean {
  return definition.push === 'on';
}

/**
 * Valor efectivo dentro de Vigilia. Un aviso bloqueado (`always`) es siempre
 * `true`, diga lo que diga una preferencia guardada.
 */
export function effectiveInApp(
  definition: NotificationEventDefinition,
  override: PreferenceOverride | undefined,
): boolean {
  if (isLockedEvent(definition)) {
    return true;
  }
  return override?.inApp ?? inAppFactoryDefault(definition);
}

/**
 * Valor efectivo con la app cerrada, SIN considerar "No molestar". Un aviso que
 * no admite el canal (`none`) es siempre `false`.
 */
export function effectivePush(
  definition: NotificationEventDefinition,
  override: PreferenceOverride | undefined,
): boolean {
  if (!supportsPush(definition)) {
    return false;
  }
  return override?.push ?? pushFactoryDefault(definition);
}

/**
 * ¿"No molestar" silencia AHORA el envío con la app cerrada de este aviso?
 * Fuera del horario nunca. Dentro: se silencia todo lo no urgente; lo urgente
 * pasa mientras el usuario mantenga "lo urgente suena igual".
 */
export function isPushSilencedByDoNotDisturb(
  definition: NotificationEventDefinition,
  settings: DoNotDisturbSettings,
  now: Date,
): boolean {
  if (!isWithinDoNotDisturb(settings, now)) {
    return false;
  }
  return !(isUrgentEvent(definition) && settings.allowUrgent);
}
