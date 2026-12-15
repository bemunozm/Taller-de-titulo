import { PersonAvatars } from '@/components/household/PersonAvatars'
import type { FaceReminder } from '@/helpers/biometrics'
import { householdPlace, householdSummary } from '@/helpers/residentHome'
import type { HomeSection, Household, VehicleRow } from '@/types/home'
import { FaceReminderRow } from './FaceReminderRow'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HomeSkeleton, SectionState } from './HomeStates'
import { VehicleRows } from './VehicleRows'

interface HouseholdBodyProps {
  household: Household
  /** La casa ya escrita ("Casa 7"); sin ella se usa lo que trae el resumen. */
  place?: string | null
}

/** La casa, cuántas personas son y quiénes, según el resumen de Inicio. */
export function HouseholdBody({ household, place }: HouseholdBodyProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate text-lg leading-snug font-semibold text-fg">{place ?? householdPlace(household)}</p>
        <p className="text-sm text-fg-muted">{householdSummary(household)}</p>
      </div>
      <PersonAvatars people={household.members} total={household.memberCount} max={4} />
    </div>
  )
}

interface HouseholdCardProps {
  /** `Tu casa` en Administración; `Tu familia` en el Inicio del residente. */
  title: string
  section: HomeSection<Household> | undefined
  loading: boolean
  onRetry: () => void
  link: HomeCardLink | null
  /** La casa con su tipo ("Casa 7"), cuando se conoce; el resumen solo trae el identificador. */
  place?: string | null
  /** Vehículos de la familia (Administración); su propia sección, con su propio error. Sin ella, no se muestran. */
  vehicles?: HomeSection<VehicleRow[]>
  now?: Date
  highlighted?: boolean
  /** Invitación a registrar el rostro, al pie de la tarjeta. Sin ella la tarjeta no cambia. */
  faceReminder?: FaceReminder | null
  onDismissFaceReminder?: () => void
}

/** La familia de quien inicia sesión: la casa, cuántas personas son, quiénes y, si se pide, sus vehículos. */
export function HouseholdCard({ title, section, loading, onRetry, link, place, vehicles, now, highlighted, faceReminder, onDismissFaceReminder }: HouseholdCardProps) {
  return (
    <HomeCard id="household" title={title} link={link} highlighted={highlighted}>
      <SectionState
        section={section}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={1} label="Cargando tu casa" />}
      >
        {(household) => <HouseholdBody household={household} place={place} />}
      </SectionState>
      {vehicles ? (
        <div className="border-t border-hairline pt-3">
          <SectionState
            section={vehicles}
            loading={loading}
            onRetry={onRetry}
            skeleton={<HomeSkeleton rows={2} label="Cargando los vehículos de tu casa" />}
          >
            {(rows) =>
              rows.length === 0 ? (
                <p className="text-sm text-fg-muted">Aún no hay vehículos registrados en tu casa.</p>
              ) : (
                <VehicleRows vehicles={rows} now={now ?? new Date()} />
              )
            }
          </SectionState>
        </div>
      ) : null}
      {faceReminder ? <FaceReminderRow reminder={faceReminder} onDismiss={onDismissFaceReminder} /> : null}
    </HomeCard>
  )
}
