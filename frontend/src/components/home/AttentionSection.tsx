import type { AccessUser } from '@/helpers/accessRequirement'
import { isSystemClean } from '@/helpers/homeSystem'
import type { AttentionItem, HomeSection, SystemStatus } from '@/types/home'
import { AllClearCard, AttentionList } from './AttentionList'
import { HOME_CARD_CLASS } from './homeStyles'
import { HomeSectionError, HomeSkeleton } from './HomeStates'

interface AttentionSectionProps {
  section: HomeSection<AttentionItem[]> | undefined
  /** Para decidir si "Todo en orden" puede afirmar que el sistema funciona. */
  system: HomeSection<SystemStatus> | undefined
  loading: boolean
  onRetry: () => void
  user: AccessUser | null | undefined
  /** Un pendiente con cuenta regresiva llegó a 0: hay que pedir el resumen de nuevo. */
  onExpire?: () => void
}

/**
 * "Requiere tu atención" en sus cuatro estados: cargando (siluetas), fallida (con Reintentar, nunca
 * "Todo en orden" por una consulta que no respondió), sin pendientes y con pendientes.
 */
export function AttentionSection({ section, system, loading, onRetry, user, onExpire }: AttentionSectionProps) {
  if (loading || !section) {
    return (
      <section aria-labelledby="home-attention-loading" className={HOME_CARD_CLASS}>
        <h2 id="home-attention-loading" className="mb-3 text-lg font-semibold text-fg">
          Requiere tu atención
        </h2>
        <HomeSkeleton rows={3} label="Cargando lo que requiere tu atención" />
      </section>
    )
  }

  if (!section.ok) {
    return (
      <section aria-labelledby="home-attention-failed" className={HOME_CARD_CLASS}>
        <h2 id="home-attention-failed" className="mb-3 text-lg font-semibold text-fg">
          Requiere tu atención
        </h2>
        <HomeSectionError onRetry={onRetry} />
      </section>
    )
  }

  if (section.data.length > 0) return <AttentionList items={section.data} user={user} onExpire={onExpire} />
  return <AllClearCard systemClean={!!system?.ok && isSystemClean(system.data)} />
}
