import { useRef } from 'react'
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react'
import {
  ArrowRightStartOnRectangleIcon,
  BellIcon,
  ChatBubbleLeftEllipsisIcon,
  ShieldCheckIcon,
  SunIcon,
  UserIcon,
  DocumentTextIcon,
  ScaleIcon,
} from '@heroicons/react/24/outline'
import { useFeedbackPanel } from '@/components/feedback/feedbackPanelContext'
import { ThemePicker } from '@/components/ui/ThemePicker'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { LEGAL_INDEX_ROUTE, TERMS_ROUTE } from '@/legal/legalVersions'
import { PROFILE_PATH, profileSectionTo } from '@/helpers/profileSections'
import { useLogout } from '@/hooks/useLogout'
import type { NavItem } from '@/navigation/navItems'
import { AccountDivider, AccountHeader, AccountRow } from './AccountParts'
import { UserAvatar } from './UserAvatar'

interface UserMenuProps {
  /** Secciones que no caben en la barra superior (Trazabilidad, Familias, Métricas). */
  extraItems: ReadonlyArray<NavItem>
}

/**
 * Menú del avatar de escritorio: quién eres, tu perfil y avisos, las secciones que no caben en la barra, la política,
 * los comentarios, el tema y cerrar sesión. Es un panel con fondo opaco (no un `role="menu"`): así el control del
 * tema se maneja con las flechas y el resto de las filas con Tab.
 */
export function UserMenu({ extraItems }: UserMenuProps) {
  const logout = useLogout()
  const feedback = useFeedbackPanel()
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  return (
    <Popover className="relative">
      <PopoverButton
        ref={triggerRef}
        aria-label="Menú de la cuenta"
        className="inline-flex size-11 items-center justify-center rounded-full transition-transform duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100 sm:size-10"
      >
        <UserAvatar className="size-8" />
      </PopoverButton>
      <PopoverPanel
        transition
        focus
        className="absolute top-full right-0 z-50 mt-2 w-[280px] origin-top-right rounded-2xl border border-border bg-surface p-1.5 shadow-xl transition duration-150 ease-(--ease-out) data-closed:scale-95 data-closed:opacity-0 motion-reduce:transition-none"
      >
        {({ close }) => (
          <>
            <AccountHeader className="px-3 pt-2.5 pb-3" />
            <AccountDivider />
            <AccountRow icon={UserIcon} to={PROFILE_PATH} onClick={close}>
              Mi perfil
            </AccountRow>
            <AccountRow icon={BellIcon} to={profileSectionTo('avisos')} onClick={close}>
              Avisos
            </AccountRow>
            {extraItems.length > 0 ? (
              <>
                <AccountDivider />
                {extraItems.map((item) => (
                  <AccountRow key={item.id} icon={item.icon} to={item.to} onClick={close}>
                    {item.label}
                  </AccountRow>
                ))}
              </>
            ) : null}
            <AccountDivider />
            <AccountRow icon={ShieldCheckIcon} to={PRIVACY_POLICY_ROUTE} onClick={close}>
              Política de privacidad
            </AccountRow>
            <AccountRow icon={DocumentTextIcon} to={TERMS_ROUTE} onClick={close}>
              Términos
            </AccountRow>
            <AccountRow icon={ScaleIcon} to={LEGAL_INDEX_ROUTE} onClick={close}>
              Documentos legales
            </AccountRow>
            {feedback.available ? (
              <AccountRow
                icon={ChatBubbleLeftEllipsisIcon}
                onClick={() => {
                  close()
                  feedback.open(triggerRef.current)
                }}
              >
                Enviar comentarios
              </AccountRow>
            ) : null}
            <AccountDivider />
            <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-1">
              <span className="flex items-center gap-3 text-sm font-medium text-fg">
                <SunIcon aria-hidden="true" className="size-5 shrink-0 text-fg-muted" />
                Tema
              </span>
              <ThemePicker />
            </div>
            <AccountDivider />
            <AccountRow
              icon={ArrowRightStartOnRectangleIcon}
              danger
              onClick={() => {
                close()
                void logout()
              }}
            >
              Cerrar sesión
            </AccountRow>
          </>
        )}
      </PopoverPanel>
    </Popover>
  )
}
