/**
 * Genera un par de claves VAPID para los avisos con la app cerrada (Web Push).
 * Runbook: src/notifications/README.md.
 *
 * Uso (desde backend/):
 *   npm run vapid:generate
 *
 * - Solo IMPRIME las tres variables por la salida estándar: no escribe ningún
 *   archivo ni las envía a ningún lado. Copia las líneas al gestor de secretos
 *   o al entorno del despliegue (VAPID_PRIVATE_KEY es un secreto: no la subas
 *   al repositorio ni la pegues en un chat).
 * - Genera el par UNA vez por entorno. Cambiar la clave pública después invalida
 *   todas las suscripciones: cada equipo debe volver a activar los avisos.
 * - Cambia VAPID_SUBJECT por un correo o una URL https reales de quien opera
 *   Vigilia: los servicios de push lo usan para contactar al operador.
 */
const webpush = require('web-push');

const keys = webpush.generateVAPIDKeys();

process.stdout.write(
  [
    '# Avisos con la app cerrada (Web Push). Las tres variables van juntas.',
    `VAPID_PUBLIC_KEY=${keys.publicKey}`,
    `VAPID_PRIVATE_KEY=${keys.privateKey}`,
    'VAPID_SUBJECT=mailto:avisos@tu-dominio.cl',
    '',
  ].join('\n'),
);
