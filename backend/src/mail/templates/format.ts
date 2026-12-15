/** Zona horaria con la que se muestran fecha y hora en los avisos (no hay una por condominio). */
export const DEFAULT_MAIL_TIME_ZONE = 'America/Santiago';

/** Largo máximo de un nombre de otra persona dentro de un correo. */
export const MAX_NAME_LENGTH = 60;

/** Nombre genérico de quien agregó a la persona a su hogar (si el suyo no sirve). */
export const GENERIC_HOUSEHOLD_MEMBER = 'Una persona de tu hogar';

/**
 * Neutraliza lo que un cliente de correo convertiría en enlace dentro de un
 * texto que escribió OTRA persona: una URL con esquema (`http://x.cl`), un
 * dominio con extensión (`evil.com`, `www.sitio.cl`) o una dirección de
 * correo (`a@b.cl`). Un nombre legítimo con puntos ('Parque S.A.', 'Dr.
 * Pérez') no cambia: solo se toca un punto que une dos palabras y deja una
 * extensión de 2 a 24 letras ASCII ('evil.com'), o que sigue a 'www'. Se
 * rompe el esquema (`[:]//`), ese punto (`[.]`) y la arroba (`[at]`). El HTML
 * se escapa aparte.
 */
export function neutralizeLinks(text: string): string {
  return text
    .replace(/:\/\//g, '[:]//')
    .replace(/@/g, '[at]')
    .replace(/(?<=\bwww)\./gi, '[.]')
    .replace(
      /(?<=[\p{L}\p{N}-])\.(?=[A-Za-z]{2,24}(?![\p{L}\p{N}-]))/gu,
      '[.]',
    );
}

/** Una sola línea: sin saltos ni caracteres de control (asuntos y nombres). */
export function singleLine(text: string): string {
  return text
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Quita control (`Cc`) y formato (`Cf`: bidi, ancho cero) y colapsa espacios. */
function stripInvisible(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Texto libre escrito por una persona (un comentario, el contexto técnico del
 * navegador), listo para un correo o para validar su largo: NFC; saltos de línea
 * normalizados a `\n` (CRLF, CR, NEL, separadores de línea y de párrafo); sin
 * caracteres de control (`Cc`; tabulación, tabulación vertical y salto de página pasan a espacio), de formato (`Cf`:
 * bidi, ancho cero, etiquetas) ni sustitutos sueltos (`Cs`); espacios al final de
 * cada línea fuera y no más de una línea en blanco seguida. Con
 * `multiline: false` todo queda en UNA línea. No toca el HTML (se escapa aparte)
 * ni neutraliza enlaces. Es idempotente.
 */
export function freeTextForMail(
  text: string,
  options: { multiline?: boolean } = {},
): string {
  const lines = text
    .normalize('NFC')
    .replace(/\r\n|[\r\u0085\p{Zl}\p{Zp}]/gu, '\n')
    .replace(/[\t\v\f]/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, (char) => (char === '\n' ? char : ''))
    .split('\n')
    .map((line) => line.trim());
  if (options.multiline !== true) {
    return lines
      .filter((line) => line.length > 0)
      .join(' ')
      .replace(/ {2,}/g, ' ');
  }
  const kept: string[] = [];
  for (const line of lines) {
    if (line === '' && (kept.length === 0 || kept[kept.length - 1] === '')) {
      continue;
    }
    kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1] === '') {
    kept.pop();
  }
  return kept.join('\n');
}

/** Recorta a `MAX_NAME_LENGTH` caracteres (por puntos de código, sin partir uno). */
function limitLength(text: string): string {
  const characters = Array.from(text);
  return characters.length <= MAX_NAME_LENGTH
    ? text
    : characters.slice(0, MAX_NAME_LENGTH).join('').trim();
}

/** 5 o más dígitos seguidos (en cualquier alfabeto): parece un RUT, teléfono o código. */
const LONG_DIGIT_RUN = /\p{Nd}{5,}/u;

/**
 * Nombre de una PERSONA que escribió otra (o ella misma) listo para ir en un
 * correo, o `null` si no sirve (vacío tras sanear o con 5+ dígitos seguidos):
 * solo letras de cualquier alfabeto (con sus marcas), espacios y ' - .; sin
 * caracteres de control ni de formato (bidi, ancho cero); espacios colapsados;
 * hasta 60 caracteres; y sin nada que un cliente convierta en enlace.
 */
export function personNameForMail(text: string): string | null {
  const visible = stripInvisible(text);
  if (LONG_DIGIT_RUN.test(visible)) {
    return null;
  }
  const letters = visible
    .replace(/’/g, "'")
    .replace(/[^\p{L}\p{M}\s'.-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const limited = limitLength(letters);
  return limited.length > 0 ? neutralizeLinks(limited) : null;
}

/** Igual que `personNameForMail`, con un texto de reemplazo si no sirve. */
export function personNameOr(text: string, fallback: string): string {
  return personNameForMail(text) ?? fallback;
}

/**
 * Nombre de un LUGAR (condominio) escrito por la plataforma: como el de una
 * persona pero admite dígitos y `& , ( )` ('Condominio Los Aromos 2').
 */
export function placeNameForMail(text: string): string | null {
  const visible = stripInvisible(text);
  if (LONG_DIGIT_RUN.test(visible)) {
    return null;
  }
  const cleaned = visible
    .replace(/’/g, "'")
    .replace(/[^\p{L}\p{M}\p{Nd}\s'.,&()-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const limited = limitLength(cleaned);
  return limited.length > 0 ? neutralizeLinks(limited) : null;
}

/**
 * Dirección enmascarada para avisarle a OTRA persona que la cuenta ahora usa
 * esa dirección, sin regalarla: `m•••@g•••.com`. Enmascara el usuario Y el
 * dominio (deja la extensión final). Sin forma de correo: `•••`.
 */
export function maskEmailForNotice(email: string): string {
  const MASK = '•••';
  const value = email.trim();
  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) {
    return MASK;
  }
  const domain = value.slice(at + 1);
  const lastDot = domain.lastIndexOf('.');
  const label = lastDot > 0 ? domain.slice(0, lastDot) : domain;
  const extension = lastDot > 0 ? domain.slice(lastDot) : '';
  return `${value.charAt(0)}${MASK}@${label.charAt(0)}${MASK}${extension}`;
}

/**
 * "vence en 72 horas" -> "3 días": días enteros cuando la vigencia es múltiplo
 * de 24 h, horas en otro caso.
 */
export function formatLinkTtl(hours: number): string {
  if (hours >= 24 && hours % 24 === 0) {
    const days = hours / 24;
    return days === 1 ? '1 día' : `${days} días`;
  }
  return hours === 1 ? '1 hora' : `${hours} horas`;
}

/**
 * "11 de diciembre de 2026, 15:42 (hora de Chile)". Fecha inválida o zona
 * desconocida: cae a `America/Santiago`; nunca lanza.
 */
export function formatMailDateTime(
  date: Date,
  timeZone: string = DEFAULT_MAIL_TIME_ZONE,
): string {
  // Built from parts: the separator between date and time that `format()`
  // emits changes with the ICU version of the runtime (", " vs " a las ").
  const format = (zone: string): string => {
    const parts = new Intl.DateTimeFormat('es-CL', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
    }).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((item) => item.type === type)?.value ?? '';
    return `${part('day')} de ${part('month')} de ${part('year')}, ${part('hour')}:${part('minute')}`;
  };
  let zone = timeZone;
  let formatted: string;
  try {
    formatted = format(zone);
  } catch {
    zone = DEFAULT_MAIL_TIME_ZONE;
    try {
      formatted = format(zone);
    } catch {
      return 'fecha no disponible';
    }
  }
  return zone === DEFAULT_MAIL_TIME_ZONE
    ? `${formatted} (hora de Chile)`
    : `${formatted} (${zone})`;
}
