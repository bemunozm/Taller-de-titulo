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
export const BIOMETRIC_CONSENT_TEXT_VERSION = '2.0';

/**
 * Texto canónico (español) que la persona acepta al dar su consentimiento.
 *
 * Versión `2.0` (Ley 21.719): es la conversión a texto plano de la sección
 * "Texto que acepta la persona" de
 * `frontend/src/legal/documents/05-autorizacion-tratamiento-biometrico.md`
 * (la que muestra la página pública). `biometric-consent-markdown.contract.spec.ts`
 * falla si divergen. Los marcadores `[[...]]` del documento (comunidad, RUT,
 * correo de privacidad, operador, región de imágenes, plazo de respaldos) no se
 * pueden resolver en el servidor: se sustituyen por frases neutras que no
 * necesitan el dato (ver `CONSENT_PLACEHOLDER_SUBSTITUTIONS` en
 * `consent-markdown.ts`). La `1.1` la aceptaron usuarios reales y la `1.0`
 * nadie; sus hashes viven en `PUBLISHED_TEXT_HASHES` del spec. TODO CAMBIO DE
 * ESTE TEXTO EXIGE UNA VERSIÓN NUEVA y una entrada nueva en esa lista.
 */
export const BIOMETRIC_CONSENT_TEXT = [
  'Autorización para registrar y comparar mi rostro',
  '',
  '1. Quién trata mis datos.',
  '',
  '• Responsable: la comunidad de copropietarios de mi condominio, representada por su administración. Contacto: la administración de mi condominio.',
  '• Encargado: el operador de la plataforma Vigilia la opera por encargo de la comunidad y solo según sus instrucciones.',
  '',
  '2. Qué autorizo. Autorizo que se registre mi propio rostro, capturado en este momento con la cámara de mi dispositivo, y que se use para las finalidades que se describen abajo. Mi rostro es un dato sensible (biométrico) y esta autorización es expresa.',
  '',
  '3. Es voluntario. Puedo no autorizarlo y seguir usando todo el resto del sistema con normalidad. Negarme no tiene ninguna consecuencia para mí.',
  '',
  '4. Declaraciones. Declaro que soy mayor de 18 años y que la persona que aparece en las fotos soy yo y nadie más.',
  '',
  '5. Cómo funciona el sistema.',
  '',
  '• Tomo entre 3 y 5 fotos de mi rostro en distintas posiciones.',
  '• Por cada toma, el sistema calcula un código numérico del rostro (512 números, también llamado plantilla biométrica). Ese código no es una foto y no permite reconstruirla.',
  '• El sistema guarda ese código y un recorte pequeño del rostro (112 × 112 píxeles), alineado.',
  '• La foto original no se guarda.',
  '• El código lo calculan modelos de reconocimiento facial que funcionan en los servidores de la plataforma, sin enviar mi rostro a servicios de inteligencia artificial de otras empresas.',
  '',
  '6. Para qué se usa. Solo para estas finalidades:',
  '',
  '• a) Reconocerme en el acceso, en modo de prueba. Cuando la administración activa la comparación en una cámara de acceso peatonal del condominio, el sistema compara el rostro de las personas que cruzan con los rostros registrados, para ver si me reconoce.',
  '• Por ahora, el resultado no abre puertas ni portones, no avisa a nadie y no decide nada sobre mí.',
  '• Solo sirve para medir si el sistema acierta.',
  '• Un administrador puede confirmar a mano si la persona que cruzó era yo.',
  '• b) Detectar registros duplicados. El sistema compara mi rostro con los de otras cuentas del condominio para detectar si una misma persona se registró dos veces. La administración solo ve los nombres de las dos cuentas, su unidad y su hogar, y un número de parecido, nunca imágenes ni códigos.',
  '',
  'Mi rostro no se usa para ninguna otra finalidad. En particular:',
  '',
  '• no se usa para entrenar ni ajustar sistemas;',
  '• no se usa para seguir mis movimientos fuera de las cámaras de acceso donde está activa la comparación;',
  '• no se entrega a terceros.',
  '',
  'Si algún día el reconocimiento llegara a abrir accesos o a tener otro efecto, se me pedirá una autorización nueva.',
  '',
  '7. Qué se guarda de cada comparación.',
  '',
  '• Si el sistema me reconoce: queda que fui yo (y, si un administrador lo revisa, lo que confirmó), con números de parecido, la fecha, la cámara y la foto del paso.',
  '• Si el sistema no reconoce a alguien: no queda a qué residente se parecía.',
  '• Plazo: todo esto se borra junto con la foto del paso, al cumplirse el plazo de conservación de imágenes del condominio (30 días por defecto).',
  '• Auditoría: cada revisión de un administrador queda registrada en la bitácora de auditoría.',
  '',
  '8. Quién puede ver mis datos.',
  '',
  '• La administración y el soporte del encargado pueden ver que autoricé el registro, la fecha y cuántas tomas tengo, nunca mis imágenes ni mis códigos.',
  '• Los resultados de la comparación los ve solo la administración con permiso de revisión, y el soporte del encargado.',
  '• Los conserjes, los guardias y los demás residentes no ven nada de esto.',
  '',
  '9. Dónde se guardan.',
  '',
  '• Los códigos y los resultados de la comparación se guardan en la base de datos de la plataforma, en servidores de netcup GmbH en Alemania (Unión Europea).',
  '• Los recortes se guardan en el almacenamiento privado de imágenes de Cloudflare R2.',
  '• Ambos están fuera de Chile. La garantía de esa transferencia son las cláusulas contractuales de protección de datos que el encargado tiene con cada proveedor (art. 28), como explica la sección de transferencias internacionales de la Política de Privacidad.',
  '',
  '10. Por cuánto tiempo.',
  '',
  '• Mientras esta autorización esté vigente.',
  '• Si pasan 365 días sin actividad registrada, la autorización caduca y mi rostro se borra. Se cuenta desde la más reciente de estas fechas: esta autorización, mi última toma o la última vez que usé el sistema con una sesión vigente.',
  '• Mi rostro también se borra si mi cuenta se da de baja o se anonimiza, o si mi edad registrada pasa a ser menor de 18 años.',
  '',
  '11. Cómo revoco esta autorización.',
  '',
  '• Puedo revocarla cuando quiera, sin dar razones, en Mi perfil → Reconocimiento en el acceso, con un solo botón. También puedo pedirlo a la administración de mi condominio.',
  '• Al revocar se borran de inmediato mis códigos, mis recortes y los resultados de comparación asociados a mí. Si el almacenamiento falla en ese momento, el recorte se borra en el barrido del día siguiente.',
  '• Las copias de respaldo de la base de datos pueden conservar mis códigos hasta que la copia caduque, en el plazo de rotación de respaldos que indica la Política de Privacidad. No se usan para nada más.',
  '• La revocación no afecta lo tratado antes de ella.',
  '• También puedo borrar tomas sueltas.',
  '',
  '12. Constancia de esta autorización.',
  '',
  '• Queda constancia de la fecha, la versión de este texto, su resumen criptográfico, mi edad registrada, mi declaración de mayoría de edad y la dirección IP y el navegador desde los que la di.',
  '• Si la revoco, la constancia queda marcada como revocada, con la fecha y el motivo. La IP y el navegador se borran 365 días después de revocar, o de inmediato si pido la supresión de mis datos.',
  '',
  '13. Mis derechos.',
  '',
  '• Tengo derecho a acceder a mis datos, rectificarlos, suprimirlos, oponerme a su tratamiento, pedir su portabilidad y su bloqueo, y no quedar sujeto a decisiones basadas solo en un tratamiento automatizado.',
  '• Puedo ejercerlos gratis ante la administración de mi condominio, con respuesta en 30 días corridos, prorrogables una vez.',
  '• Si no me responden o no estoy de acuerdo, puedo reclamar ante la Agencia de Protección de Datos Personales.',
  '• El detalle está en la política de privacidad.',
].join('\n');

/** SHA-256 (hex) de un texto de consentimiento, en UTF-8. */
export function consentTextSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Hash del texto vigente: queda guardado como evidencia al otorgar el consentimiento. */
export const BIOMETRIC_CONSENT_TEXT_SHA256 = consentTextSha256(
  BIOMETRIC_CONSENT_TEXT,
);
