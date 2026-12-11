import { createHash } from 'node:crypto';

/**
 * Versión VIGENTE del texto de consentimiento biométrico. Único lugar donde
 * vive junto con el texto: el servicio la compara con la que aceptó la
 * persona y expone versión y texto en `GET /biometrics/me`
 * (`consentTextVersion`, `consentText`) para que la pantalla muestre
 * EXACTAMENTE lo que se firma.
 *
 * Al cambiarla, quien aceptó una versión anterior pasa a `consent.current:
 * false` y `enrolled: false` hasta que acepte de nuevo (`POST
 * /biometrics/me/consent`); sus poses NO se purgan solas (al aceptar otra vez
 * se conservan y pasan al consentimiento nuevo).
 *
 * CAMBIAR EL TEXTO EXIGE SUBIR LA VERSIÓN: `biometric-consent-version.spec.ts`
 * fija el hash del texto de cada versión publicada y falla si el texto cambia
 * sin una versión nueva. (Excepción única, ya agotada: ver la nota del texto.)
 */
export const BIOMETRIC_CONSENT_TEXT_VERSION = '1.0';

/**
 * Texto canónico (español) que la persona acepta al dar su consentimiento.
 *
 * POR QUÉ ESTE TEXTO SE CORRIGIÓ SIN SUBIR LA VERSIÓN: la versión `1.0` nunca
 * la aceptó nadie (la función `FACE_ENROLLMENT_ENABLED` jamás se encendió en
 * ningún ambiente), así que no existe un consentimiento firmado con la redacción
 * anterior. Se corrigieron afirmaciones inexactas (dónde se revoca, qué mide la
 * caducidad por inactividad, que hoy el rostro solo se registra) y se agregó la
 * constancia que se guarda. A PARTIR DEL PRIMER DESPLIEGUE CON LA FUNCIÓN
 * ENCENDIDA, TODO CAMBIO DE ESTE TEXTO EXIGE UNA VERSIÓN NUEVA (y una entrada
 * nueva en `PUBLISHED_TEXT_HASHES` del spec): quien aceptó `1.0` firmó ese texto.
 */
export const BIOMETRIC_CONSENT_TEXT = [
  'Autorización para registrar mi rostro',
  '',
  'Autorizo a la administración de mi condominio a registrar mi propio rostro, capturado en este momento con la cámara de mi dispositivo.',
  '',
  'Declaro que soy mayor de 18 años y que la persona que aparece en las fotos soy yo y nadie más.',
  '',
  'Esta autorización es voluntaria: puedo negarme y seguir usando el resto del sistema con normalidad.',
  '',
  'Qué se guarda: por cada toma, un código numérico del rostro (no es una foto) y un recorte pequeño del rostro. La foto original no se guarda. También queda constancia de esta autorización: la fecha, la versión de este texto, mi edad registrada y la dirección IP y el navegador desde los que la di. Si la revoco, la IP y el navegador se conservan un plazo limitado y después se borran; el resto de la constancia no me identifica por sí solo.',
  '',
  'Para qué se usa: hoy mi rostro solo se registra; todavía no se usa para reconocerme. El reconocimiento en el acceso se habilitará más adelante y, cuando exista, se usará solo para reconocerme como residente de este condominio. Por sí solo, el reconocimiento de mi rostro no abre puertas ni portones.',
  '',
  'Puedo revocar esta autorización cuando quiera, desde Mi perfil, en Reconocimiento en el acceso. Al revocarla se borran de inmediato mis códigos y recortes. También puedo borrar tomas sueltas.',
  '',
  'Si pasan 365 días sin actividad registrada, la autorización caduca y mi rostro se borra. El sistema no mide mi último ingreso exacto: cuenta desde la más reciente de estas fechas: esta autorización, mi última toma o la última vez que usé el sistema con una sesión vigente.',
].join('\n');

/** SHA-256 (hex) de un texto de consentimiento, en UTF-8. */
export function consentTextSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Hash del texto vigente: queda guardado como evidencia al otorgar el consentimiento. */
export const BIOMETRIC_CONSENT_TEXT_SHA256 = consentTextSha256(
  BIOMETRIC_CONSENT_TEXT,
);
