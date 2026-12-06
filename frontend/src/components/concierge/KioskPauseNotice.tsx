import { formatCountdown } from '@/helpers/kioskQr'

interface KioskPauseNoticeProps {
  /** Segundos que faltan; baja cada segundo. */
  seconds: number
  /** Qué podrá hacer de nuevo la persona al terminar la pausa. */
  retry: string
  /** Qué puede hacer mientras tanto. */
  meanwhile: string
}

/**
 * Aviso de "demasiados intentos" con cuenta regresiva (la pausa la decide el servidor). Se anuncia una vez
 * como alerta: la cuenta se oculta a los lectores de pantalla para no repetirla cada segundo.
 * La paleta es la del kiosko (ver `KioskNotice`).
 */
export function KioskPauseNotice({ seconds, retry, meanwhile }: KioskPauseNoticeProps) {
  return (
    <div role="alert" className="rounded-2xl bg-rose-400/10 p-4 text-center ring-1 ring-rose-400/40">
      <p className="text-lg font-semibold text-rose-200">Demasiados intentos</p>
      <p className="mt-1 text-base text-zinc-200">
        Podrás {retry} en <span aria-hidden="true">{formatCountdown(seconds)}</span>
        <span className="sr-only">unos segundos</span>. {meanwhile}
      </p>
    </div>
  )
}
