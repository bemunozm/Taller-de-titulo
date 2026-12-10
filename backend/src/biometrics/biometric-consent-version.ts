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
 * sin una versión nueva.
 */
export const BIOMETRIC_CONSENT_TEXT_VERSION = '1.0';

/** Texto canónico (español) que la persona acepta al dar su consentimiento. */
export const BIOMETRIC_CONSENT_TEXT = [
  'Autorización para registrar mi rostro',
  '',
  'Autorizo a la administración de mi condominio a registrar mi propio rostro, capturado en este momento con la cámara de mi dispositivo, para que el sistema de control de acceso pueda reconocerme.',
  '',
  'Declaro que soy mayor de 18 años y que la persona que aparece en las fotos soy yo y nadie más.',
  '',
  'Esta autorización es voluntaria: puedo negarme y seguir usando el resto del sistema con normalidad.',
  '',
  'Qué se guarda: por cada toma, un código numérico del rostro (no se puede convertir de vuelta en la foto) y un recorte pequeño del rostro. La foto original no se guarda.',
  '',
  'Para qué se usa: solo para reconocerme como residente de este condominio. Por sí solo, el reconocimiento de mi rostro no abre puertas ni portones.',
  '',
  'Puedo revocar esta autorización cuando quiera, desde esta misma pantalla. Al revocarla se borran de inmediato mis códigos y recortes. También puedo borrar tomas sueltas.',
].join('\n');

/** SHA-256 (hex) de un texto de consentimiento, en UTF-8. */
export function consentTextSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Hash del texto vigente: queda guardado como evidencia al otorgar el consentimiento. */
export const BIOMETRIC_CONSENT_TEXT_SHA256 = consentTextSha256(
  BIOMETRIC_CONSENT_TEXT,
);
