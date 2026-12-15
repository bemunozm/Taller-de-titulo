import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { LOGIN_PATH } from '@/helpers/homePath'

interface SessionUnavailableProps {
  /** Vuelve a consultar al usuario. */
  onRetry: () => void
  /** Hay una consulta en curso: el botón se desactiva y avisa. */
  retrying: boolean
}

/**
 * La raíz no pudo saber si hay sesión (sin red, 5xx, timeout). No se manda al login ni se muestra nada
 * engañoso: se dice lo que pasó y se deja reintentar. Quien ya sabe que no tiene sesión puede ir al login.
 */
export function SessionUnavailable({ onRetry, retrying }: SessionUnavailableProps) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-bg px-6 text-center text-fg">
      <p className="text-3xl font-bold tracking-tight" aria-hidden="true">
        Vigil<span className="text-brand-light">IA+</span>
      </p>
      <div className="flex flex-col items-center gap-1.5" role="status">
        <h1 className="text-base font-semibold">No pudimos conectar con Vigilia.</h1>
        <p className="text-sm text-fg-muted">Revisa tu conexión e inténtalo de nuevo.</p>
      </div>
      <div className="flex w-full max-w-xs flex-col items-stretch gap-1">
        <Button type="button" color="brand" className={BRAND_BUTTON_FIT} disabled={retrying} onClick={onRetry}>
          {retrying ? 'Reintentando…' : 'Reintentar'}
        </Button>
        <Link
          to={LOGIN_PATH}
          className="inline-flex min-h-11 items-center justify-center rounded-xl text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:underline"
        >
          Ir a iniciar sesión
        </Link>
      </div>
    </main>
  )
}
