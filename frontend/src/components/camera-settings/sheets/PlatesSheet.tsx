import { AdjustmentsHorizontalIcon, ArrowPathIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useMemo, useState } from 'react'
import { toast } from 'react-toastify'
import { getCameraLprSettings, resetCameraLprSettings, updateCameraLprSettings } from '@/api/CameraAPI'
import { BottomSheet } from '@/components/ui/BottomSheet'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import {
  arrowSideFor,
  exitSideFor,
  meaningForRole,
  type CameraRole,
  type TravelMeaning,
} from '@/helpers/directionLine'
import {
  lprSettingsQueryKey,
  toLprFormValues,
  toLprSettingsPayload,
  usesWorkerDetectionDefaults,
  type LprFormValues,
} from '@/helpers/lprSettings'
import { LPR_ACTIONS, LPR_DIRECTIONS, type DirectionLine, type LprAction, type LprSettings, type ZonePoint } from '@/types/index'
import { DRAW_COLORS, LINE_COLOR } from '../editor/editorColors'
import { hasPendingDrawing, toPolygons } from '../editor/editorState'
import { ImageEditor } from '../editor/ImageEditor'
import { useImageEditor } from '../editor/useImageEditor'
import { RadioChoice, ToggleSwitch, ToolCard } from './controls'
import { PlatesAdvancedFields, type PlatesAdvancedValues } from './PlatesAdvancedFields'
import {
  ACCESS_WARNING,
  ACTION_HELP,
  COUNTS_TRAFFIC_HELP,
  COUNTS_TRAFFIC_LABEL,
  LINE_CROSSING_LABEL,
  LINE_PRIORITY_NOTE,
  MEANING_RADIO_HELP,
  RESET_PLATES_COPY,
  SAVED_MESSAGE,
  describeDirection,
  describeLineCrossing,
  describeLineCard,
  describeZoneCard,
  platesFormSchema,
} from './platesCopy'
import {
  QUALITY_PRESET_HELP,
  QUALITY_PRESET_LABELS,
  detectQualityPreset,
  qualityFieldsFor,
  type QualityPreset,
} from './platesQuality'
import {
  ConfirmOverlay,
  FooterAlert,
  Notice,
  ReadOnlyBanner,
  SectionHeading,
  SheetFooterBar,
  SheetLayout,
} from './SheetLayout'
import { describeCamera, type SheetCamera } from './sheetCamera'
import { useSheetExit, type SheetExit } from './useSheetExit'

export interface PlatesSheetProps {
  camera: SheetCamera
  /** Con `cameras.enable-ia`; sin él la hoja es de solo lectura. */
  canEdit: boolean
  open: boolean
  onClose: () => void
}

type PlatesFields = Omit<LprFormValues, 'zone' | 'directionLine'>

const ACTION_OPTIONS: ReadonlyArray<SegmentedControlOption<LprAction>> = LPR_ACTIONS.map((value) => ({
  value,
  label: value === 'register' ? 'Solo registrar' : 'Abrir el portón',
}))

const DIRECTION_LABELS = { entry: 'Entran', exit: 'Salen', both: 'Ambos' } as const

const DIRECTION_OPTIONS: ReadonlyArray<SegmentedControlOption<CameraRole>> = LPR_DIRECTIONS.map((value) => ({
  value,
  label: DIRECTION_LABELS[value],
}))

// `*:min-w-0`: sin él cada segmento no baja de su texto y la fila se desborda en pantallas angostas.
const FULL_WIDTH_SEGMENTS = 'flex! w-full *:min-w-0 *:flex-1'

const ADVANCED_KEYS = ['detectorImgsz', 'sampleFps', 'minWidth', 'maxWidth', 'minRatio', 'maxRatio', 'confirmReads', 'plateRotationDeg'] as const

function splitFields(values: LprFormValues): PlatesFields {
  const { zone, directionLine, ...fields } = values
  void zone
  void directionLine
  return fields
}

function buildValues(fields: PlatesFields, zone: ZonePoint[][], directionLine: DirectionLine | null): LprFormValues {
  return { ...fields, zone, directionLine }
}

type FieldErrors = Partial<Record<keyof LprFormValues, string>>

function collectErrors(result: ReturnType<typeof platesFormSchema.safeParse>): FieldErrors {
  if (result.success) return {}
  const errors: FieldErrors = {}
  for (const issue of result.error.issues) {
    const key = issue.path[0]
    if (typeof key === 'string' && !(key in errors)) errors[key as keyof LprFormValues] = issue.message
  }
  return errors
}

export function PlatesSheet({ camera, canEdit, open, onClose }: PlatesSheetProps) {
  const exit = useSheetExit(open, onClose)

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      size="wide"
      desktopSurface="surface"
      spacious
      mobileLayout="fullscreen"
      dismissible={!exit.guard.busy}
      onCloseAttempt={exit.guard.dirty ? exit.attemptClose : undefined}
    >
      <PlatesSheetContent camera={camera} canEdit={canEdit} onClose={onClose} exit={exit} />
    </BottomSheet>
  )
}

interface ContentProps {
  camera: SheetCamera
  canEdit: boolean
  onClose: () => void
  exit: SheetExit
}

/** Carga la configuración; el formulario se monta solo cuando ya hay datos. */
function PlatesSheetContent({ camera, canEdit, onClose, exit }: ContentProps) {
  // Sin caché al cerrar: cada apertura parte de lo que hay en el servidor.
  const query = useQuery({
    queryKey: lprSettingsQueryKey(camera.id),
    queryFn: () => getCameraLprSettings(camera.id),
    refetchOnWindowFocus: false,
    // Datos nuevos del servidor no deben marcar la hoja como modificada ni pisar lo editado.
    refetchOnReconnect: false,
    gcTime: 0,
  })

  if (query.data) {
    return <PlatesSheetForm camera={camera} canEdit={canEdit} initial={query.data.lprSettings} onClose={onClose} exit={exit} />
  }

  const closeFooter = (
    <SheetFooterBar canEdit={false} dirty={false} saving={false} busy={false} onSave={() => undefined} onCancel={onClose} />
  )

  if (query.isError) {
    return (
      <SheetLayout
        title="Patentes"
        description={describeCamera(camera)}
        editor={<div className="aspect-video w-full max-lg:hidden lg:rounded-[14px] bg-surface-2" aria-hidden="true" />}
        controls={
          <StateBox
            icon={ExclamationCircleIcon}
            iconClassName="text-danger"
            title="No pudimos cargar la configuración"
            description="Revisa tu conexión e inténtalo de nuevo."
            role="alert"
            action={
              <button type="button" className={SECONDARY_BUTTON} onClick={() => void query.refetch()}>
                <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
                Reintentar
              </button>
            }
          />
        }
        footer={closeFooter}
      />
    )
  }

  return (
    <SheetLayout
      title="Patentes"
      description={describeCamera(camera)}
      editor={<div aria-hidden="true" className="aspect-video w-full animate-pulse bg-surface-2 motion-reduce:animate-none lg:rounded-[14px]" />}
      controls={
        <div role="status" aria-busy="true" className="flex flex-col gap-4">
          <span className="sr-only">Cargando la configuración</span>
          {[0, 1, 2].map((slot) => (
            <div key={slot} aria-hidden="true" className="h-24 animate-pulse rounded-[14px] bg-surface-2 motion-reduce:animate-none" />
          ))}
        </div>
      }
      footer={closeFooter}
    />
  )
}

interface FormProps extends ContentProps {
  initial: LprSettings | null
}

function PlatesSheetForm({ camera, canEdit, initial, onClose, exit }: FormProps) {
  const queryClient = useQueryClient()
  const sectionId = useId()
  const initialValues = useMemo(() => toLprFormValues(initial), [initial])

  const [fields, setFields] = useState<PlatesFields>(() => splitFields(initialValues))
  const editor = useImageEditor({
    zones: initialValues.zone.map((points) => ({ points })),
    line: initialValues.directionLine,
    tool: 'zones',
  })
  // Con "Ambos" o sin elegir, el significado de la flecha lo elige la persona.
  const [chosenMeaning, setChosenMeaning] = useState<TravelMeaning>('exiting')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [confirmingReset, setConfirmingReset] = useState(false)
  const [alert, setAlert] = useState<{ title: string; detail?: string } | null>(null)

  const { state, actions } = editor
  const zone = useMemo(() => toPolygons(state.zones), [state.zones])
  const values = useMemo(() => buildValues(fields, zone, state.line), [fields, zone, state.line])
  const valuesKey = JSON.stringify(values)
  const initialKey = useMemo(
    () => JSON.stringify(buildValues(splitFields(initialValues), initialValues.zone, initialValues.directionLine)),
    [initialValues],
  )
  const parsed = useMemo(() => platesFormSchema.safeParse(values), [values])
  const errors = useMemo(() => collectErrors(parsed), [parsed])

  const pending = hasPendingDrawing(state)
  const dirty = canEdit && (valuesKey !== initialKey || pending)

  const role = fields.direction as CameraRole
  const fixedMeaning = meaningForRole(role)
  const meaning: TravelMeaning = fixedMeaning ?? chosenMeaning
  const preset = detectQualityPreset(fields)
  const lineCrossingActive = fields.emitOn === 'lineCrossing'

  // Cualquier cambio retira el aviso del pie (ya no describe lo que hay en pantalla).
  useEffect(() => setAlert(null), [valuesKey])

  const saveMutation = useMutation({
    mutationFn: (settings: LprSettings) => updateCameraLprSettings(camera.id, settings),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: lprSettingsQueryKey(camera.id) })
      void queryClient.invalidateQueries({ queryKey: ['cameras'] })
      toast.success(SAVED_MESSAGE)
      onClose()
    },
    onError: (error: Error) => setAlert({ title: 'No se pudo guardar', detail: error.message }),
  })

  const resetMutation = useMutation({
    mutationFn: () => resetCameraLprSettings(camera.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: lprSettingsQueryKey(camera.id) })
      void queryClient.invalidateQueries({ queryKey: ['cameras'] })
      toast.success('Las patentes de esta cámara volvieron a "Solo registrar".')
      onClose()
    },
    onError: (error: Error) => {
      setConfirmingReset(false)
      setAlert({ title: 'No se pudo restablecer', detail: error.message })
    },
  })

  const saving = saveMutation.isPending
  const busy = saving || resetMutation.isPending

  const { setGuard } = exit
  useEffect(() => setGuard({ dirty, busy }), [dirty, busy, setGuard])

  const update = (patch: Partial<PlatesFields>) => setFields((previous) => ({ ...previous, ...patch }))

  // Cambiar el sentido no mueve la flecha dibujada: cambia lo que significa, así que se recalcula
  // `exitSide` para que siga apuntando hacia el mismo lado.
  const changeDirection = (next: CameraRole) => {
    const line = state.line
    if (line) {
      const arrowSide = arrowSideFor(line.exitSide, meaning)
      const exitSide = exitSideFor(arrowSide, meaningForRole(next) ?? chosenMeaning)
      if (exitSide !== line.exitSide) actions.replaceLine({ ...line, exitSide })
    }
    update({ direction: next })
  }

  const changeMeaning = (next: TravelMeaning) => {
    const line = state.line
    if (line) {
      const arrowSide = arrowSideFor(line.exitSide, meaning)
      actions.replaceLine({ ...line, exitSide: exitSideFor(arrowSide, next) })
    }
    setChosenMeaning(next)
  }

  const choosePreset = (next: QualityPreset) => {
    if (next === 'custom') {
      setAdvancedOpen(true)
      return
    }
    update(qualityFieldsFor(next))
  }

  const handleSave = () => {
    if (pending) {
      setAlert({
        title: 'Tienes un dibujo sin terminar',
        detail:
          state.trace.length > 0
            ? 'Cierra la zona con "Cerrar zona" o bórrala antes de guardar.'
            : 'Marca el segundo punto de la línea o bórrala antes de guardar.',
      })
      return
    }
    if (!parsed.success) {
      if (ADVANCED_KEYS.some((key) => errors[key])) setAdvancedOpen(true)
      setAlert({ title: 'Revisa los campos marcados', detail: 'No se guardó nada: hay valores que no son válidos.' })
      return
    }
    // Una cámara sin configuración guardada sí puede guardar sus valores tal cual ("Solo registrar" explícito).
    if (initial !== null && valuesKey === initialKey) {
      toast.info('No hay cambios para guardar')
      onClose()
      return
    }
    setAlert(null)
    saveMutation.mutate(toLprSettingsPayload(parsed.data))
  }

  const directionCopy = describeDirection(fields.action, role)
  const advancedErrors: PlatesAdvancedFieldsErrors = {
    sampleFps: errors.sampleFps,
    minWidth: errors.minWidth,
    maxWidth: errors.maxWidth,
    minRatio: errors.minRatio,
    maxRatio: errors.maxRatio,
    confirmReads: errors.confirmReads,
    plateRotationDeg: errors.plateRotationDeg,
  }
  const advancedHasErrors = ADVANCED_KEYS.some((key) => errors[key])
  const advancedValues: PlatesAdvancedValues = fields
  const usesDefaults = usesWorkerDetectionDefaults(fields)

  const editorNode = (
    <ImageEditor
      editor={editor}
      cameraId={camera.mountPath ?? camera.id}
      cameraName={camera.name}
      active={camera.active !== false}
      readOnly={!canEdit}
      zoneStyle="plates"
      lineKind="direction"
      zonesTool={{ label: 'Zona de lectura', shortLabel: 'Zona' }}
      lineTool={{ label: 'Línea de sentido', shortLabel: 'Línea' }}
      lineMeaning={meaning}
    />
  )

  const controls = (
    <div className="flex flex-col gap-5 pb-2">
      {!canEdit ? (
        <ReadOnlyBanner>Solo lectura. Cambiar la lectura de patentes requiere el permiso de análisis en cámaras.</ReadOnlyBanner>
      ) : null}

      <section aria-labelledby={`${sectionId}-action`} className="flex flex-col gap-2.5">
        <SectionHeading id={`${sectionId}-action`}>¿Qué hace al leer una patente?</SectionHeading>
        <SegmentedControl<LprAction>
          aria-label="¿Qué hace al leer una patente?"
          className={FULL_WIDTH_SEGMENTS}
          options={ACTION_OPTIONS.map((option) => ({ ...option, disabled: !canEdit }))}
          value={fields.action}
          onChange={(action) => update({ action })}
        />
        <p className="text-[13px] leading-snug text-fg-muted">{ACTION_HELP[fields.action]}</p>
        {fields.action === 'access' ? <Notice tone="warning">{ACCESS_WARNING}</Notice> : null}
      </section>

      <section aria-labelledby={`${sectionId}-direction`} className="flex flex-col gap-2.5 border-t border-hairline pt-5">
        <SectionHeading id={`${sectionId}-direction`}>¿Hacia dónde pasan los vehículos?</SectionHeading>
        <SegmentedControl<CameraRole>
          aria-label="¿Hacia dónde pasan los vehículos?"
          className={FULL_WIDTH_SEGMENTS}
          options={DIRECTION_OPTIONS.map((option) => ({ ...option, disabled: !canEdit }))}
          value={role}
          onChange={changeDirection}
        />
        <p className="text-[13px] leading-snug text-fg-muted">{directionCopy.help}</p>
        {directionCopy.warning ? <Notice tone="warning">{directionCopy.warning}</Notice> : null}
      </section>

      <section aria-labelledby={`${sectionId}-where`} className="flex flex-col gap-2.5 border-t border-hairline pt-5">
        <SectionHeading id={`${sectionId}-where`}>¿Dónde lee?</SectionHeading>
        <ToolCard
          color={DRAW_COLORS.green}
          title="Zona de lectura"
          description={describeZoneCard(zone.length)}
          selected={state.tool === 'zones'}
          interactive={canEdit}
          actionLabel="Editar"
          actionName="Editar zona de lectura"
          onSelect={() => actions.setTool('zones')}
        />
        {errors.zone ? (
          <p role="alert" className="text-xs text-danger">
            La zona de lectura no es válida: vuelve a dibujarla (de 3 a 100 puntos por zona, hasta 20 zonas).
          </p>
        ) : null}
        <ToolCard
          color={LINE_COLOR.direction}
          title="Línea de sentido"
          description={describeLineCard(state.line !== null, meaning)}
          selected={state.tool === 'line'}
          interactive={canEdit}
          actionLabel="Editar"
          actionName="Editar línea de sentido"
          onSelect={() => actions.setTool('line')}
        />
        {errors.directionLine ? (
          <p role="alert" className="text-xs text-danger">
            La línea de sentido no es válida: vuelve a dibujarla (debe tener cierto largo y quedar dentro de la imagen).
          </p>
        ) : null}
        {state.line && !lineCrossingActive ? <Notice tone="info">{LINE_PRIORITY_NOTE}</Notice> : null}
        <div className="flex items-start justify-between gap-4 pt-1">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-semibold text-fg">
              {LINE_CROSSING_LABEL}
            </span>
            <p className="text-[13px] leading-snug text-fg-muted">
              {describeLineCrossing(fields.action, state.line !== null, lineCrossingActive)}
            </p>
          </div>
          <ToggleSwitch
            label={LINE_CROSSING_LABEL}
            checked={lineCrossingActive}
            disabled={!canEdit || (!lineCrossingActive && state.line === null)}
            onChange={(checked) => update({ emitOn: checked ? 'lineCrossing' : 'read' })}
          />
        </div>
        {errors.emitOn ? (
          <p role="alert" className="text-xs text-danger">
            {errors.emitOn}
          </p>
        ) : null}
        <div className="flex items-start justify-between gap-4 pt-1">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-semibold text-fg">{COUNTS_TRAFFIC_LABEL}</span>
            <p className="text-[13px] leading-snug text-fg-muted">{COUNTS_TRAFFIC_HELP}</p>
          </div>
          <ToggleSwitch
            label={COUNTS_TRAFFIC_LABEL}
            checked={fields.countsTraffic}
            disabled={!canEdit}
            onChange={(checked) => update({ countsTraffic: checked })}
          />
        </div>
        {state.line && fixedMeaning === null ? (
          <div className="flex flex-col gap-1">
            <RadioChoice<TravelMeaning>
              name={`${sectionId}-meaning`}
              legend="Quien cruza hacia la flecha:"
              value={meaning}
              disabled={!canEdit}
              options={[
                { value: 'entering', label: 'Entra' },
                { value: 'exiting', label: 'Sale' },
              ]}
              onChange={changeMeaning}
            />
            <p className="text-xs text-fg-muted">{MEANING_RADIO_HELP}</p>
          </div>
        ) : null}
      </section>

      <section aria-labelledby={`${sectionId}-quality`} className="flex flex-col gap-2.5 border-t border-hairline pt-5">
        <SectionHeading
          id={`${sectionId}-quality`}
          aside={
            <button
              type="button"
              aria-expanded={advancedOpen}
              aria-controls={`${sectionId}-advanced`}
              onClick={() => setAdvancedOpen((open) => !open)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-[13px] font-semibold text-accent transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
            >
              <AdjustmentsHorizontalIcon aria-hidden="true" className="size-4" />
              Ajustes avanzados
              {advancedHasErrors && !advancedOpen ? <span aria-hidden="true" className="size-2 rounded-full bg-danger" /> : null}
            </button>
          }
        >
          Calidad de lectura
        </SectionHeading>
        <SegmentedControl<QualityPreset>
          aria-label="Calidad de lectura"
          className={FULL_WIDTH_SEGMENTS}
          options={(Object.keys(QUALITY_PRESET_LABELS) as QualityPreset[]).map((value) => ({
            value,
            label: QUALITY_PRESET_LABELS[value],
            disabled: !canEdit,
          }))}
          value={preset}
          onChange={choosePreset}
        />
        <p className="text-[13px] leading-snug text-fg-muted">{QUALITY_PRESET_HELP[preset]}</p>
        {preset === 'custom' && usesDefaults ? (
          <Notice tone="warning" role="status">
            Con los valores por defecto esta cámara probablemente no lea patentes de autos en movimiento; usa los valores recomendados.
          </Notice>
        ) : null}
        {advancedOpen ? (
          <PlatesAdvancedFields
            id={`${sectionId}-advanced`}
            values={advancedValues}
            errors={advancedErrors}
            disabled={!canEdit}
            onChange={update}
          />
        ) : null}
      </section>
    </div>
  )

  const overlay = confirmingReset ? (
    <ConfirmOverlay
      title={RESET_PLATES_COPY.title}
      description={RESET_PLATES_COPY.description}
      confirmLabel={resetMutation.isPending ? 'Restableciendo…' : 'Restablecer'}
      cancelLabel="Cancelar"
      tone="danger"
      busy={resetMutation.isPending}
      onConfirm={() => resetMutation.mutate()}
      onCancel={() => setConfirmingReset(false)}
    />
  ) : exit.confirming ? (
    <ConfirmOverlay
      title="¿Salir sin guardar?"
      description="Hay cambios sin guardar en las patentes de esta cámara. Si sales, se pierden."
      confirmLabel="Salir sin guardar"
      cancelLabel="Seguir editando"
      onConfirm={exit.leave}
      onCancel={exit.keepEditing}
    />
  ) : undefined

  return (
    <SheetLayout
      title="Patentes"
      description={describeCamera(camera)}
      editor={editorNode}
      controls={controls}
      footer={
        <SheetFooterBar
          canEdit={canEdit}
          dirty={dirty}
          saving={saving}
          busy={busy}
          alert={alert ? <FooterAlert title={alert.title}>{alert.detail}</FooterAlert> : undefined}
          onSave={handleSave}
          onCancel={exit.attemptClose}
          onReset={() => setConfirmingReset(true)}
        />
      }
      overlay={overlay}
    />
  )
}

type PlatesAdvancedFieldsErrors = Parameters<typeof PlatesAdvancedFields>[0]['errors']

