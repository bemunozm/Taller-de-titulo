import type { PushChannel } from '@/hooks/usePushChannel'

/** Título de cada estado de la activación: lo dibuja quien aloja el contenido (cabecera de la hoja o título de la tarjeta). */
export function getActivationTitle(channel: PushChannel): string {
  if (channel.activation.phase === 'done') return 'Listo. Este equipo recibirá tus avisos.'
  switch (channel.status) {
    case 'ready':
      return 'Recibe los avisos aunque tengas Vigilia cerrada'
    case 'blocked':
      return 'Los avisos están bloqueados en este navegador'
    case 'ios-install':
      return 'En iPhone, Vigilia necesita estar en tu pantalla de inicio para avisarte'
    case 'unsupported':
      return 'Este equipo no puede recibir avisos con Vigilia cerrada'
    case 'unavailable':
      return 'No pudimos revisar los avisos con Vigilia cerrada'
    case 'active':
      return 'Este equipo recibe tus avisos'
    default:
      return 'Avisos con Vigilia cerrada'
  }
}
