import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { detectPlatform, isRunningStandalone, readPlatformEnv, type PushPlatform } from '@/helpers/pushPlatform'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import {
  getInstallPromptSnapshot,
  promptInstall,
  subscribeInstallPrompt,
  type InstallOutcome,
} from '@/services/installPromptStore'

export interface InstallPrompt {
  platform: PushPlatform
  /** Vigilia ya corre como app instalada en este equipo. */
  isInstalled: boolean
  /** El navegador dejó abrir su diálogo de instalación (Android, Chrome y Edge del computador). */
  canPrompt: boolean
  /** iPhone/iPad: no hay diálogo, se guía paso a paso. */
  needsManualSteps: boolean
  install: () => Promise<InstallOutcome>
}

/** Instalar Vigilia como app: el diálogo del navegador donde existe y la guía en iPhone/iPad. */
export function useInstallPrompt(): InstallPrompt {
  const store = useSyncExternalStore(subscribeInstallPrompt, getInstallPromptSnapshot, getInstallPromptSnapshot)
  // Se vuelve a leer si la persona instala y abre la app sin recargar la página.
  const standaloneNow = useMediaQuery('(display-mode: standalone)', false)
  const platform = useMemo(() => detectPlatform(readPlatformEnv()), [])

  const isInstalled = store.installed || standaloneNow || isRunningStandalone()
  const install = useCallback(() => promptInstall(), [])

  return {
    platform,
    isInstalled,
    canPrompt: store.available && !isInstalled,
    needsManualSteps: platform === 'ios' && !isInstalled,
    install,
  }
}
