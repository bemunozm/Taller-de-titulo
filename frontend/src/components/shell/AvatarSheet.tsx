import type { RefObject } from 'react'
import {
  ArrowRightStartOnRectangleIcon,
  ChatBubbleLeftEllipsisIcon,
  ShieldCheckIcon,
  UserIcon,
  DocumentTextIcon,
  ScaleIcon,
} from '@heroicons/react/24/outline'
import { useFeedbackPanel } from '@/components/feedback/feedbackPanelContext'
import { BottomSheet, BottomSheetBody, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { ThemePicker } from '@/components/ui/ThemePicker'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { LEGAL_INDEX_ROUTE, TERMS_ROUTE } from '@/legal/legalVersions'
import { PROFILE_PATH } from '@/helpers/profileSections'
import { useLogout } from '@/hooks/useLogout'
import { AccountDivider, AccountHeader, AccountRow } from './AccountParts'

interface AvatarSheetProps {
  open: boolean
  onClose: () => void
  /** Botón que abrió la hoja: a él vuelve el foco al cerrar el panel de comentarios. */
  triggerRef?: RefObject<HTMLElement | null>
}

/** Hoja del avatar en celular: la cuenta, los comentarios, la política, el tema y cerrar sesión. */
export function AvatarSheet({ open, onClose, triggerRef }: AvatarSheetProps) {
  const logout = useLogout()
  const feedback = useFeedbackPanel()

  return (
    <BottomSheet open={open} onClose={onClose} size="sm">
      <BottomSheetHeader title="Tu cuenta" hideTitle />
      <BottomSheetBody safeArea>
        <AccountHeader className="px-1 pb-3" />
        <AccountDivider />
        <AccountRow icon={UserIcon} to={PROFILE_PATH} onClick={onClose}>
          Mi perfil
        </AccountRow>
        {feedback.available ? (
          <AccountRow
            icon={ChatBubbleLeftEllipsisIcon}
            onClick={() => {
              onClose()
              feedback.open(triggerRef?.current)
            }}
          >
            Enviar comentarios
          </AccountRow>
        ) : null}
        <AccountRow icon={ShieldCheckIcon} to={PRIVACY_POLICY_ROUTE} onClick={onClose}>
          Política de privacidad
        </AccountRow>
        <AccountRow icon={DocumentTextIcon} to={TERMS_ROUTE} onClick={onClose}>
          Términos
        </AccountRow>
        <AccountRow icon={ScaleIcon} to={LEGAL_INDEX_ROUTE} onClick={onClose}>
          Documentos legales
        </AccountRow>
        <AccountDivider />
        <p className="px-3 pt-1.5 pb-2 text-xs font-semibold text-fg-muted">Tema</p>
        <div className="px-1 pb-1">
          <ThemePicker variant="labeled" />
        </div>
        <AccountDivider />
        <AccountRow
          icon={ArrowRightStartOnRectangleIcon}
          danger
          onClick={() => {
            onClose()
            void logout()
          }}
        >
          Cerrar sesión
        </AccountRow>
      </BottomSheetBody>
    </BottomSheet>
  )
}
