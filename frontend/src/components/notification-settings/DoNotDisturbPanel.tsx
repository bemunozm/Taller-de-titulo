import clsx from 'clsx'
import { useId, useMemo, useState } from 'react'
import { ChevronDownIcon, MoonIcon } from '@heroicons/react/24/outline'
import { buildTimeOptions } from '@/helpers/notificationPreferenceView'
import type { DoNotDisturbChange, DoNotDisturbSettings } from '@/types/notificationSettings'
import { PreferenceSwitch } from './PreferenceSwitch'

interface DoNotDisturbPanelProps {
  settings: DoNotDisturbSettings
  onChange: (next: DoNotDisturbChange) => void
  /** `card`: tarjeta oscura del costado en escritorio. `sheet`: contenido de la hoja inferior en celular. */
  variant: 'card' | 'sheet'
}

function toChange(settings: DoNotDisturbSettings, patch: Partial<DoNotDisturbChange>): DoNotDisturbChange {
  return {
    enabled: settings.enabled,
    from: settings.from,
    to: settings.to,
    allowUrgent: settings.allowUrgent,
    ...patch,
  }
}

/**
 * "No molestar": silencia lo que no es urgente con Vigilia cerrada, dentro de un horario. Se guarda
 * al cambiar cada control. El inicio y el término no pueden ser iguales: se avisa aquí mismo
 * (el servidor también lo rechaza) y no se manda el cambio.
 */
export function DoNotDisturbPanel({ settings, onChange, variant }: DoNotDisturbPanelProps) {
  const ids = useId()
  const [sameTimeError, setSameTimeError] = useState(false)
  const onPass = variant === 'card'
  const options = useMemo(() => buildTimeOptions(settings.from, settings.to), [settings.from, settings.to])

  const changeTime = (field: 'from' | 'to', value: string) => {
    const next = toChange(settings, { [field]: value })
    if (next.from === next.to) {
      setSameTimeError(true)
      return
    }
    setSameTimeError(false)
    onChange(next)
  }

  const selectClass = clsx(
    'min-h-11 w-full appearance-none rounded-xl border py-2 pr-9 pl-3.5 text-lg font-semibold tabular-nums',
    'focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50',
    onPass
      ? 'border-white/15 bg-white/10 text-white focus-visible:outline-white [&>option]:bg-surface [&>option]:text-fg'
      : 'border-border bg-surface text-fg focus-visible:outline-accent',
  )
  const mutedClass = onPass ? 'text-white/75' : 'text-fg-muted'

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <span
          className={clsx(
            'flex size-9 shrink-0 items-center justify-center rounded-xl',
            onPass ? 'bg-white/10' : 'bg-surface-2 ring-1 ring-hairline ring-inset',
          )}
        >
          <MoonIcon aria-hidden="true" className={clsx('size-5', onPass ? 'text-white' : 'text-fg-muted')} />
        </span>
        <h2 id={`${ids}-title`} className={clsx('min-w-0 flex-1 text-xl font-semibold', onPass ? 'text-white' : 'text-fg')}>
          No molestar
        </h2>
        <PreferenceSwitch
          checked={settings.enabled}
          onChange={(enabled) => {
            setSameTimeError(false)
            onChange(toChange(settings, { enabled }))
          }}
          label="No molestar"
          tone={onPass ? 'onPass' : 'default'}
        />
      </div>

      <p className={clsx('text-sm', mutedClass)}>
        Silencia lo que no es urgente mientras duermes o descansas.
        {settings.activeNow ? ' Ahora mismo está silenciando.' : ''}
      </p>

      <div className="grid grid-cols-2 gap-3">
        {(['from', 'to'] as const).map((field) => (
          <div key={field} className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-${field}`} className={clsx('text-[13px] font-medium', mutedClass)}>
              {field === 'from' ? 'Desde' : 'Hasta'}
            </label>
            <div className="relative">
              <select
                id={`${ids}-${field}`}
                value={settings[field]}
                disabled={!settings.enabled}
                aria-describedby={sameTimeError ? `${ids}-error` : undefined}
                aria-invalid={sameTimeError || undefined}
                onChange={(event) => changeTime(field, event.target.value)}
                className={selectClass}
              >
                {options.map((time) => (
                  <option key={time} value={time}>
                    {time}
                  </option>
                ))}
              </select>
              <ChevronDownIcon
                aria-hidden="true"
                className={clsx('pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2', mutedClass)}
              />
            </div>
          </div>
        ))}
      </div>

      {sameTimeError ? (
        <p id={`${ids}-error`} role="alert" className={clsx('text-sm font-medium', onPass ? 'text-pass-tone-warning' : 'text-warning')}>
          El inicio y el término no pueden ser iguales.
        </p>
      ) : null}

      <div className={clsx('flex items-center gap-3 rounded-2xl px-4 py-3', onPass ? 'bg-white/10' : 'border-t border-hairline px-0')}>
        <div className="min-w-0 flex-1">
          <p id={`${ids}-urgent`} className={clsx('text-[15px] font-semibold', onPass ? 'text-white' : 'text-fg')}>
            Lo urgente suena igual
          </p>
          <p className={clsx('text-[13px] leading-snug', mutedClass)}>
            Lo que pide una respuesta y las alertas de seguridad no se silencian.
          </p>
        </div>
        <PreferenceSwitch
          checked={settings.allowUrgent}
          onChange={(allowUrgent) => onChange(toChange(settings, { allowUrgent }))}
          label="Lo urgente suena igual"
          tone={onPass ? 'onPass' : 'default'}
        />
      </div>

      <p className={clsx('text-[13px] leading-snug', onPass ? 'text-white/70' : 'rounded-xl bg-surface-2 px-3.5 py-3 text-fg-muted')}>
        Algunos teléfonos tienen su propio modo de silencio, que manda sobre este horario.
      </p>
    </div>
  )
}
