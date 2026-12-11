import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { FamilyCard } from '@/components/home/FamilyCard'
import { HomeGreeting, type GreetingAction } from '@/components/home/HomeGreeting'
import type { HomeCardLink } from '@/components/home/HomeCard'
import { HomePageError, OfflineNotice } from '@/components/home/HomeStates'
import { MovementsCard } from '@/components/home/MovementsCard'
import { NoHouseholdCard } from '@/components/home/NoHouseholdCard'
import { PendingResponses } from '@/components/home/PendingResponses'
import { SetupReminders } from '@/components/home/SetupReminders'
import { VehiclesCard } from '@/components/home/VehiclesCard'
import { VisitsTodayCard } from '@/components/home/VisitsTodayCard'
import { InviteMemberSheet } from '@/components/onboarding/InviteMemberSheet'
import { computeFaceReminder, type FaceReminderId } from '@/helpers/biometrics'
import { FACE_PROFILE_ROUTE } from '@/helpers/faceProfile'
import { computeOnboardingReminders, type OnboardingReminderId } from '@/helpers/onboarding'
import { buildSummary, householdPlace } from '@/helpers/residentHome'
import { useAuth } from '@/hooks/useAuth'
import { useBiometricState } from '@/hooks/useBiometrics'
import { useDeviceSignals } from '@/hooks/useDeviceSignals'
import { useDismissedReminder } from '@/hooks/useDismissedReminder'
import { useMyHousehold } from '@/hooks/useMyHousehold'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { useResidentHome } from '@/hooks/useResidentHome'
import { useServerNow } from '@/hooks/useServerNow'
import type { HomeSection } from '@/types/home'

interface HomeLayoutProps {
  desktop: boolean
  top: ReactNode[]
  visits: ReactNode
  movements: ReactNode
  vehicles: ReactNode
  family: ReactNode
}

/**
 * Celular: una columna en el orden en que se ve (visitas, vehículos, movimientos, familia). Escritorio: dos
 * columnas, y el DOM las sigue una por una. Así el foco con Tab recorre lo mismo que se lee, sin `order` de CSS.
 */
function HomeLayout({ desktop, top, visits, movements, vehicles, family }: HomeLayoutProps) {
  if (!desktop) {
    return (
      <div className="flex flex-col gap-5">
        {top}
        {visits}
        {vehicles}
        {movements}
        {family}
      </div>
    )
  }
  return (
    <div className="grid grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] items-start gap-6">
      <div className="flex flex-col gap-6">
        {top}
        {visits}
        {movements}
      </div>
      <div className="flex flex-col gap-6">
        {vehicles}
        {family}
      </div>
    </div>
  )
}

/** `?household=1`: llegar a la tarjeta de la familia (p. ej. desde un aviso). */
const HOUSEHOLD_PARAM = 'household'
const HOUSEHOLD_CARD_ID = 'home-card-household'
const HIGHLIGHT_MS = 2500

/** Los datos de una sección solo si llegó bien; `null` si falló o aún no llega (no se sabe). */
function dataOf<T>(section: HomeSection<T> | undefined): T | null {
  return section?.ok ? section.data : null
}

/**
 * Inicio del residente: lo que hay que responder, lo que falta de su configuración, quién viene hoy a su casa,
 * cómo están sus vehículos y quién vive ahí. Cada parte carga y falla por separado.
 */
export function ResidentDashboardView() {
  const { data: user } = useAuth()
  const { hasPermission } = usePermissions()
  const home = useResidentHome()
  const serverNow = useServerNow(30_000)
  const localNow = useNow(10_000)

  const isDesktop = useIsDesktop()
  const [params, setParams] = useSearchParams()
  const [highlighted, setHighlighted] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)

  const data = home.data
  const household = data?.household ?? null
  const loading = home.isLoading
  const noHousehold = !loading && !!data && household === null

  // Una sección que el servidor no mandó (la persona no tiene ese permiso) no deja una tarjeta vacía.
  const showVisits = loading || data?.visitsToday !== undefined
  const showVehicles = loading || data?.vehicles !== undefined
  const showMovements = loading || data?.movements !== undefined

  // La familia sale de una sola fuente, `GET /families/mine`; el resumen solo dice si hay casa y respalda el caso sin permiso.
  const canReadFamily = hasPermission('families.read')
  const mine = useMyHousehold(!!household && canReadFamily)
  const mineLoading = canReadFamily && mine.isLoading
  const myHousehold = mine.data ?? undefined
  const isHead = user?.isHouseholdHead === true
  const canInvite = isHead && myHousehold?.canInvite === true

  const [phoneDismissed, dismissPhone] = useDismissedReminder(user?.id, 'phone')
  // Los tres avisos del rostro se descartan por separado: descartar uno no oculta para siempre otro.
  const [faceDismissed, dismissFace] = useDismissedReminder(user?.id, 'face')
  const [faceFinishDismissed, dismissFaceFinish] = useDismissedReminder(user?.id, 'face-finish')
  const [faceReviewDismissed, dismissFaceReview] = useDismissedReminder(user?.id, 'face-review')
  const device = useDeviceSignals()
  // Solo quien puede registrar su propio rostro consulta el estado; sin dato no se recuerda nada.
  const biometrics = useBiometricState(hasPermission('biometrics.manage-own'))
  const dismissedFace: FaceReminderId[] = [
    ...(faceDismissed ? (['face'] as const) : []),
    ...(faceFinishDismissed ? (['face-finish'] as const) : []),
    ...(faceReviewDismissed ? (['face-review'] as const) : []),
  ]
  const faceReminder = computeFaceReminder({ state: biometrics.data, dismissed: dismissedFace, to: FACE_PROFILE_ROUTE })
  const vehicleRows = dataOf(data?.vehicles)
  const reminders = loading
    ? []
    : [
        ...computeOnboardingReminders({
        vehicleCount: vehicleRows ? vehicleRows.length : undefined,
        isHouseholdHead: isHead,
        canInvite,
        // Miembros vigentes (no los deshabilitados), incluido el titular.
        householdMemberCount: myHousehold?.members.filter((member) => member.status !== 'disabled').length,
        pendingInvitations: myHousehold?.pendingInvitations,
        hasPhone: !user || (typeof user.phone === 'string' && user.phone.trim() !== ''),
        phoneDismissed,
        device,
      }),
        ...(faceReminder ? [faceReminder] : []),
      ]

  const handleDismiss = (id: OnboardingReminderId) => {
    if (id === 'phone') dismissPhone()
    if (id === 'face') dismissFace()
    if (id === 'face-finish') dismissFaceFinish()
    if (id === 'face-review') dismissFaceReview()
  }

  const wantsHousehold = params.get(HOUSEHOLD_PARAM) === '1'
  // También se espera a que la familia termine de cargar: con el esqueleto la tarjeta es baja y al crecer quedaría fuera de lugar.
  const householdReady = !!household && !loading && !home.isFailed && !mineLoading

  // Se llega a la tarjeta de la familia: baja hasta ella, le da el foco y la resalta un momento.
  useEffect(() => {
    if (!wantsHousehold || !householdReady) return
    const card = document.getElementById(HOUSEHOLD_CARD_ID)
    if (!card) return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    // Una tarjeta alta (muchas personas y solicitudes) centrada deja a la vista solo su cabecera: se alinea arriba.
    const tall = card.getBoundingClientRect().height > window.innerHeight * 0.6
    card.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: tall ? 'start' : 'center' })
    card.focus({ preventScroll: true })
    setHighlighted(true)
    // Se quita de la URL para no repetirlo al volver o al refrescar los datos.
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.delete(HOUSEHOLD_PARAM)
        return next
      },
      { replace: true },
    )
  }, [wantsHousehold, householdReady, setParams])

  useEffect(() => {
    if (!highlighted) return
    const timer = window.setTimeout(() => setHighlighted(false), HIGHLIGHT_MS)
    return () => window.clearTimeout(timer)
  }, [highlighted])

  const canOpenVisits = hasPermission('visits.read')
  const canCreateVisit = hasPermission('visits.create')
  const canOpenVehicles = hasPermission('vehicles.read')
  const canCreateVehicle = hasPermission('vehicles.create')
  const familyLink: HomeCardLink | null = canReadFamily ? { to: '/settings/families', label: 'Ver familia' } : null

  const actions: GreetingAction[] = []
  if (household && canCreateVisit) actions.push({ to: '/visits?new=1', label: 'Invitar visita', icon: 'plus', primary: true })
  if (household && canCreateVehicle) {
    actions.push({ to: '/vehicles?new=1', label: 'Agregar vehículo', icon: 'plus', hideOnMobile: true })
  }

  const summary = household ? buildSummary(dataOf(data?.visitsToday), vehicleRows) : []
  // "Casa 7" necesita el tipo de la unidad: mientras llega, el saludo no muestra un "7" suelto.
  const place = mineLoading ? null : householdPlace(household, myHousehold?.unit)

  // Un refetch que falla no borra la familia ya cargada: el error solo se muestra si no hay nada que mostrar.
  const familyFailed = canReadFamily && mine.isError && mine.data === undefined

  const pending = (
    <div key="pending" className="empty:hidden">
      <PendingResponses />
    </div>
  )
  const setup = (
    <div key="setup" className="empty:hidden">
      <SetupReminders reminders={reminders} onInvite={() => setInviteOpen(true)} onDismiss={handleDismiss} />
    </div>
  )
  const visitsCard = showVisits ? (
    <VisitsTodayCard
      section={data?.visitsToday}
      loading={loading}
      onRetry={home.refetch}
      now={serverNow}
      canOpenVisits={canOpenVisits}
      canCreateVisit={canCreateVisit}
    />
  ) : null
  const movementsCard = showMovements ? (
    <MovementsCard section={data?.movements} loading={loading} onRetry={home.refetch} now={serverNow} />
  ) : null
  const vehiclesCard = showVehicles ? (
    <VehiclesCard
      section={data?.vehicles}
      loading={loading}
      onRetry={home.refetch}
      now={serverNow}
      canOpenVehicles={canOpenVehicles}
      canCreateVehicle={canCreateVehicle}
    />
  ) : null
  const familyCard = (
    <FamilyCard
      household={myHousehold ?? null}
      loading={loading || mineLoading}
      failed={familyFailed}
      onRetry={() => void mine.refetch()}
      summary={household ? { ok: true, data: household } : undefined}
      viewerId={user?.id ?? ''}
      isHead={isHead}
      onInvite={() => setInviteOpen(true)}
      link={familyLink}
      highlighted={highlighted}
    />
  )

  return (
    <div className="flex flex-col gap-5 lg:gap-6">
      <HomeGreeting name={user?.name} place={place} updatedAt={home.updatedAt} now={localNow} actions={actions}>
        {summary.length > 0 ? (
          <p className="max-w-[60ch] text-base text-fg-muted">
            {summary.map((part, index) =>
              part.strong ? (
                // Las partes son fijas y se ordenan siempre igual: el índice es una clave estable.
                <strong key={index} className="font-semibold text-fg">
                  {part.text}
                </strong>
              ) : (
                <span key={index}>{part.text}</span>
              ),
            )}
          </p>
        ) : null}
      </HomeGreeting>

      {home.isStale ? <OfflineNotice updatedAt={home.updatedAt} /> : null}

      {home.isFailed ? (
        <HomePageError onRetry={home.refetch} />
      ) : noHousehold ? (
        <>
          <PendingResponses />
          <SetupReminders reminders={reminders} onInvite={() => setInviteOpen(true)} onDismiss={handleDismiss} />
          <NoHouseholdCard />
        </>
      ) : (
        <HomeLayout
          desktop={isDesktop}
          top={[pending, setup]}
          visits={visitsCard}
          movements={movementsCard}
          vehicles={vehiclesCard}
          family={familyCard}
        />
      )}

      {isHead ? <InviteMemberSheet open={inviteOpen} onClose={() => setInviteOpen(false)} /> : null}
    </div>
  )
}
