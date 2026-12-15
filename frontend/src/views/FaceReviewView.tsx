import { InformationCircleIcon, ViewfinderCircleIcon } from '@heroicons/react/24/outline'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { FaceReviewDuplicates } from '@/components/face-review/FaceReviewDuplicates'
import { FaceReviewQueue } from '@/components/face-review/FaceReviewQueue'
import { FaceReviewResults } from '@/components/face-review/FaceReviewResults'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { BIOMETRICS_MANAGE_PERMISSION } from '@/helpers/biometricAdmin'
import {
  ALL_REVIEWS_PARAM,
  DAYS_PARAM,
  ORGANIZATION_PARAM,
  PAGE_PARAM,
  PASSAGE_PARAM,
  SIMILARITY_PARAM,
  TAB_PARAM,
  readBlindOnly,
  readFaceReviewTab,
  readMinSimilarity,
  readResultDays,
  type FaceReviewTab,
} from '@/helpers/faceReviewView'
import { FACE_REVIEW_TAG, FACE_REVIEW_TITLE, ORGANIZATION_PICKER, TAB_LABELS, TRIAL_NOTICE } from '@/helpers/faceReviewViewText'
import { useFaceReviewPassages } from '@/hooks/useFaceReview'
import { usePermissions } from '@/hooks/usePermissions'
import { useUpdateSearchParams } from '@/hooks/useUpdateSearchParams'
import { FACE_DUPLICATES_DEFAULT_SIMILARITY } from '@/types/faceReview'

/**
 * "Reconocimiento en el acceso" (en prueba): revisar a ciegas lo que identificó el sistema, medir si acierta y detectar
 * rostros duplicados. Pestaña, filtros y paso abierto viven en la URL. El super administrador elige el condominio.
 */
export function FaceReviewView() {
  const { params, update } = useUpdateSearchParams()
  const { isSuperAdmin, hasPermission } = usePermissions()
  const tab = readFaceReviewTab(params)
  const organizationParam = params.get(ORGANIZATION_PARAM)
  const organizationId = isSuperAdmin && organizationParam ? organizationParam : undefined
  const needsOrganization = isSuperAdmin && organizationId === undefined
  const summary = useFaceReviewPassages({ limit: 1, organizationId }, { enabled: !needsOrganization })
  // Con otro condominio elegido, el conteo del anterior no se muestra mientras llega el nuevo.
  const pending = summary.isPlaceholderData ? null : (summary.data?.pendingCount ?? null)
  const scope = organizationId ?? 'own'
  const canOpenFaceRegistry = hasPermission(BIOMETRICS_MANAGE_PERMISSION) && hasPermission('users.read') && hasPermission('users.update')

  const options: ReadonlyArray<SegmentedControlOption<FaceReviewTab>> = [
    { value: 'review', label: TAB_LABELS.review, badge: pending ?? undefined, badgeLabel: pending === null ? undefined : `${pending} ${pending === 1 ? 'pendiente' : 'pendientes'}` },
    { value: 'results', label: TAB_LABELS.results },
    { value: 'duplicates', label: TAB_LABELS.duplicates },
  ]

  const changeTab = (next: FaceReviewTab) =>
    update({ [TAB_PARAM]: next === 'review' ? null : next, [PASSAGE_PARAM]: null, [PAGE_PARAM]: null })

  const header = (
    <ModuleHeader
      title={FACE_REVIEW_TITLE}
      badge={<StatusChip tone="accent">{FACE_REVIEW_TAG}</StatusChip>}
      actions={<SegmentedControl aria-label="Secciones" options={options} value={tab} onChange={changeTab} className="max-lg:w-full max-lg:[&>button]:flex-1 lg:[&>button]:min-h-11" />}
      fullWidthActions
    />
  )

  const picker = isSuperAdmin ? (
    <div className="max-w-sm">
      <CondominiumSelect
        label={ORGANIZATION_PICKER.label}
        description={ORGANIZATION_PICKER.helper}
        value={organizationId ?? ''}
        onChange={(event) => update({ [ORGANIZATION_PARAM]: event.target.value || null, [PASSAGE_PARAM]: null, [PAGE_PARAM]: null })}
      />
    </div>
  ) : null

  let content
  if (needsOrganization) {
    content = <StateBox icon={ViewfinderCircleIcon} title={ORGANIZATION_PICKER.emptyTitle} description={ORGANIZATION_PICKER.emptyBody} />
  } else if (tab === 'results') {
    content = (
      <FaceReviewResults
        key={scope}
        organizationId={organizationId}
        days={readResultDays(params)}
        blindOnly={readBlindOnly(params)}
        onDaysChange={(days) => update({ [DAYS_PARAM]: days === 30 ? null : String(days) })}
        onBlindChange={(blindOnly) => update({ [ALL_REVIEWS_PARAM]: blindOnly ? null : '1' })}
        onGoReview={() => changeTab('review')}
      />
    )
  } else if (tab === 'duplicates') {
    content = (
      <FaceReviewDuplicates
        key={scope}
        organizationId={organizationId}
        minSimilarity={readMinSimilarity(params)}
        canOpenFaceRegistry={canOpenFaceRegistry}
        onApply={(value) => update({ [SIMILARITY_PARAM]: Math.abs(value - FACE_DUPLICATES_DEFAULT_SIMILARITY) < 0.0001 ? null : String(value) })}
      />
    )
  } else {
    content = <FaceReviewQueue key={scope} organizationId={organizationId} onOpenResults={() => changeTab('results')} />
  }

  return (
    <div>
      {header}
      <div className="flex flex-col gap-5 lg:gap-[22px]">
        <p className="flex items-start gap-2.5 rounded-2xl bg-surface-2 px-4 py-3 text-sm text-fg">
          <InformationCircleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-fg-muted" />
          <span>
            <b className="font-semibold">{TRIAL_NOTICE.lead}</b> {TRIAL_NOTICE.body}
          </span>
        </p>
        {picker}
        {content}
      </div>
    </div>
  )
}
