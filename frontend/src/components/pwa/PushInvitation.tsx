import { useLocation } from 'react-router-dom'
import { BellIcon } from '@heroicons/react/24/outline'
import { BottomSheet, BottomSheetBody, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { usePushChannel } from '@/hooks/usePushChannel'
import { usePushInvitation } from '@/hooks/usePushInvitation'
import { PushActivationContent } from './PushActivationContent'
import { getActivationTitle } from './pushActivationTitle'

/**
 * Invitación propia, dentro de Vigilia, a activar los avisos con la app cerrada. Aparece una vez que
 * la persona ya usó la app un rato (ver `usePushInvitation`), nunca al cargar. El permiso del
 * sistema solo se pide si dice que sí. "Ahora no" (o cerrar la hoja) la pospone por semanas.
 * En iPhone/iPad sin instalar, la invitación es la guía para agregar Vigilia a la pantalla de inicio.
 */
export function PushInvitation() {
  const { pathname } = useLocation()
  const channel = usePushChannel()
  const invitation = usePushInvitation(channel.status, pathname)

  const confirmation = channel.activation.phase === 'done'
  const stillMakesSense = channel.status === 'ready' || channel.status === 'ios-install' || channel.status === 'blocked'
  const visible = invitation.open && (confirmation || stillMakesSense)

  return (
    <BottomSheet
      open={visible}
      // Cerrar sin elegir cuenta como "Ahora no"; cerrar tras activar no.
      onClose={confirmation ? invitation.close : invitation.dismiss}
      dismissible={channel.activation.phase !== 'working'}
      size="md"
      desktopSurface="surface"
    >
      <BottomSheetHeader
        title={
          <span className="flex items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
              <BellIcon aria-hidden="true" className="size-5" />
            </span>
            <span>{getActivationTitle(channel)}</span>
          </span>
        }
        showClose={false}
      />
      <BottomSheetBody safeArea>
        <PushActivationContent
          channel={channel}
          variant="sheet"
          onSkip={invitation.dismiss}
          onFinish={invitation.close}
        />
      </BottomSheetBody>
    </BottomSheet>
  )
}
