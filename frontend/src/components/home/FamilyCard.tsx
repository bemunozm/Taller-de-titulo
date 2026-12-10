import { UserPlusIcon } from '@heroicons/react/24/outline'
import { HouseholdInvitationsList } from '@/components/onboarding/HouseholdInvitationsList'
import { HouseholdMembersList } from '@/components/onboarding/HouseholdMembersList'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { describeHouseholdSize, isHouseholdFull } from '@/helpers/familyInvite'
import { unitPlace } from '@/helpers/residentHome'
import type { Household as MyHousehold } from '@/types/household'
import type { HomeSection, Household as HouseholdSummary } from '@/types/home'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HomeSectionError, HomeSkeleton } from './HomeStates'
import { HouseholdBody } from './HouseholdCard'

const NOTICE_CLASS = 'rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-fg-muted'

interface FamilyBodyProps {
  household: MyHousehold
  viewerId: string
  isHead: boolean
  onInvite: () => void
}

function FamilyBody({ household, viewerId, isHead, onInvite }: FamilyBodyProps) {
  const full = isHouseholdFull(household.currentMembers, household.maxMembers)
  const place = unitPlace(household.unit)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-lg leading-snug font-semibold text-fg">{household.name || 'Tu hogar'}</p>
          {place ? <p className="text-sm text-fg-muted">{place}</p> : null}
        </div>
        <p className="shrink-0 text-sm text-fg-muted">{describeHouseholdSize(household.currentMembers, household.maxMembers)}</p>
      </div>

      <HouseholdMembersList members={household.members} viewerId={viewerId} canResend={isHead} />

      {isHead ? (
        <>
          <HouseholdInvitationsList invitations={household.invitations} canCancel compact />
          {full ? (
            <p role="status" className={NOTICE_CLASS}>
              Tu hogar ya llegó al máximo de {household.maxMembers} personas, contando las solicitudes pendientes. Si necesitas
              sumar a alguien más, pídeselo a la administración.
            </p>
          ) : !household.canInvite ? (
            <p role="status" className={NOTICE_CLASS}>
              Por ahora no puedes invitar a más personas. Consulta con la administración.
            </p>
          ) : (
            <button type="button" onClick={onInvite} className={`${SECONDARY_BUTTON} self-start`}>
              <UserPlusIcon aria-hidden="true" className="size-4" />
              Invitar a un familiar
            </button>
          )}
        </>
      ) : null}
    </div>
  )
}

interface FamilyCardProps {
  /** El hogar de `GET /families/mine`; `null` si no lo tiene o no se pudo leer con forma válida. */
  household: MyHousehold | null | undefined
  loading: boolean
  failed: boolean
  onRetry: () => void
  /** Resumen de Inicio: se muestra solo cuando `GET /families/mine` no entrega el hogar. */
  summary: HomeSection<HouseholdSummary> | undefined
  viewerId: string
  /** Es el titular del hogar. */
  isHead: boolean
  onInvite: () => void
  link: HomeCardLink | null
  highlighted?: boolean
}

/**
 * "Tu familia" del residente: quiénes viven en su hogar con su estado, las solicitudes del titular y la acción
 * de invitar. Lee `GET /families/mine` y carga y falla por sí sola: si falla, el resto de Inicio sigue.
 */
export function FamilyCard({ household, loading, failed, onRetry, summary, viewerId, isHead, onInvite, link, highlighted }: FamilyCardProps) {
  return (
    <HomeCard id="household" title="Tu familia" link={link} highlighted={highlighted}>
      {loading ? (
        <HomeSkeleton rows={2} label="Cargando tu familia" />
      ) : household ? (
        // Lo ya cargado se queda aunque un refetch posterior falle: el error es solo para cuando no hay nada que mostrar.
        <FamilyBody household={household} viewerId={viewerId} isHead={isHead} onInvite={onInvite} />
      ) : failed ? (
        <HomeSectionError onRetry={onRetry} />
      ) : summary?.ok ? (
        <HouseholdBody household={summary.data} />
      ) : null}
    </HomeCard>
  )
}
