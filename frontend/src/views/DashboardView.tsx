import type { ReactNode } from 'react'
import { AttentionSection } from '@/components/home/AttentionSection'
import { CommunityCard } from '@/components/home/CommunityCard'
import { GateNowCard } from '@/components/home/GateNowCard'
import { HomeGreeting, type GreetingAction } from '@/components/home/HomeGreeting'
import type { HomeCardLink } from '@/components/home/HomeCard'
import { HouseholdCard } from '@/components/home/HouseholdCard'
import { HomePageError, OfflineNotice } from '@/components/home/HomeStates'
import { RecentChangesCard } from '@/components/home/RecentChangesCard'
import { SystemStatusCard } from '@/components/home/SystemStatusCard'
import { TodayCard } from '@/components/home/TodayCard'
import { meetsAccessRequirement, type AccessRequirement } from '@/helpers/accessRequirement'
import { HOME_ACCESS } from '@/helpers/homeAccess'
import { condominiumPlace } from '@/helpers/homeFormat'
import { unitPlace } from '@/helpers/residentHome'
import { useAdminHome } from '@/hooks/useAdminHome'
import { useAuth } from '@/hooks/useAuth'
import { useFaceReminder } from '@/hooks/useFaceReminder'
import { useMyHousehold } from '@/hooks/useMyHousehold'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { useServerNow } from '@/hooks/useServerNow'

/** Orden de cada tarjeta en celular (una columna); en escritorio manda la columna a la que pertenece. */
const MOBILE_ORDER = {
  today: 'order-1 lg:order-none',
  system: 'order-2 lg:order-none',
  gate: 'order-3 lg:order-none',
  community: 'order-4 lg:order-none',
  changes: 'order-5 lg:order-none',
  household: 'order-6 lg:order-none',
} as const

function Slot({ slot, children }: { slot: keyof typeof MOBILE_ORDER; children: ReactNode }) {
  return <div className={MOBILE_ORDER[slot]}>{children}</div>
}

/**
 * Inicio de Administración: primero lo que pide atención (o "Todo en orden"), después cómo va el día,
 * el estado del sistema y el condominio. Cada parte carga y falla por separado: una consulta caída no
 * tumba la página ni se disfraza de cero.
 */
export function DashboardView() {
  const { data: user } = useAuth()
  const { hasPermission } = usePermissions()
  const home = useAdminHome()
  const serverNow = useServerNow(30_000)
  const localNow = useNow(10_000)

  const link = (requirement: AccessRequirement, to: string, label: string): HomeCardLink | null =>
    meetsAccessRequirement(user, requirement) ? { to, label } : null

  const actions: GreetingAction[] = []
  if (hasPermission('visits.validate-qr')) actions.push({ to: '/qr-scanner', label: 'Escanear código', icon: 'scan' })
  if (hasPermission('visits.create')) actions.push({ to: '/visits?new=1', label: 'Nueva visita', icon: 'plus', primary: true })

  const data = home.data
  const loading = home.isLoading
  // "Últimos cambios" es de quien puede leer la auditoría: sin ese permiso la tarjeta no existe.
  const showChanges = hasPermission('audit.read') && (loading || data?.changes !== undefined)
  // "Tu casa" solo si el servidor la mandó (la persona pertenece a una familia).
  const showHousehold = !loading && data?.household !== undefined
  // El resumen solo trae el identificador de la unidad ("7"); con su tipo se escribe "Casa 7" como en Familias.
  const mine = useMyHousehold(showHousehold && hasPermission('families.read'))
  const householdUnit = unitPlace(mine.data?.unit)
  // Quien tiene "Tu casa" pertenece a una familia: se le invita; el estado solo se consulta si la tarjeta existe.
  const { reminder: faceReminder, dismiss: dismissFace } = useFaceReminder({ invite: true, enabled: showHousehold })

  return (
    <div className="flex flex-col gap-5 lg:gap-6">
      <HomeGreeting name={user?.name} place={condominiumPlace(data?.condominiumName)} updatedAt={home.updatedAt} now={localNow} actions={actions} />

      {home.isStale ? <OfflineNotice updatedAt={home.updatedAt} /> : null}

      {home.isFailed ? (
        <HomePageError onRetry={home.refetch} />
      ) : (
        <>
          <AttentionSection
            section={data?.attention}
            system={data?.system}
            loading={loading}
            onRetry={home.refetch}
            user={user}
            onExpire={home.refetch}
          />

          <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start lg:gap-6">
            <div className="contents lg:flex lg:flex-col lg:gap-6">
              <Slot slot="today">
                <TodayCard
                  today={data?.today}
                  week={data?.week}
                  loading={loading}
                  onRetry={home.refetch}
                  traceLink={link(HOME_ACCESS.traceability, '/traceability', 'Ver trazabilidad')}
                  metricsLink={link(HOME_ACCESS.metrics, '/metrics', 'Ver métricas')}
                />
              </Slot>
              {showChanges ? (
                <Slot slot="changes">
                  <RecentChangesCard
                    section={data?.changes ?? { ok: false }}
                    loading={loading}
                    onRetry={home.refetch}
                    now={serverNow}
                    link={link(HOME_ACCESS.audit, '/settings/audit', 'Ver auditoría')}
                  />
                </Slot>
              ) : null}
            </div>

            <div className="contents lg:flex lg:flex-col lg:gap-6">
              <Slot slot="system">
                <SystemStatusCard
                  section={data?.system}
                  loading={loading}
                  onRetry={home.refetch}
                  now={serverNow}
                  link={link(HOME_ACCESS.cameras, '/cameras', 'Ver cámaras')}
                />
              </Slot>
              <Slot slot="gate">
                <GateNowCard
                  section={data?.gate}
                  loading={loading}
                  onRetry={home.refetch}
                  link={link(HOME_ACCESS.visits, '/visits', 'Ver visitas')}
                />
              </Slot>
              <Slot slot="community">
                <CommunityCard section={data?.community} loading={loading} onRetry={home.refetch} user={user} />
              </Slot>
              {showHousehold ? (
                <Slot slot="household">
                  <HouseholdCard
                    title="Tu casa"
                    place={householdUnit}
                    section={data?.household}
                    vehicles={data?.householdVehicles}
                    now={serverNow}
                    loading={false}
                    onRetry={home.refetch}
                    faceReminder={faceReminder}
                    onDismissFaceReminder={faceReminder ? () => dismissFace(faceReminder.id) : undefined}
                    link={link(HOME_ACCESS.families, '/settings/families', 'Ver')}
                  />
                </Slot>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
