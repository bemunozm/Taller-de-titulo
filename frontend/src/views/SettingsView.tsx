import { Link } from 'react-router-dom'
import { ChevronRightIcon, Cog6ToothIcon } from '@heroicons/react/24/outline'
import { SETTINGS_GROUPS, type SettingsModule } from '@/components/settings/settingsModules'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { useSettingsModules } from '@/hooks/useSettingsModules'
import { useSettingsSummary, type SettingsRowData } from '@/hooks/useSettingsSummary'

const ROW_CLASS =
  'flex min-h-[68px] items-center gap-3.5 px-4 py-3 transition-[background-color,transform] duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100 pointer-fine:hover:bg-surface-2'

function RowDatum({ data }: { data: SettingsRowData | undefined }) {
  if (data?.status === 'loading') {
    return (
      <span role="status" aria-busy="true" className="shrink-0">
        <span className="sr-only">Cargando</span>
        <span aria-hidden="true" className="block h-3.5 w-16 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
      </span>
    )
  }
  if (data?.status !== 'ready') return null

  const { text, warning } = data.datum
  return (
    <span className="shrink-0 text-[13px] text-fg-muted tabular-nums">
      {text}
      {warning ? (
        <>
          {' · '}
          <span className="font-medium text-warning">{warning}</span>
        </>
      ) : null}
    </span>
  )
}

function SettingsRow({ module, data }: { module: SettingsModule; data: SettingsRowData | undefined }) {
  const Icon = module.icon
  return (
    <li>
      <Link to={module.href} className={ROW_CLASS}>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 ring-1 ring-hairline ring-inset">
          <Icon aria-hidden="true" className="size-5 text-fg-muted" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className={module.tag ? "text-[15px] font-semibold text-fg" : "truncate text-[15px] font-semibold text-fg"}>{module.title}</span>
            {module.tag ? <StatusChip tone="accent">{module.tag}</StatusChip> : null}
          </span>
          <span className={module.tag ? "text-[13px] leading-snug text-fg-muted" : "truncate text-[13px] text-fg-muted"}>{module.description}</span>
        </span>
        <RowDatum data={data} />
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
      </Link>
    </li>
  )
}

/** Portada de Configuración: los módulos que la persona puede abrir, agrupados, con un dato real por fila. */
export function SettingsView() {
  const modules = useSettingsModules()
  const summary = useSettingsSummary(modules)

  const groups = SETTINGS_GROUPS.map((group) => ({
    ...group,
    modules: modules.filter((module) => module.group === group.id),
  })).filter((group) => group.modules.length > 0)

  return (
    <div className="flex flex-col gap-5 lg:gap-[22px]">
      <header className="flex flex-col gap-0.5">
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">Configuración</h1>
        <p className="text-sm text-fg-muted">Administra el condominio desde un solo lugar.</p>
      </header>

      {groups.length === 0 ? (
        <StateBox
          icon={Cog6ToothIcon}
          title="Tu cuenta no administra ningún módulo"
          description="Pídele a la administración que revise los permisos de tu rol."
        />
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-3 lg:gap-6">
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={`settings-group-${group.id}`} className="flex flex-col gap-2">
              <h2
                id={`settings-group-${group.id}`}
                className="px-1 text-xs font-semibold tracking-wider text-fg-muted uppercase"
              >
                {group.title}
              </h2>
              <ul className="divide-y divide-hairline overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card">
                {group.modules.map((module) => (
                  <SettingsRow key={module.id} module={module} data={summary[module.id]} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
