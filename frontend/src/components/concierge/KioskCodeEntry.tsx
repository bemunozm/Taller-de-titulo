import { ArrowLeftIcon, BackspaceIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { KioskNotice } from '@/components/concierge/KioskNotice'
import { KioskPauseNotice } from '@/components/concierge/KioskPauseNotice'
import { Button } from '@/components/ui/Button'
import { describeQrOutcome, TYPED_CODE_NOT_FOUND_MESSAGE } from '@/helpers/kioskQr'
import { SHORT_CODE_ALPHABET, SHORT_CODE_GROUP_LENGTH, SHORT_CODE_LENGTH } from '@/helpers/shortCode'
import { useKioskTypedCode } from '@/hooks/kiosk/useKioskTypedCode'

const KEYS: readonly string[] = [...SHORT_CODE_ALPHABET]

/** Lo que lee un lector de pantalla: "Letra K" y "Número 7" (una K sola no se distingue de una B o una D). */
const keyLabel = (key: string): string => (/[0-9]/.test(key) ? `Número ${key}` : `Letra ${key}`)
const SLOTS = Array.from({ length: SHORT_CODE_LENGTH }, (_, index) => index)

const KEY_CLASS =
  'h-full min-h-11 rounded-xl bg-zinc-800 font-mono text-xl font-semibold text-white transition-[background-color,scale] duration-150 ease-out active:scale-[0.97] active:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 disabled:opacity-40 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100'

interface KioskCodeEntryProps {
  /** Volver al inicio (inactividad, fin del resultado). */
  onExit: () => void
  /** Volver a la cámara para mostrar el QR. */
  onBackToCamera: () => void
}

/**
 * La paleta (zinc/cyan/rose) es la heredada de todo el kiosko (ver `KioskNotice`), no los tokens del panel.
 *
 * "Escribe tu código": 8 casillas y un teclado propio con las 31 letras y
 * números del código (sin 0, 1, O, I ni L, que se confunden). Se envía con
 * "Entrar", no solo: los intentos son pocos y conviene revisar antes. Si
 * pasan demasiados fallos, SOLO el teclado se pausa con una cuenta regresiva.
 */
export function KioskCodeEntry({ onExit, onBackToCamera }: KioskCodeEntryProps) {
  const { phase, code, notFound, pausedSeconds, outcome, press, erase, submit } = useKioskTypedCode({ onExit })
  const isPaused = pausedSeconds > 0
  const isRedeeming = phase === 'redeeming'
  const canSubmit = code.length === SHORT_CODE_LENGTH && !isPaused && !isRedeeming

  if (phase === 'result' && outcome) {
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col">
        <KioskNotice {...describeQrOutcome(outcome)} focusOnMount>
          <Button color="cyan" onClick={onExit} className="mt-10 min-h-16 w-full items-center! text-lg!">
            Volver al inicio
          </Button>
        </KioskNotice>
      </div>
    )
  }

  const cell = (index: number) => (
    <span
      key={index}
      aria-hidden="true"
      className={clsx(
        'flex h-12 w-10 items-center justify-center rounded-xl bg-zinc-900 font-mono text-2xl font-semibold text-white ring-2 min-[400px]:w-11',
        notFound ? 'ring-rose-400' : index === code.length && !isPaused ? 'ring-cyan-400' : 'ring-zinc-700',
      )}
    >
      {code[index] ?? ''}
    </span>
  )

  return (
    <section aria-labelledby="kiosk-code-title" className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col">
      <div className="shrink-0 text-center">
        <h2
          id="kiosk-code-title"
          className="font-[Outfit,ui-sans-serif,system-ui,sans-serif] text-2xl font-semibold tracking-tight text-white"
        >
          Escribe tu código
        </h2>
        <p className="mt-1 text-base/6 text-zinc-300">Son 8 letras y números. Están bajo el código QR de tu pase.</p>
      </div>

      <div role="group" aria-label="Código escrito" className="mt-3 flex shrink-0 items-center justify-center gap-1.5">
        {SLOTS.slice(0, SHORT_CODE_GROUP_LENGTH).map(cell)}
        <span aria-hidden="true" className="h-0.5 w-2.5 shrink-0 rounded-full bg-zinc-600" />
        {SLOTS.slice(SHORT_CODE_GROUP_LENGTH).map(cell)}
      </div>
      <p aria-live="polite" className="sr-only">
        {code.length === 0 ? 'Todavía no escribes nada.' : `Llevas ${code.length} de ${SHORT_CODE_LENGTH} caracteres.`}
      </p>

      <div className="mt-2 min-h-12 shrink-0">
        {isPaused ? (
          <KioskPauseNotice
            seconds={pausedSeconds}
            retry="escribir de nuevo"
            meanwhile="Mientras tanto puedes mostrar tu QR o llamar a la casa."
          />
        ) : notFound ? (
          <div role="alert" className="text-center">
            <p className="text-lg font-semibold text-rose-200">{TYPED_CODE_NOT_FOUND_MESSAGE.title}</p>
            <p className="mt-1 text-base text-zinc-300">{TYPED_CODE_NOT_FOUND_MESSAGE.detail}</p>
          </div>
        ) : null}
      </div>

      {/* El teclado toma el alto que sobra: cinco filas que se reparten el espacio, nunca bajo 44 px. */}
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-5 gap-1.5">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            className={KEY_CLASS}
            aria-label={keyLabel(key)}
            disabled={isPaused || isRedeeming || code.length >= SHORT_CODE_LENGTH}
            onClick={() => press(key)}
          >
            {key}
          </button>
        ))}
        <button
          type="button"
          className={clsx(KEY_CLASS, 'col-span-4 flex items-center justify-center gap-2 font-sans text-base text-zinc-200')}
          disabled={isPaused || isRedeeming || code.length === 0}
          onClick={erase}
        >
          <BackspaceIcon aria-hidden="true" className="size-6" />
          Borrar
        </button>
      </div>

      <Button color="cyan" disabled={!canSubmit} onClick={submit} className="mt-2 min-h-12 w-full shrink-0 items-center! text-lg!">
        {isRedeeming ? 'Revisando el código…' : 'Entrar'}
      </Button>

      <Button outline disabled={isRedeeming} onClick={onBackToCamera} className="mt-2 min-h-12 w-full shrink-0 items-center! text-lg!">
        <ArrowLeftIcon data-slot="icon" />
        Volver a la cámara
      </Button>
    </section>
  )
}
