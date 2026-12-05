import { registerDecorator } from 'class-validator';

/**
 * Instante ISO 8601 con hora y zona (`2026-12-04T23:40:00.000Z` o con
 * desfase `+03:00`). No se usa `IsDateString`/`IsISO8601` solos: aceptan
 * fechas-semana ISO que `Date` no sabe leer, y `new Date()` desborda en
 * silencio un día imposible (`2026-02-31` -> 3 de marzo). Acá se exige el
 * formato, se valida el calendario y se comprueba que `Date` lo interprete.
 * Largo acotado antes de la regex (sin retroceso: recorrido lineal).
 */
const ISO_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-](\d{2}):(\d{2}))$/;

const MAX_ISO_INSTANT_LENGTH = 40;

export function isIsoInstant(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_ISO_INSTANT_LENGTH) {
    return false;
  }
  const match = ISO_INSTANT.exec(value);
  if (!match) return false;

  const [year, month, day, hour, minute] = match
    .slice(1, 6)
    .map((part) => Number(part));
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const offsetHour = match[8] === undefined ? 0 : Number(match[8]);
  const offsetMinute = match[9] === undefined ? 0 : Number(match[9]);

  if (
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    return false;
  }
  // Día real del calendario (sin desbordar al mes siguiente).
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

/** `@IsIsoInstant()`: valida con `isIsoInstant`. */
export function IsIsoInstant(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    registerDecorator({
      name: 'isIsoInstant',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: `${String(propertyKey)} debe ser una fecha ISO 8601 con hora y zona (p. ej. 2026-12-04T23:40:00.000Z)`,
      },
      validator: {
        validate: (value: unknown): boolean => isIsoInstant(value),
      },
    });
  };
}
