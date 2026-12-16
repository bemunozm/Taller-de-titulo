/**
 * Clasificador determinista del TURNO COMPLETO del visitante en la fase de
 * cierre de una llamada Live (docs/modulos/kiosco-voz-gpt-live.md, "Cierre de
 * la llamada"). Función pura, sin estado y sin efectos.
 *
 * - `farewell`: despedida fuerte ("chao", "nos vemos", "que esté bien" al
 *   final del turno...). Abre el cierre ordenado.
 * - `weak`: cortesía corta y sola ("gracias", "ok", "listo"), ≤ 4 palabras.
 *   No cuelga: solo acorta el silencio siguiente.
 * - `continue`: pregunta, marcador de continuidad o reporte de un problema
 *   ("gracias, pero la puerta no se abrió"). GANA SIEMPRE sobre lo demás.
 * - `none`: cualquier otra cosa (sin efecto sobre el cierre salvo anular un
 *   `weak` previo).
 *
 * Seguridad (ya hubo un ReDoS que tumbó el backend): el texto se trunca a
 * `MAX_FAREWELL_INPUT_LENGTH` ANTES de procesarlo y no hay expresiones
 * regulares con retroceso: solo `split` por clases de caracteres simples,
 * conjuntos de palabras y comparación de secuencias de tokens (lineal en el
 * largo del turno por la cantidad de frases). El contenido nunca se loguea.
 */

export type FarewellClass = 'farewell' | 'weak' | 'continue' | 'none';

/** Largo máximo del turno que se procesa (se trunca antes de normalizar). */
export const MAX_FAREWELL_INPUT_LENGTH = 200;

/** Un `weak` solo cuenta si el turno tiene a lo más estas palabras. */
const MAX_WEAK_WORDS = 4;

/** Interrogativos CON tilde (la transcripción los acentúa al preguntar). */
const ACCENTED_INTERROGATIVES: ReadonlySet<string> = new Set([
  'qué',
  'cómo',
  'dónde',
  'cuándo',
  'cuánto',
  'cuánta',
  'cuántos',
  'cuántas',
  'quién',
  'quiénes',
  'cuál',
  'cuáles',
]);

/**
 * Interrogativos SIN tilde que igual cuentan (ya normalizados). "que" sin
 * tilde no está: aparece en despedidas ("que esté bien").
 */
const PLAIN_INTERROGATIVES: ReadonlySet<string> = new Set([
  'como',
  'donde',
  'cuando',
  'cuanto',
  'cuanta',
  'cuantos',
  'cuantas',
  'quien',
  'quienes',
  'cual',
  'cuales',
]);

/** Marcadores de continuidad y reportes de problema (tokens normalizados). */
const CONTINUE_PHRASES: readonly (readonly string[])[] = [
  ['por', 'que'],
  ['pero'],
  ['una', 'pregunta'],
  ['otra', 'pregunta'],
  ['otra', 'cosa'],
  ['espera'],
  ['esperame'],
  ['espere'],
  ['espereme'],
  ['aguarda'],
  ['aguarde'],
  ['un', 'momento'],
  ['un', 'momentito'],
  ['momentito'],
  ['aun'],
  ['todavia'],
  ['no', 'me', 'voy'],
  ['y', 'si'],
  ['oye'],
  ['oiga'],
  ['disculpa'],
  ['disculpe'],
  // Reportes de problema.
  ['no', 'se', 'abrio'],
  ['no', 'se', 'abre'],
  ['no', 'me', 'abrio'],
  ['no', 'me', 'abren'],
  ['no', 'abre'],
  ['no', 'abrio'],
  ['no', 'abren'],
  ['sigue', 'cerrada'],
  ['sigue', 'cerrado'],
  ['esta', 'cerrada'],
  ['esta', 'cerrado'],
  ['no', 'funciona'],
  ['no', 'pasa', 'nada'],
  ['no', 'escucho'],
  ['no', 'se', 'escucha'],
  ['no', 'te', 'escucho'],
  ['no', 'puedo', 'entrar'],
  ['no', 'puedo', 'pasar'],
];

/** Despedidas fuertes en cualquier parte del turno. */
const FAREWELL_ANYWHERE: readonly (readonly string[])[] = [
  ['chao'],
  ['chau'],
  ['chaito'],
  ['chaio'],
  ['adios'],
  ['adio'],
  ['hasta', 'luego'],
  ['hasta', 'lueguito'],
  ['lueguito'],
  ['hasta', 'pronto'],
  ['hasta', 'manana'],
  ['nos', 'vemos'],
  ['bye'],
  ['bai'],
  ['baibai'],
  ['listo', 'gracias'],
  ['ya', 'gracias'],
];

/**
 * Despedidas que solo cuentan si CIERRAN el turno (seguidas a lo más de
 * cortesías de `TRAILING_FILLER`): "me voy a estacionar" no es despedida,
 * "ya me voy" sí.
 */
const FAREWELL_AT_END: readonly (readonly string[])[] = [
  ['me', 'voy'],
  ['que', 'te', 'vaya', 'bien'],
  ['que', 'le', 'vaya', 'bien'],
  ['que', 'les', 'vaya', 'bien'],
  ['que', 'este', 'bien'],
  ['que', 'esten', 'bien'],
  ['que', 'estes', 'bien'],
  ['que', 'tenga', 'buen', 'dia'],
  ['que', 'tengas', 'buen', 'dia'],
  ['que', 'tenga', 'un', 'buen', 'dia'],
  ['que', 'tengas', 'un', 'buen', 'dia'],
  ['que', 'tenga', 'buena', 'tarde'],
  ['que', 'tengas', 'buena', 'tarde'],
  ['que', 'tenga', 'buenas', 'tardes'],
  ['que', 'tenga', 'buenas', 'noches'],
  ['buen', 'dia'],
];

/**
 * Cierres de pedido que solo son despedida si CIERRAN un turno CORTO
 * (≤ `MAX_SHORT_CLOSING_WORDS`): "no, nada más, gracias" sí; "dígale que
 * soy el gásfiter, nada más" no (es un recado).
 */
const FAREWELL_SHORT_AT_END: readonly (readonly string[])[] = [
  ['eso', 'es', 'todo'],
  ['eso', 'seria', 'todo'],
  ['nada', 'mas'],
];
const MAX_SHORT_CLOSING_WORDS = 6;

/** Cortesías que pueden seguir a una despedida de fin de turno. */
const TRAILING_FILLER: ReadonlySet<string> = new Set([
  'gracias',
  'muchas',
  'mil',
  'ya',
  'po',
  'pues',
  'ok',
  'okey',
  'listo',
  'chao',
  'chau',
  'adios',
  'bye',
  'bai',
  'igualmente',
  'senor',
  'senora',
  'senorita',
  'sofia',
  'amiga',
  'tambien',
]);

/** Palabras de una cortesía corta (`weak`). "si" NO está: es un "sí necesito algo". */
const WEAK_WORDS: ReadonlySet<string> = new Set([
  'gracias',
  'muchas',
  'mil',
  'ok',
  'okey',
  'oka',
  'okay',
  'ya',
  'listo',
  'perfecto',
  'dale',
  'po',
  'pues',
  'bueno',
  'buena',
  'genial',
  'excelente',
  'vale',
  'entendido',
  'super',
]);

/** Minúsculas, sin tildes, solo letras/dígitos separados por un espacio. */
export function normalizeFarewellText(raw: string): string[] {
  const lowered = raw.slice(0, MAX_FAREWELL_INPUT_LENGTH).toLowerCase();
  const stripped = lowered.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return stripped.split(/[^a-z0-9]+/).filter((token) => token !== '');
}

/** Palabras con tildes conservadas (para los interrogativos acentuados). */
function accentedTokens(raw: string): string[] {
  return raw
    .slice(0, MAX_FAREWELL_INPUT_LENGTH)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token !== '');
}

function phraseAt(
  tokens: readonly string[],
  phrase: readonly string[],
  start: number,
): boolean {
  if (start + phrase.length > tokens.length) {
    return false;
  }
  for (let i = 0; i < phrase.length; i += 1) {
    if (tokens[start + i] !== phrase[i]) {
      return false;
    }
  }
  return true;
}

function containsPhrase(
  tokens: readonly string[],
  phrase: readonly string[],
): boolean {
  for (let start = 0; start + phrase.length <= tokens.length; start += 1) {
    if (phraseAt(tokens, phrase, start)) {
      return true;
    }
  }
  return false;
}

/** ¿La frase aparece y lo que sigue son solo cortesías? */
function endsWithPhrase(
  tokens: readonly string[],
  phrase: readonly string[],
): boolean {
  for (let start = 0; start + phrase.length <= tokens.length; start += 1) {
    if (!phraseAt(tokens, phrase, start)) {
      continue;
    }
    const rest = tokens.slice(start + phrase.length);
    if (rest.every((token) => TRAILING_FILLER.has(token))) {
      return true;
    }
  }
  return false;
}

function isContinue(raw: string, tokens: readonly string[]): boolean {
  if (raw.includes('?') || raw.includes('¿')) {
    return true;
  }
  if (accentedTokens(raw).some((token) => ACCENTED_INTERROGATIVES.has(token))) {
    return true;
  }
  if (tokens.some((token) => PLAIN_INTERROGATIVES.has(token))) {
    return true;
  }
  return CONTINUE_PHRASES.some((phrase) => containsPhrase(tokens, phrase));
}

/** Clasifica un turno completo del visitante. Ver el comentario del módulo. */
export function classifyVisitorTurn(text: string): FarewellClass {
  const raw = text.slice(0, MAX_FAREWELL_INPUT_LENGTH);
  const tokens = normalizeFarewellText(raw);
  if (tokens.length === 0) {
    return 'none';
  }
  if (isContinue(raw, tokens)) {
    return 'continue';
  }
  if (
    FAREWELL_ANYWHERE.some((phrase) => containsPhrase(tokens, phrase)) ||
    FAREWELL_AT_END.some((phrase) => endsWithPhrase(tokens, phrase)) ||
    (tokens.length <= MAX_SHORT_CLOSING_WORDS &&
      FAREWELL_SHORT_AT_END.some((phrase) => endsWithPhrase(tokens, phrase)))
  ) {
    return 'farewell';
  }
  if (
    tokens.length <= MAX_WEAK_WORDS &&
    tokens.every((token) => WEAK_WORDS.has(token))
  ) {
    return 'weak';
  }
  return 'none';
}
