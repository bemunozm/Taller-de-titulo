import { Link } from 'react-router-dom'
import { BellIcon, ChevronRightIcon, DevicePhoneMobileIcon } from '@heroicons/react/24/outline'
import { DEVICES_ROUTE, PREFERENCES_ROUTE } from '@/helpers/notificationSettingsRoutes'

const ENTRIES = [
  {
    to: PREFERENCES_ROUTE,
    icon: BellIcon,
    title: 'Qué me avisan',
    description: 'Elige qué avisos recibes, dentro de Vigilia y con la app cerrada, y cuándo no molestar.',
  },
  {
    to: DEVICES_ROUTE,
    icon: DevicePhoneMobileIcon,
    title: 'Dónde recibo avisos',
    description: 'Los equipos donde Vigilia te avisa aunque la tengas cerrada. Instala Vigilia en tu equipo.',
  },
]

/** Entrada a los avisos desde "Mi perfil": reemplaza la antigua maqueta de preferencias. */
export function NotificationsProfileSection() {
  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold text-fg">Avisos</h3>
        <p className="text-sm text-fg-muted">Elige qué te avisamos y dónde lo recibes.</p>
      </div>
      <ul className="divide-y divide-hairline overflow-hidden rounded-2xl border border-hairline">
        {ENTRIES.map((entry) => {
          const Icon = entry.icon
          return (
            <li key={entry.to}>
              <Link
                to={entry.to}
                className="flex min-h-[68px] items-center gap-3.5 px-4 py-3 transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none pointer-fine:hover:bg-surface-2"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 ring-1 ring-hairline ring-inset">
                  <Icon aria-hidden="true" className="size-5 text-fg-muted" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[15px] font-semibold text-fg">{entry.title}</span>
                  <span className="text-[13px] text-fg-muted">{entry.description}</span>
                </span>
                <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
              </Link>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
