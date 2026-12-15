import { escapeHtml, safeHttpUrl } from '../../common/utils/escape-html.util';
import type { MailAttachment, MailContext, RenderedEmail } from '../mail.types';
import { personNameForMail, singleLine } from './format';

/**
 * Plantilla ÚNICA de todos los correos de Vigilia.
 *
 * HTML de correo robusto: tablas, estilos en línea, ancho máximo de 600 px,
 * fuente del sistema, sin flex/grid ni fuentes web ni imágenes de fondo, botón
 * "a prueba de balas" (tabla + enlace con padding) y el enlace repetido como
 * texto. Variante oscura por `prefers-color-scheme` (Apple Mail y otros); los
 * clientes que la ignoran (Gmail, Outlook) muestran la clara, que es la que
 * va en los estilos en línea.
 *
 * Funciones puras: datos -> `{ subject, html, text }`. Todo valor dinámico se
 * escapa aquí; los textos de OTRAS personas (nombres, condominio) deben llegar
 * ya pasados por `safePersonText` desde la plantilla que los usa.
 */

/** Colores (tokens del frontend, `frontend/src/index.css`). */
const COLOR = {
  brand: '#0a78ba',
  fg: '#0b1f33',
  muted: '#4a5b6e',
  border: '#d5dee7',
  page: '#f4f7fa',
  surface: '#ffffff',
  detail: '#f4f7fa',
} as const;

const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Helvetica, Arial, sans-serif";

const SECURITY_FOOTER =
  'Nadie de Vigilia te pedirá tu contraseña por correo, teléfono ni mensajes.';

/** Pie legal común (docs legales 06 §E): enlaza la política de privacidad. */
const PRIVACY_FOOTER_LABEL = 'Cómo tratamos tus datos:';
const PRIVACY_POLICY_PATH = '/privacy-policy';

export interface EmailAction {
  label: string;
  url: string;
}

export interface EmailDetail {
  label: string;
  value: string;
  /**
   * El valor puede tener varias líneas (un texto escrito por una persona): en
   * el HTML cada salto de línea sale como `<br>` (el texto ya escapado) y en
   * el texto plano el valor va en las líneas siguientes a la etiqueta.
   */
  multiline?: boolean;
}

export interface EmailSpec {
  subject: string;
  /** Texto de vista previa de la bandeja de entrada (oculto en el cuerpo). */
  preheader: string;
  heading: string;
  /**
   * Nombre de la persona: se saluda con "Hola <nombre>,". Llega CRUDO: la
   * plantilla lo sanea (`personNameForMail`); si no sirve, no hay saludo.
   */
  greetingName?: string;
  /** Uno o dos párrafos cortos. */
  paragraphs: readonly string[];
  /** Datos puntuales (p. ej. fecha y hora) en un recuadro. */
  details?: readonly EmailDetail[];
  /** Párrafos que van DESPUÉS del recuadro (p. ej. "Si no fuiste tú..."). */
  closing?: readonly string[];
  /** La única acción principal, si la hay. */
  action?: EmailAction;
  /** Notas breves bajo la acción (p. ej. la vigencia del enlace). */
  afterAction?: readonly string[];
  /** QR en línea (adjunto `cid`) con su código escrito de respaldo. */
  qr?: { attachment: MailAttachment; shortCode: string | null };
  /** Por qué recibe el correo. */
  footerReason: string;
  /**
   * Aviso de datos para quien no creó su relación con Vigilia (p. ej. la
   * visita, cuyos datos entregó un residente: fuente, finalidad, plazo y
   * derechos; Ley 21.719 art. 14 ter). Va en el pie, tras `footerReason`.
   */
  dataNotice?: string;
  /**
   * "Si no fuiste tú..." cuando aplica. Va en el CUERPO (después de la acción),
   * no en el pie gris: es lo que la persona debe leer si no reconoce el cambio.
   */
  ifNotYou?: string;
}

/** El enlace de la acción de un correo no es una URL http(s) válida. */
export class InvalidEmailActionError extends Error {
  constructor() {
    super('El enlace de la acción del correo no es una URL http(s) válida');
    this.name = 'InvalidEmailActionError';
  }
}

/** Nombre ya saneado para el saludo, o `undefined` si no sirve. */
function greetingNameOf(spec: EmailSpec): string | undefined {
  return spec.greetingName
    ? (personNameForMail(spec.greetingName) ?? undefined)
    : undefined;
}

/** URL pública base sin `/` final, o `null` si no es http(s). */
function normalizeBaseUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/**
 * Enlace a la política de privacidad del frontend, o `null` si la URL base
 * no es http(s) (el pie sale igual, sin enlace).
 */
function privacyPolicyUrl(ctx: MailContext): string | null {
  const baseUrl = normalizeBaseUrl(ctx.frontendUrl);
  return baseUrl ? `${baseUrl}${PRIVACY_POLICY_PATH}` : null;
}

/** URL http(s) válida y normalizada, o `null`. */
function normalizeHttpUrl(value: string): string | null {
  return safeHttpUrl(value) === '#' ? null : new URL(value).toString();
}

function paragraphHtml(text: string): string {
  return `<p class="em-text" style="margin:0 0 16px 0;font-family:${FONT_STACK};font-size:16px;line-height:24px;color:${COLOR.fg};">${escapeHtml(text)}</p>`;
}

function logoHtml(baseUrl: string | null): string {
  const fallbackStyle = `font-family:${FONT_STACK};font-size:22px;line-height:46px;font-weight:700;color:${COLOR.brand};`;
  if (!baseUrl) {
    return `<div style="${fallbackStyle}">Vigilia</div>`;
  }
  const common = `width="160" height="46" alt="Vigilia"`;
  const lightSrc = escapeHtml(`${baseUrl}/email/logo.png`);
  const darkSrc = escapeHtml(`${baseUrl}/email/logo-dark.png`);
  return (
    `<img class="logo-light" src="${lightSrc}" ${common} style="display:block;width:160px;height:46px;border:0;outline:none;text-decoration:none;${fallbackStyle}">` +
    `<img class="logo-dark" src="${darkSrc}" ${common} style="display:none;max-height:0;overflow:hidden;mso-hide:all;width:160px;height:46px;border:0;outline:none;text-decoration:none;${fallbackStyle}">`
  );
}

/** Valor de un recuadro: escapado y, si es multilínea, con `<br>` por salto de línea. */
function detailValueHtml(detail: EmailDetail): string {
  const escaped = escapeHtml(detail.value);
  return detail.multiline ? escaped.replace(/\r\n|\r|\n/g, '<br>') : escaped;
}

function detailsHtml(details: readonly EmailDetail[]): string {
  const rows = details
    .map(
      (detail) =>
        `<tr><td style="padding:10px 16px;font-family:${FONT_STACK};">` +
        `<div class="em-muted" style="font-size:13px;line-height:18px;color:${COLOR.muted};">${escapeHtml(detail.label)}</div>` +
        `<div class="em-text" style="font-size:16px;line-height:24px;font-weight:600;color:${COLOR.fg};">${detailValueHtml(detail)}</div>` +
        `</td></tr>`,
    )
    .join('');
  return (
    `<table role="presentation" class="em-detail" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLOR.detail}" style="margin:0 0 20px 0;background-color:${COLOR.detail};border:1px solid ${COLOR.border};border-radius:8px;">` +
    rows +
    `</table>`
  );
}

function actionHtml(action: EmailAction, url: string): string {
  const label = escapeHtml(action.label);
  const href = safeHttpUrl(url);
  return (
    `<table role="presentation" class="em-btn-table" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px 0;">` +
    `<tr><td align="center" bgcolor="${COLOR.brand}" style="background-color:${COLOR.brand};border-radius:8px;">` +
    `<a href="${href}" target="_blank" class="em-btn" style="display:inline-block;padding:14px 28px;font-family:${FONT_STACK};font-size:16px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">${label}</a>` +
    `</td></tr></table>` +
    `<p class="em-muted" style="margin:0 0 6px 0;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${COLOR.muted};">Si el botón no funciona, copia y pega este enlace en tu navegador:</p>` +
    `<p style="margin:0 0 20px 0;font-family:${FONT_STACK};font-size:13px;line-height:20px;word-break:break-all;"><a class="em-link" href="${href}" target="_blank" style="color:${COLOR.brand};text-decoration:underline;">${escapeHtml(url)}</a></p>`
  );
}

function qrHtml(qr: NonNullable<EmailSpec['qr']>): string {
  const code = qr.shortCode
    ? `<p class="em-text" style="margin:12px 0 0 0;font-family:${FONT_STACK};font-size:14px;line-height:22px;color:${COLOR.fg};text-align:center;">¿No puedes mostrar el QR? Dicta o escribe este código:<br><strong style="font-size:20px;letter-spacing:2px;">${escapeHtml(qr.shortCode)}</strong></p>`
    : '';
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px 0;"><tr><td align="center">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:12px;border:1px solid ${COLOR.border};border-radius:8px;">` +
    `<img src="cid:${escapeHtml(qr.attachment.cid)}" width="200" height="200" alt="Código QR de tu visita" style="display:block;width:200px;height:200px;border:0;">` +
    `</td></tr></table>${code}</td></tr></table>`
  );
}

const DARK_MODE_CSS = `
@media (prefers-color-scheme: dark) {
  .em-page { background-color: #07121e !important; }
  .em-card { background-color: #0e1c2b !important; border-color: #1f3347 !important; }
  .em-text { color: #e6eef6 !important; }
  .em-muted { color: #9fb0c2 !important; }
  .em-detail { background-color: #13273a !important; border-color: #1f3347 !important; }
  .em-link { color: #4cc7f8 !important; }
  .em-rule { border-color: #1f3347 !important; }
  .logo-light { display: none !important; max-height: 0 !important; overflow: hidden !important; }
  .logo-dark { display: block !important; max-height: none !important; overflow: visible !important; }
}
@media only screen and (max-width: 620px) {
  .em-pad { padding-left: 20px !important; padding-right: 20px !important; }
  .em-btn-table { width: 100% !important; }
  .em-btn { display: block !important; text-align: center !important; }
}`;

function buildHtml(
  spec: EmailSpec,
  ctx: MailContext,
  actionUrl: string | null,
): string {
  const baseUrl = normalizeBaseUrl(ctx.frontendUrl);
  const greetingName = greetingNameOf(spec);
  const greeting = greetingName ? paragraphHtml(`Hola ${greetingName},`) : '';
  const paragraphs = spec.paragraphs.map(paragraphHtml).join('');
  const details = spec.details?.length ? detailsHtml(spec.details) : '';
  const closing = (spec.closing ?? []).map(paragraphHtml).join('');
  const qr = spec.qr ? qrHtml(spec.qr) : '';
  const action =
    spec.action && actionUrl ? actionHtml(spec.action, actionUrl) : '';
  const afterAction = (spec.afterAction ?? [])
    .map(
      (note) =>
        `<p class="em-muted" style="margin:0 0 12px 0;font-family:${FONT_STACK};font-size:14px;line-height:22px;color:${COLOR.muted};">${escapeHtml(note)}</p>`,
    )
    .join('');
  const footerLine = (text: string): string =>
    `<p class="em-muted" style="margin:0 0 8px 0;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${COLOR.muted};">${escapeHtml(text)}</p>`;
  const ifNotYou = spec.ifNotYou ? paragraphHtml(spec.ifNotYou) : '';
  const policyUrl = privacyPolicyUrl(ctx);
  const privacyLine = policyUrl
    ? `<p class="em-muted" style="margin:0 0 8px 0;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${COLOR.muted};">${escapeHtml(PRIVACY_FOOTER_LABEL)} <a class="em-link" href="${safeHttpUrl(policyUrl)}" target="_blank" style="color:${COLOR.brand};text-decoration:underline;">${escapeHtml(policyUrl)}</a></p>`
    : '';
  const footer = [
    footerLine(spec.footerReason),
    spec.dataNotice ? footerLine(spec.dataNotice) : '',
    privacyLine,
    footerLine(SECURITY_FOOTER),
  ].join('');
  const filler = '&nbsp;&zwnj;'.repeat(40);

  return `<!DOCTYPE html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(spec.subject)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
img { -ms-interpolation-mode: bicubic; }
${DARK_MODE_CSS}
</style>
</head>
<body class="em-page" style="margin:0;padding:0;width:100%;background-color:${COLOR.page};">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:${COLOR.page};">${escapeHtml(spec.preheader)}${filler}</div>
<table role="presentation" class="em-page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLOR.page}" style="background-color:${COLOR.page};">
<tr><td align="center" style="padding:32px 16px;">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
<tr><td class="em-card em-pad" bgcolor="${COLOR.surface}" style="background-color:${COLOR.surface};border:1px solid ${COLOR.border};border-radius:12px;padding:32px 40px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="left" style="padding:0 0 24px 0;">${logoHtml(baseUrl)}</td></tr>
<tr><td align="left">
<h1 class="em-text" style="margin:0 0 16px 0;font-family:${FONT_STACK};font-size:26px;line-height:32px;font-weight:700;color:${COLOR.fg};">${escapeHtml(spec.heading)}</h1>
${greeting}${paragraphs}${details}${closing}${qr}${action}${afterAction}${ifNotYou}
</td></tr>
</table>
</td></tr>
<tr><td class="em-pad" align="left" style="padding:20px 40px 0 40px;">
${footer}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
}

function buildText(
  spec: EmailSpec,
  actionUrl: string | null,
  ctx: MailContext,
): string {
  const lines: string[] = [spec.heading, ''];
  const greetingName = greetingNameOf(spec);
  if (greetingName) {
    lines.push(`Hola ${greetingName},`, '');
  }
  for (const paragraph of spec.paragraphs) {
    lines.push(paragraph, '');
  }
  for (const detail of spec.details ?? []) {
    lines.push(
      detail.multiline
        ? `${detail.label}:\n${detail.value}\n`
        : `${detail.label}: ${detail.value}`,
    );
  }
  if (spec.details?.length) {
    lines.push('');
  }
  for (const paragraph of spec.closing ?? []) {
    lines.push(paragraph, '');
  }
  if (spec.qr) {
    lines.push('Tu código QR va adjunto a este correo.');
    if (spec.qr.shortCode) {
      lines.push(
        `Si no puedes mostrarlo, dicta o escribe este código: ${spec.qr.shortCode}`,
      );
    }
    lines.push('');
  }
  if (spec.action && actionUrl) {
    lines.push(`${spec.action.label}:`, actionUrl, '');
  }
  for (const note of spec.afterAction ?? []) {
    lines.push(note);
  }
  if (spec.afterAction?.length) {
    lines.push('');
  }
  if (spec.ifNotYou) {
    lines.push(spec.ifNotYou, '');
  }
  lines.push('--');
  lines.push(spec.footerReason);
  if (spec.dataNotice) {
    lines.push(spec.dataNotice);
  }
  const policyUrl = privacyPolicyUrl(ctx);
  if (policyUrl) {
    lines.push(`${PRIVACY_FOOTER_LABEL} ${policyUrl}`);
  }
  lines.push(SECURITY_FOOTER, 'Vigilia');
  return lines.join('\n');
}

/** Arma el correo completo (asunto, HTML y texto plano) a partir del contenido. */
export function renderEmail(spec: EmailSpec, ctx: MailContext): RenderedEmail {
  const actionUrl = spec.action ? normalizeHttpUrl(spec.action.url) : null;
  if (spec.action && actionUrl === null) {
    // Un correo con acción sin enlace válido no sirve (la persona no podría
    // completar el paso): falla como un fallo de envío, no sale sin botón.
    throw new InvalidEmailActionError();
  }
  const subject = singleLine(spec.subject);
  const normalized: EmailSpec = { ...spec, subject };
  return {
    subject,
    html: buildHtml(normalized, ctx, actionUrl),
    text: buildText(normalized, actionUrl, ctx),
    ...(spec.qr ? { attachments: [spec.qr.attachment] } : {}),
  };
}
