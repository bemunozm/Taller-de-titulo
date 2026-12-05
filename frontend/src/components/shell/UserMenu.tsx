import { ArrowRightStartOnRectangleIcon, LightBulbIcon, ShieldCheckIcon, UserIcon } from '@heroicons/react/16/solid'
import { Dropdown, DropdownButton, DropdownDivider, DropdownItem, DropdownLabel, DropdownMenu } from '@/components/ui/Dropdown'
import { ThemeSelector } from '@/components/ui/ThemeSelector'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { useLogout } from '@/hooks/useLogout'
import type { NavItem } from '@/navigation/navItems'
import { UserAvatar } from './UserAvatar'

interface UserMenuProps {
  /** Secciones que no caben en la barra superior (Trazabilidad, Familias, Métricas). */
  extraItems: ReadonlyArray<NavItem>
}

/** Menú del avatar de escritorio: cuenta, secciones secundarias y tema. */
export function UserMenu({ extraItems }: UserMenuProps) {
  const logout = useLogout()

  return (
    <Dropdown>
      <DropdownButton
        as="button"
        aria-label="Menú de la cuenta"
        className="inline-flex size-11 items-center justify-center rounded-full transition-transform duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100 sm:size-10"
      >
        <UserAvatar className="size-8" />
      </DropdownButton>
      <DropdownMenu className="min-w-64" anchor="bottom end">
        <DropdownItem href="/my-profile">
          <UserIcon />
          <DropdownLabel>Mi perfil</DropdownLabel>
        </DropdownItem>
        {extraItems.map((item) => (
          <DropdownItem key={item.id} href={item.to}>
            <item.icon data-slot="icon" />
            <DropdownLabel>{item.label}</DropdownLabel>
          </DropdownItem>
        ))}
        <DropdownDivider />
        <DropdownItem href={PRIVACY_POLICY_ROUTE}>
          <ShieldCheckIcon />
          <DropdownLabel>Política de privacidad</DropdownLabel>
        </DropdownItem>
        <DropdownItem href="/share-feedback">
          <LightBulbIcon />
          <DropdownLabel>Enviar comentarios</DropdownLabel>
        </DropdownItem>
        <DropdownDivider />
        {/* Los botones del selector se usan con puntero: Headless UI no les pasa el foco dentro del menú. */}
        <div
          className="col-span-full flex items-center justify-between gap-3 px-3.5 py-1.5"
          onKeyDown={(event) => event.stopPropagation()}
        >
          <span className="text-sm text-fg-muted">Tema</span>
          <ThemeSelector />
        </div>
        <DropdownDivider />
        <DropdownItem onClick={() => void logout()}>
          <ArrowRightStartOnRectangleIcon />
          <DropdownLabel>Cerrar sesión</DropdownLabel>
        </DropdownItem>
      </DropdownMenu>
    </Dropdown>
  )
}
