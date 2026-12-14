/**
 * Conversión del texto legal publicado (markdown del frontend,
 * `frontend/src/legal/documents/05-autorizacion-tratamiento-biometrico.md`) al
 * texto plano que el backend firma y entrega (`BIOMETRIC_CONSENT_TEXT`).
 *
 * Es una función PURA usada solo por los tests: la página pública y el texto
 * aceptado no pueden divergir (ver `biometric-consent-markdown.contract.spec.ts`).
 * El texto que se firma sigue siendo el literal de `biometric-consent-version.ts`
 * (su hash queda fijado por versión); aquí solo se prueba que coincide con el md.
 *
 * Reglas:
 *  - el primer bloque es el título;
 *  - los párrafos se separan por una línea en blanco;
 *  - se quitan los énfasis (`**x**`, `*x*`);
 *  - los ítems de lista (anidados incluidos) pasan a líneas `• ...` dentro de UN
 *    solo bloque (la pantalla separa bloques por línea en blanco y respeta los
 *    saltos de línea con `white-space: pre-line`, que además colapsa la sangría);
 *  - los tokens `{{clave}}` (plazos que la página pública toma de la configuración
 *    del condominio) se reemplazan por el valor POR DEFECTO que ya dice el texto
 *    firmado (`CONSENT_TOKEN_VALUES`, derivado de `RETENTION_PERIODS`); un token
 *    desconocido es un error;
 *  - los marcadores `[[NOMBRE]]` no se pueden resolver en el servidor: cada uno
 *    se reemplaza con una frase neutra que no necesita el dato
 *    (`CONSENT_PLACEHOLDER_SUBSTITUTIONS`); si queda alguno, es un error.
 */

import { RETENTION_PERIODS } from '../config/env.validation';

/** Encabezado de la sección que firma la persona. */
export const ACCEPTED_TEXT_HEADING = 'Texto que acepta la persona';

/**
 * Sustituciones de marcadores, aplicadas en orden sobre el texto ya sin énfasis.
 * Cada frase original (con sus marcadores) se reemplaza ENTERA para que la
 * redacción quede gramatical.
 */
export const CONSENT_PLACEHOLDER_SUBSTITUTIONS: ReadonlyArray<
  readonly [from: string, to: string]
> = [
  [
    'la comunidad de copropietarios del condominio [[COMUNIDAD_NOMBRE]] (RUT [[COMUNIDAD_RUT]]), representada por su administración. Contacto: [[CORREO_PRIVACIDAD]].',
    'la comunidad de copropietarios de mi condominio, representada por su administración. Contacto: la administración de mi condominio.',
  ],
  [
    '[[OPERADOR_RAZON_SOCIAL]] (RUT [[OPERADOR_RUT]]) opera la plataforma Vigilia por encargo',
    'el operador de la plataforma Vigilia la opera por encargo',
  ],
  [' ([[REGION_ALMACENAMIENTO_IMAGENES]])', ''],
  [
    'en un plazo de [[PLAZO_RESPALDOS]]',
    'en el plazo de rotación de respaldos que indica la Política de Privacidad',
  ],
  [
    'También puedo pedirlo a la administración en [[CORREO_PRIVACIDAD]].',
    'También puedo pedirlo a la administración de mi condominio.',
  ],
  [
    'Puedo ejercerlos gratis en [[CORREO_PRIVACIDAD]], con respuesta',
    'Puedo ejercerlos gratis ante la administración de mi condominio, con respuesta',
  ],
];

/**
 * Valor por defecto de cada token `{{clave}}` del documento. Los plazos salen de
 * `RETENTION_PERIODS` (no se duplican a mano); el plazo de respuesta a los
 * derechos es el legal: 30 días corridos (Ley 21.719).
 */
export const CONSENT_TOKEN_VALUES: Readonly<Record<string, string>> = {
  'retention.images': String(
    RETENTION_PERIODS.RETENTION_IMAGES_DAYS.defaultDays,
  ),
  'retention.faceInactive': String(
    RETENTION_PERIODS.RETENTION_BIOMETRICS_INACTIVE_DAYS.defaultDays,
  ),
  'retention.faceConsentEvidence': String(
    RETENTION_PERIODS.RETENTION_BIOMETRIC_EVIDENCE_DAYS.defaultDays,
  ),
  rightsResponseDays: '30',
};

/** Tokens `{{clave}}` presentes en un texto. */
export function findTokens(text: string): string[] {
  return Array.from(new Set(text.match(/\{\{[\w.]+\}\}/g) ?? []));
}

/** Marcadores `[[X]]` presentes en un texto. */
export function findPlaceholders(text: string): string[] {
  return Array.from(new Set(text.match(/\[\[[A-Z0-9_]+\]\]/g) ?? []));
}

/** Extrae la sección aceptada: desde su `##` hasta el siguiente `###`/`##`/`---`. */
export function extractAcceptedSection(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex(
    (line) => line.trim() === `## ${ACCEPTED_TEXT_HEADING}`,
  );
  if (start === -1) {
    throw new Error(`No se encontró la sección "${ACCEPTED_TEXT_HEADING}"`);
  }
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3}\s/.test(line) || line.trim() === '---') break;
    body.push(line);
  }
  return body.join('\n');
}

function stripEmphasis(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1');
}

/** Convierte la sección aceptada del markdown al texto plano que se firma. */
export function convertAcceptedSectionToPlainText(markdown: string): string {
  const section = extractAcceptedSection(markdown);
  const blocks: string[][] = [];
  let current: string[] | null = null;
  for (const raw of section.split('\n')) {
    // Se omiten las notas de revisión legal (blockquotes).
    if (/^\s*>/.test(raw)) continue;
    if (raw.trim() === '') {
      current = null;
      continue;
    }
    const item = /^\s*[-*]\s+(.*)$/.exec(raw);
    const line = item ? `• ${item[1].trim()}` : raw.trim();
    if (!current) {
      current = [];
      blocks.push(current);
    }
    current.push(line);
  }
  let text = stripEmphasis(
    blocks.map((block) => block.join('\n')).join('\n\n'),
  );
  for (const [from, to] of CONSENT_PLACEHOLDER_SUBSTITUTIONS) {
    text = text.split(from).join(to);
  }
  for (const token of findTokens(text)) {
    const key = token.slice(2, -2);
    const value = CONSENT_TOKEN_VALUES[key];
    if (value === undefined) {
      throw new Error(`Token sin valor por defecto: ${token}`);
    }
    text = text.split(token).join(value);
  }
  const left = findPlaceholders(text);
  if (left.length > 0) {
    throw new Error(`Marcadores sin sustitución: ${left.join(', ')}`);
  }
  return text;
}
