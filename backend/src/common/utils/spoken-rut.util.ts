import { formatRut } from './chilean-format.util';

/**
 * RUT dictado por voz: la transcripción llega como "veintiún millones ciento
 * noventa y nueve mil ciento treinta y ocho guion cero", "21 199 138 raya 0",
 * "12.345.678 guion ka" o dígito por dígito. Este módulo lo lleva a
 * `CUERPO-DV` de forma determinista, antes de la validación del dominio
 * (`chilean-format.util.ts`), que sigue siendo la autoridad (módulo 11).
 */

/** Un RUT en palabras ("ochocientos ochenta y ocho mil ... guion ka") cabe holgado en 120. */
export const SPOKEN_RUT_MAX_LENGTH = 120;

const SPOKEN_UNITS: Readonly<Record<string, number>> = {
  cero: 0,
  uno: 1,
  un: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciseis: 16,
  diecisiete: 17,
  dieciocho: 18,
  diecinueve: 19,
  veinte: 20,
  veintiuno: 21,
  veintiun: 21,
  veintiuna: 21,
  veintidos: 22,
  veintitres: 23,
  veinticuatro: 24,
  veinticinco: 25,
  veintiseis: 26,
  veintisiete: 27,
  veintiocho: 28,
  veintinueve: 29,
};

const SPOKEN_TENS: Readonly<Record<string, number>> = {
  treinta: 30,
  cuarenta: 40,
  cincuenta: 50,
  sesenta: 60,
  setenta: 70,
  ochenta: 80,
  noventa: 90,
};

const SPOKEN_HUNDREDS: Readonly<Record<string, number>> = {
  cien: 100,
  ciento: 100,
  doscientos: 200,
  trescientos: 300,
  cuatrocientos: 400,
  quinientos: 500,
  seiscientos: 600,
  setecientos: 700,
  ochocientos: 800,
  novecientos: 900,
};

const SPOKEN_SKIPPED: ReadonlySet<string> = new Set([
  'punto',
  'puntos',
  'coma',
  'y',
  'con',
]);
const SPOKEN_DV_MARKERS: ReadonlySet<string> = new Set([
  'guion',
  'raya',
  'menos',
]);
const SPOKEN_K: ReadonlySet<string> = new Set(['k', 'ka', 'kah']);

type SpokenToken =
  | { kind: 'digits'; value: string }
  | { kind: 'digitWord'; value: string; word: string }
  | { kind: 'number'; word: string }
  | { kind: 'marker' }
  | { kind: 'k' };

function classifySpokenToken(token: string): SpokenToken | 'skip' | null {
  if (/^\d+$/.test(token)) return { kind: 'digits', value: token };
  if (token === '-' || SPOKEN_DV_MARKERS.has(token)) return { kind: 'marker' };
  if (SPOKEN_SKIPPED.has(token)) return 'skip';
  if (SPOKEN_K.has(token)) return { kind: 'k' };
  const unit = SPOKEN_UNITS[token];
  if (unit !== undefined) {
    return unit < 10
      ? { kind: 'digitWord', value: String(unit), word: token }
      : { kind: 'number', word: token };
  }
  if (
    SPOKEN_TENS[token] !== undefined ||
    SPOKEN_HUNDREDS[token] !== undefined ||
    token === 'mil' ||
    token === 'millon' ||
    token === 'millones'
  ) {
    return { kind: 'number', word: token };
  }
  return null;
}

/**
 * Valor de una cantidad en palabras ("veintiún millones ciento noventa y
 * nueve mil ciento treinta y ocho" -> 21199138). `null` si la gramática no
 * calza (marcadores repetidos o fuera de orden, grupos mayores a 999).
 * Lineal: una pasada sobre los tokens.
 */
function parseSpokenNumber(words: readonly string[]): number | null {
  let millions = 0;
  let thousands = 0;
  let current = 0;
  let sawMillion = false;
  let sawThousand = false;
  for (const word of words) {
    const part =
      SPOKEN_UNITS[word] ?? SPOKEN_TENS[word] ?? SPOKEN_HUNDREDS[word];
    if (part !== undefined) {
      current += part;
      if (current > 999) return null;
    } else if (word === 'millon' || word === 'millones') {
      if (sawMillion || sawThousand) return null;
      sawMillion = true;
      millions = current === 0 ? 1 : current;
      current = 0;
    } else if (word === 'mil') {
      if (sawThousand) return null;
      sawThousand = true;
      thousands = current === 0 ? 1 : current;
      current = 0;
    } else {
      return null;
    }
  }
  return millions * 1_000_000 + thousands * 1_000 + current;
}

function isSimpleDigit(
  token: SpokenToken,
): token is Extract<SpokenToken, { kind: 'digits' | 'digitWord' }> {
  return token.kind === 'digits' || token.kind === 'digitWord';
}

/** Cuerpo (sin DV): cifras/palabras sueltas concatenadas, o una cantidad compuesta. */
function spokenBody(tokens: readonly SpokenToken[]): string | null {
  if (tokens.length === 0) return null;
  if (tokens.every(isSimpleDigit)) {
    return tokens.map((token) => token.value).join('');
  }
  const words: string[] = [];
  for (const token of tokens) {
    if (token.kind === 'number' || token.kind === 'digitWord') {
      words.push(token.word);
    } else {
      return null; // cifras mezcladas con palabras compuestas: ambiguo
    }
  }
  const value = parseSpokenNumber(words);
  return value === null || value <= 0 ? null : String(value);
}

function spokenDv(tokens: readonly SpokenToken[]): string | null {
  if (tokens.length !== 1) return null;
  const token = tokens[0];
  if (token.kind === 'k') return 'K';
  if (token.kind === 'digitWord') return token.value;
  if (token.kind === 'digits' && token.value.length === 1) return token.value;
  return null;
}

/**
 * Normaliza un RUT tal como lo transcribe la voz a `CUERPO-DV`
 * ("12345678-5"). Cubre "guion"/"raya"/"-" antes del DV, "punto"/"coma" y
 * espacios entre grupos, "k"/"ka" como K, dígitos dictados uno a uno y
 * cantidades en palabras.
 *
 * Conservador: solo transforma si TODOS los tokens son reconocidos y hay al
 * menos una palabra. Con solo cifras/puntuación, o con una palabra
 * desconocida (un pasaporte), devuelve la entrada intacta para que
 * `looksLikeRut`/`isValidPassport` decidan. Acotado (120 caracteres) y lineal
 * (una tokenización y una pasada por los tokens, sin regex anidados).
 */
export function normalizeSpokenRut(raw: string): string {
  const original = raw.trim();
  if (original.length === 0 || original.length > SPOKEN_RUT_MAX_LENGTH) {
    return original;
  }
  const folded = original.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const rawTokens = folded.match(/[a-z]+|\d+|-/g) ?? [];

  const tokens: SpokenToken[] = [];
  let usedWord = false;
  let markerIndex = -1;
  for (const rawToken of rawTokens) {
    const kind = classifySpokenToken(rawToken);
    if (kind === null) return original;
    if (kind === 'skip') {
      usedWord = true;
      continue;
    }
    if (kind.kind === 'marker') {
      if (markerIndex !== -1) return original;
      markerIndex = tokens.length;
      if (rawToken !== '-') usedWord = true;
    } else if (kind.kind !== 'digits') {
      usedWord = true;
    }
    tokens.push(kind);
  }
  if (!usedWord) return original;

  if (markerIndex !== -1) {
    const body = spokenBody(tokens.slice(0, markerIndex));
    const dv = spokenDv(tokens.slice(markerIndex + 1));
    return body === null || dv === null ? original : `${body}-${dv}`;
  }

  const last = tokens[tokens.length - 1];
  if (last?.kind === 'k') {
    const body = spokenBody(tokens.slice(0, -1));
    return body === null ? original : `${body}-K`;
  }
  // Sin separador ni K: solo cifras sueltas, el último dígito es el DV.
  if (!tokens.every(isSimpleDigit)) return original;
  const digits = spokenBody(tokens);
  return digits !== null && digits.length >= 2
    ? `${digits.slice(0, -1)}-${digits.slice(-1)}`
    : original;
}

/**
 * Lo que se entendió, para que la voz se lo relea al visitante dígito por
 * dígito ("21.199.138 guion 0"). Solo se usa en la respuesta de la tool al
 * modelo cuando el RUT no valida.
 */
export function describeUnderstoodRut(normalized: string): string {
  const formatted = formatRut(normalized);
  const dash = formatted.lastIndexOf('-');
  if (dash === -1) return formatted;
  const body = formatted.slice(0, dash);
  const dv = formatted.slice(dash + 1);
  return `${body} guion ${dv} (dígito a dígito: ${body.replace(/\./g, '').split('').join(' ')}, guion, ${dv})`;
}
