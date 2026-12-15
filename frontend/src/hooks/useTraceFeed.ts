import { useInfiniteQuery, type InfiniteData, type Query } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'

/** Registros por página ("Ver más" pide otra igual). */
export const TRACE_PAGE_SIZE = 20
/** Cada cuánto se revisa si hay registros nuevos (vehículos y personas). */
export const TRACE_REFRESH_MS = 15_000

interface Page<T> {
  items: T[]
  total: number
}

interface UseTraceFeedOptions<T> {
  /** Identifica la lista: al cambiar (otro filtro u otra pestaña) se empieza de cero. */
  queryKey: readonly unknown[]
  fetchPage: (offset: number, limit: number) => Promise<Page<T>>
  /** Identificador estable: la paginación por `offset` puede repetir filas si entran registros nuevos. */
  getId: (item: T) => string
  /** Momento del registro (ISO): decide si es "nuevo" respecto de lo que ya se ve. */
  getTime: (item: T) => string
  enabled?: boolean
  /** Registros por página; por defecto `TRACE_PAGE_SIZE`. */
  pageSize?: number
  /**
   * Cada cuánto se pide solo el registro más reciente y el total del servidor
   * para detectar novedades (una petición de 1 fila, sin repetir las páginas
   * ya cargadas). `false` lo desactiva.
   */
  probeInterval?: number | false
  /** Revisión periódica de TODAS las páginas cargadas (p. ej. mientras la IA analiza una alerta). */
  refetchInterval?: number | false | ((query: Query<Page<T>, Error, InfiniteData<Page<T>, number>>) => number | false)
}

export interface TraceFeed<T> {
  /** Lo que se muestra: no incluye los registros que llegaron después de abrir la lista. */
  rows: T[]
  /** Total del servidor sin contar los registros nuevos aún no mostrados. */
  total: number
  /** Registros que llegaron mientras la lista estaba abierta. */
  pendingCount: number
  revealPending: () => void
  isLoading: boolean
  isError: boolean
  error: Error | null
  /** La última revisión falló (hay datos viejos en pantalla). */
  isStale: boolean
  isFetching: boolean
  isFetchingMore: boolean
  hasMore: boolean
  fetchMore: () => void
  refetch: () => void
  dataUpdatedAt: number
}

function timeOf(value: string): number {
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? 0 : time
}

interface Probe {
  key: string
  /** Total de la última revisión que respondió; `null` si ninguna lo hizo. */
  total: number | null
  /** Cuándo respondió esa revisión. */
  at: number
  /** La última revisión falló: el total es el de la anterior. */
  failed: boolean
}

interface Baseline {
  key: string
  /** Momento del registro más reciente que se está mostrando. */
  newest: number
  /** Total del servidor cuando se fijó: lo que lo supere son registros nuevos. */
  total: number
}

/**
 * Lista paginada con "Ver más" que se revisa sola sin mover lo que se está
 * leyendo: lo que llega después de abrirla no se inserta, se cuenta como
 * "N registros nuevos" y se muestra al tocarlo. La revisión periódica pide una
 * sola fila (no las páginas ya cargadas) y el aviso se calcula con el total
 * del servidor, así no se queda corto cuando llegan más registros que filas cargadas.
 */
export function useTraceFeed<T>({
  queryKey,
  fetchPage,
  getId,
  getTime,
  enabled = true,
  pageSize = TRACE_PAGE_SIZE,
  probeInterval = false,
  refetchInterval = false,
}: UseTraceFeedOptions<T>): TraceFeed<T> {
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => fetchPage(pageParam, pageSize),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0)
      return last.items.length > 0 && loaded < last.total ? loaded : undefined
    },
    enabled,
    refetchInterval,
    // Con la pestaña oculta no se consulta; al volver, React Query refresca solo.
    refetchIntervalInBackground: false,
  })

  const keyId = JSON.stringify(queryKey)

  // Revisión liviana: cada `probeInterval` pide 1 fila (para leer el total del servidor) en vez de repetir todas las páginas.
  const fetchPageRef = useRef(fetchPage)
  useEffect(() => {
    fetchPageRef.current = fetchPage
  })
  const [probe, setProbe] = useState<Probe | null>(null)
  const probing = enabled && probeInterval !== false && query.isSuccess
  useEffect(() => {
    if (!probing) return undefined
    let cancelled = false
    const timer = window.setInterval(() => {
      if (document.hidden) return
      fetchPageRef.current(0, 1).then(
        (page) => {
          if (!cancelled) setProbe({ key: keyId, total: page.total, at: Date.now(), failed: false })
        },
        () => {
          if (cancelled) return
          setProbe((previous) => {
            const same = previous !== null && previous.key === keyId
            return { key: keyId, total: same ? previous.total : null, at: same ? previous.at : 0, failed: true }
          })
        },
      )
    }, probeInterval)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [probing, probeInterval, keyId])
  const currentProbe = probe !== null && probe.key === keyId ? probe : null

  // Las páginas se piden por offset: si entran registros nuevos entre una y otra, una fila puede venir dos veces.
  const all = useMemo(() => {
    const seen = new Set<string>()
    const unique: T[] = []
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        const id = getId(item)
        if (seen.has(id)) continue
        seen.add(id)
        unique.push(item)
      }
    }
    return unique
  }, [query.data, getId])

  const pagesTotal = query.data?.pages[query.data.pages.length - 1]?.total ?? 0
  // El total más reciente: el de la lista o el de la última revisión, el que se pidió después.
  const serverTotal = currentProbe !== null && currentProbe.total !== null && currentProbe.at > query.dataUpdatedAt ? currentProbe.total : pagesTotal

  // Hasta qué momento llega lo que se muestra. Se fija cuando llegan los primeros datos de esta lista.
  const [baseline, setBaseline] = useState<Baseline | null>(null)
  if (query.isSuccess && (baseline === null || baseline.key !== keyId)) {
    const newest = all.reduce((max, item) => Math.max(max, timeOf(getTime(item))), 0)
    setBaseline({ key: keyId, newest: newest > 0 ? newest : Date.now(), total: pagesTotal })
  }
  const current = baseline !== null && baseline.key === keyId ? baseline : null
  const limit = current !== null ? current.newest : Number.POSITIVE_INFINITY

  const { rows, pendingCount } = useMemo(() => {
    const visible: T[] = []
    let loadedPending = 0
    for (const item of all) {
      if (timeOf(getTime(item)) > limit) loadedPending += 1
      else visible.push(item)
    }
    // Lo cargado puede quedarse corto (llegaron más registros que filas): el total del servidor lo corrige.
    const grown = current !== null ? serverTotal - current.total : 0
    return { rows: visible, pendingCount: Math.max(loadedPending, grown, 0) }
  }, [all, getTime, limit, current, serverTotal])

  return {
    rows,
    total: Math.max(rows.length, serverTotal - pendingCount),
    pendingCount,
    revealPending: () => {
      // Se vuelve a pedir lo cargado una sola vez, con lo nuevo arriba, y recién ahí se muestra.
      void query.refetch().then((result) => {
        const pages = result.data?.pages
        if (!pages) return
        let newest = 0
        for (const page of pages) for (const item of page.items) newest = Math.max(newest, timeOf(getTime(item)))
        setBaseline({ key: keyId, newest: newest > 0 ? newest : Date.now(), total: pages[pages.length - 1]?.total ?? 0 })
      })
    },
    isLoading: query.isLoading,
    isError: query.isError && all.length === 0,
    error: query.error,
    isStale: query.isRefetchError || (query.isError && all.length > 0) || currentProbe?.failed === true,
    isFetching: query.isFetching,
    isFetchingMore: query.isFetchingNextPage,
    hasMore: query.hasNextPage,
    fetchMore: () => {
      void query.fetchNextPage()
    },
    refetch: () => {
      void query.refetch()
    },
    dataUpdatedAt: Math.max(query.dataUpdatedAt, currentProbe?.at ?? 0),
  }
}
