import { useCallback, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'

export type ParamChanges = Readonly<Record<string, string | null>>

interface UpdateOptions {
  /** Estado de la entrada del historial (p. ej. `{ unitOpened: true }` para que "cerrar" sea "volver"). */
  state?: unknown
}

/** Marca de una entrada del historial que la propia vista apiló al abrir una hoja o un formulario. */
const PUSHED_KEY = 'paramsPushed'

function wasPushed(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[PUSHED_KEY] === true
}

function applyChanges(current: URLSearchParams, changes: ParamChanges): URLSearchParams {
  const next = new URLSearchParams(current)
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) next.delete(name)
    else next.set(name, value)
  }
  return next
}

export interface SearchParamsApi {
  params: URLSearchParams
  /** Cambia parámetros reemplazando la entrada del historial: filtros, búsqueda y limpiezas. `null` quita. */
  update: (changes: ParamChanges, options?: UpdateOptions) => void
  /**
   * Abre algo (un formulario, una hoja) apilando una entrada nueva: "Atrás" del navegador o del celular lo
   * cierra en vez de sacar a la persona de la pantalla.
   */
  open: (changes: ParamChanges) => void
  /**
   * Cierra lo que abrió `open`: si la entrada la apiló la propia vista vuelve atrás (sin dejar entradas
   * repetidas); con un enlace directo no hay a dónde volver y solo quita los parámetros.
   */
  dismiss: (changes: ParamChanges) => void
  /** La entrada actual la apiló `open`. */
  pushed: boolean
}

/**
 * Parámetros de la URL como estado de la vista. Una sola actualización por evento (las funcionales de React
 * Router no se encolan). `update` reemplaza la entrada; `open` apila una nueva y `dismiss` la deshace.
 */
export function useUpdateSearchParams(): SearchParamsApi {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const pushed = wasPushed(location.state)

  // React Router entrega un `setSearchParams` nuevo con cada cambio de URL. Las funciones de abajo leen siempre
  // la última versión desde la ref y mantienen su identidad: pueden ir en las dependencias de un efecto sin
  // que este se vuelva a disparar con cada navegación.
  const latest = useRef({ setParams, navigate, pushed })
  useLayoutEffect(() => {
    latest.current = { setParams, navigate, pushed }
  })

  const update = useCallback((changes: ParamChanges, options?: UpdateOptions) => {
    latest.current.setParams((current) => applyChanges(current, changes), { replace: true, state: options?.state })
  }, [])

  const open = useCallback((changes: ParamChanges) => {
    latest.current.setParams((current) => applyChanges(current, changes), { replace: false, state: { [PUSHED_KEY]: true } })
  }, [])

  const dismiss = useCallback(
    (changes: ParamChanges) => {
      if (latest.current.pushed) latest.current.navigate(-1)
      else update(changes)
    },
    [update],
  )

  return { params, update, open, dismiss, pushed }
}
