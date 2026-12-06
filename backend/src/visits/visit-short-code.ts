import { randomInt } from 'node:crypto';

/**
 * Código corto de una visita: la alternativa ESCRITA al QR (el QR es un hash
 * de 32 caracteres que nadie puede teclear).
 *
 * Alfabeto de 31 símbolos sin los confundibles (`0 O 1 I L`): 31^8 ≈ 8,5e11
 * combinaciones. Es una credencial de acceso igual que `qrCode`: se oculta,
 * se anula y se redacta con la misma regla (ver `presentVisit`,
 * `retention-sql.ts` y `pii-redaction.ts`).
 */
export const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const SHORT_CODE_LENGTH = 8;

/** Intentos máximos al asignar un código antes de rendirse (colisión única). */
export const SHORT_CODE_MAX_ATTEMPTS = 5;

/** Largo máximo del texto que `normalizeShortCode` procesa (acota el costo). */
const MAX_INPUT_LENGTH = 64;

const SHORT_CODE_PATTERN = new RegExp(
  `^[${SHORT_CODE_ALPHABET}]{${SHORT_CODE_LENGTH}}$`,
);

/** Genera un código aleatorio con un generador criptográfico. */
export function generateShortCode(): string {
  let code = '';
  for (let i = 0; i < SHORT_CODE_LENGTH; i += 1) {
    code += SHORT_CODE_ALPHABET[randomInt(SHORT_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Forma canónica de un código tecleado: mayúsculas, sin guiones ni espacios
 * (`k7m2-x9pq` → `K7M2X9PQ`). No valida el alfabeto (ver `isShortCode`). El
 * texto se acota antes de procesarlo: la entrada viene del cliente.
 */
export function normalizeShortCode(input: string): string {
  return input.slice(0, MAX_INPUT_LENGTH).replace(/[\s-]/g, '').toUpperCase();
}

/** ¿Es exactamente un código corto (8 símbolos del alfabeto)? Sin normalizar. */
export function isShortCode(input: string): boolean {
  return SHORT_CODE_PATTERN.test(input);
}
