import { useEffect, useState } from 'react'
import {
  VERSION_CHECK_INTERVAL_MS,
  fetchDeployedVersion,
  getBuildVersion,
  isNewVersion,
  shouldCheckVersion,
} from '@/helpers/appVersion'

/**
 * `true` cuando el servidor ya despliega otro build que el de esta pestaña. Consulta `/version.json` al
 * volver a ser visible, al recuperar el foco y cada 5 minutos mientras está visible, con tope de una vez
 * por minuto. Los errores se ignoran. Una vez detectada la versión nueva deja de consultar.
 */
export function useAppVersionCheck(): boolean {
  const [hasNewVersion, setHasNewVersion] = useState(false)

  useEffect(() => {
    const current = getBuildVersion()
    if (current === null || hasNewVersion) return

    let cancelled = false
    let inFlight = false
    let lastCheckAt: number | null = null

    const check = async () => {
      const now = Date.now()
      if (inFlight || !shouldCheckVersion(lastCheckAt, now)) return
      inFlight = true
      lastCheckAt = now
      const deployed = await fetchDeployedVersion()
      inFlight = false
      if (!cancelled && isNewVersion(current, deployed)) setHasNewVersion(true)
    }

    const checkIfVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }

    const timer = window.setInterval(checkIfVisible, VERSION_CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', checkIfVisible)
    window.addEventListener('focus', checkIfVisible)

    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', checkIfVisible)
      window.removeEventListener('focus', checkIfVisible)
    }
  }, [hasNewVersion])

  return hasNewVersion
}
