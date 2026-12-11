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
export const BIOMETRIC_CONSENT_TEXT_VERSION = '1.1';

/**
 * Texto canónico (español) que la persona acepta al dar su consentimiento.
 *
 * Versión `1.1`: precisa quién más puede ver los resultados (el equipo que
 * opera la plataforma, por soporte), la comparación entre cuentas para detectar
 * duplicados, el plazo real de borrado (el de conservación de imágenes del
 * condominio), la bitácora de auditoría de las revisiones, el borrado de los
 * resultados al revocar y la ubicación de los servidores (Unión Europea).
 * La `1.0` (hash en `PUBLISHED_TEXT_HASHES` del spec) quedó sin aceptar por
 * nadie pero se conserva en la lista. TODO CAMBIO DE ESTE TEXTO EXIGE UNA
 * VERSIÓN NUEVA y una entrada nueva en esa lista.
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
  'Para qué se usa: mi rostro se compara con el de las personas que cruzan el acceso peatonal de mi condominio, para ver si el sistema me reconoce. Por ahora el resultado solo lo ve la administración, para medir cómo funciona el sistema: no lo ven los conserjes ni otros residentes. El reconocimiento no abre puertas ni portones ni decide nada por sí solo. Un administrador puede confirmar a mano si la persona que cruzó era yo. También pueden ver esos resultados, por razones de soporte, las personas del equipo que opera la plataforma. Además, mi rostro se compara con los rostros registrados por otras cuentas del condominio, para detectar registros duplicados.',
  '',
  'Qué se guarda de cada comparación: si el sistema me reconoció (y, si un administrador lo revisa, si confirmó que era yo), junto con números de parecido, la fecha, la cámara y la foto del paso. De quien el sistema no reconoce no se guarda a qué residente se parecía: solo queda que no hubo reconocimiento y un número de parecido. Todo esto se borra junto con la foto del paso, es decir, al cumplirse el plazo de conservación de imágenes de mi condominio (30 días por defecto; no es una cifra fija). De cada revisión que hace un administrador queda registro en la bitácora de auditoría de quién la hizo, sin mi identidad. Si revoco esta autorización, se borran los resultados asociados a mí.',
  '',
  'Puedo revocar esta autorización cuando quiera, desde Mi perfil, en Reconocimiento en el acceso. Al revocarla se borran de inmediato mis códigos y recortes. También puedo borrar tomas sueltas.',
  '',
  'Dónde se guardan: mis datos se guardan en servidores ubicados fuera de Chile, en la Unión Europea.',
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
