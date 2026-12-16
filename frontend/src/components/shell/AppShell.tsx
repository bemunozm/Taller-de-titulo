import { useState } from 'react'
import { Outlet } from 'react-router-dom'
import { PendingActionsBanner } from '@/components/shell/PendingActionsBanner'
import { FeedbackProvider } from '@/components/feedback/FeedbackProvider'
import { usePermissions } from '@/hooks/usePermissions'
import { MANUAL_OPEN_PERMISSION } from '@/helpers/accessRequirement'
import { DesktopTopBar } from './DesktopTopBar'
import { MobileHeader } from './MobileHeader'
import { MobileTabBar } from './MobileTabBar'
import { OpenAccessSheet } from './OpenAccessSheet'
import { PageContainer } from './PageContainer'

/**
 * Estructura de la app autenticada: barra superior en escritorio; cabecera
 * mínima y barra inferior en celular. Todo el contenido (y las barras) usa el
 * mismo `PageContainer`.
 */
export function AppShell() {
  const [accessOpen, setAccessOpen] = useState(false)
  const { hasPermission } = usePermissions()

  return (
    <FeedbackProvider>
    <div className="relative flex min-h-svh w-full flex-col bg-bg text-fg">
        <DesktopTopBar onOpenAccess={() => setAccessOpen(true)} />
        <MobileHeader />

        {/* En celular, deja libre el alto de la barra inferior (más la zona segura). */}
        <main className="flex flex-1 flex-col pb-[calc(76px+env(safe-area-inset-bottom))] lg:pb-0">
          <PendingActionsBanner />
          <PageContainer className="grow py-6 lg:py-8">
            <Outlet />
          </PageContainer>
        </main>

        <MobileTabBar onOpenAccess={() => setAccessOpen(true)} />
        {hasPermission(MANUAL_OPEN_PERMISSION) && (
          <OpenAccessSheet open={accessOpen} onClose={() => setAccessOpen(false)} />
        )}
    </div>
    </FeedbackProvider>
  )
}
