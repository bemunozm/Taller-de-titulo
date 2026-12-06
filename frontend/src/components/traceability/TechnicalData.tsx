import { ArrowDownTrayIcon, CheckIcon, ChevronDownIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useId, useState } from 'react'
import { saveBlobAsFile } from '@/helpers/download'
import type { TechnicalDataModel } from '@/helpers/technicalData'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'

const TEXT_ACTION =
  'inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-accent transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100'

interface CopyButtonProps {
  copied: boolean
  /** Qué copia, para el nombre accesible: "Copiar el registro". */
  label: string
  onCopy: () => void
  /** Con texto visible ("Copiar") o solo el icono. */
  text?: string
}

function CopyButton({ copied, label, onCopy, text }: CopyButtonProps) {
  const Icon = copied ? CheckIcon : ClipboardDocumentIcon
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onCopy}
      className={clsx(
        text ? TEXT_ACTION : 'flex size-11 items-center justify-center rounded-lg text-fg-muted pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        copied && 'text-success',
      )}
    >
      <Icon aria-hidden="true" className="size-4" />
      {text ? <span aria-hidden="true">{copied ? 'Copiado' : text}</span> : null}
    </button>
  )
}

interface TechnicalDataProps {
  model: TechnicalDataModel
}

/**
 * Datos técnicos de un registro, plegados por defecto. Abiertos muestran cada
 * dato con su nombre y unidad, y el registro completo se ve aparte, con
 * Copiar. "Descargar" baja el registro como archivo sin tener que abrirlo.
 */
export function TechnicalData({ model }: TechnicalDataProps) {
  const [open, setOpen] = useState(false)
  const [showRecord, setShowRecord] = useState(false)
  const { copiedKey, copy } = useCopyToClipboard()
  const panelId = useId()

  const download = () => {
    saveBlobAsFile(new Blob([model.json], { type: 'application/json' }), `${model.filename}.json`)
  }

  return (
    <section aria-label="Datos técnicos" className="flex flex-col gap-3 border-t border-hairline pt-3">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((value) => !value)}
          className={TEXT_ACTION}
        >
          Datos técnicos
          <ChevronDownIcon
            aria-hidden="true"
            className={clsx('size-4 transition-transform duration-150 ease-(--ease-out) motion-reduce:transition-none', open && 'rotate-180')}
          />
        </button>
        <button type="button" onClick={download} className={TEXT_ACTION}>
          <ArrowDownTrayIcon aria-hidden="true" className="size-4" />
          Descargar
        </button>
      </div>

      {open ? (
      <div id={panelId} className="flex flex-col gap-3">
        <dl className="grid grid-cols-[minmax(0,9rem)_1fr] gap-x-3 text-sm">
          {model.rows.map((row) => (
            <div key={row.label} className="contents">
              <dt className="flex min-h-11 items-center text-fg-muted">{row.label}</dt>
              <dd className="flex min-h-11 min-w-0 items-center justify-between gap-1 text-fg">
                <span className={clsx('min-w-0 break-all', row.mono && 'font-mono text-xs')}>{row.value}</span>
                {row.copy ? (
                  <CopyButton
                    copied={copiedKey === row.label}
                    label={`Copiar ${row.label.toLowerCase()}`}
                    onCopy={() => void copy(row.label, row.value)}
                  />
                ) : null}
              </dd>
            </div>
          ))}
        </dl>

        {showRecord ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold tracking-[0.06em] text-fg-muted">REGISTRO COMPLETO</h4>
              <CopyButton
                copied={copiedKey === 'record'}
                label="Copiar el registro completo"
                text="Copiar"
                onCopy={() => void copy('record', model.json)}
              />
            </div>
            <pre
              tabIndex={0}
              aria-label="Registro completo"
              className="max-h-72 overflow-auto rounded-xl bg-video p-3.5 font-mono text-xs leading-relaxed text-white/90 focus-visible:outline-2 focus-visible:outline-accent"
            >
              {model.json}
            </pre>
          </div>
        ) : (
          <button type="button" onClick={() => setShowRecord(true)} className={clsx(TEXT_ACTION, 'self-start')}>
            Ver el registro completo
          </button>
        )}
        <span role="status" className="sr-only">
          {copiedKey ? 'Copiado al portapapeles' : ''}
        </span>
      </div>
      ) : null}
    </section>
  )
}
