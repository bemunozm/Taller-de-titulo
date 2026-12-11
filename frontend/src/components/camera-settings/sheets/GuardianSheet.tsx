import { PlusIcon, TrashIcon } from '@heroicons/react/24/outline'
import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useId, useMemo, useState, type ChangeEvent } from 'react'
import { toast } from 'react-toastify'
import { updateCameraGuardianFace, updateCameraGuardianPassageLine, updateCameraGuardianZones } from '@/api/CameraAPI'
import { BottomSheet } from '@/components/ui/BottomSheet'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { FormField } from '@/components/visits/VisitFormFields'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { faceModeCapturesFace, faceModeCompares, faceModeExtraPermission } from '@/helpers/guardianFaceMode'
import { getApiErrorStatus, getUserFacingErrorMessage } from '@/helpers/httpErrors'
import { directionLineLength } from '@/helpers/directionLine'
import { describePassageLine } from '@/helpers/pedestrianPassage'
import {
  DIRECTION_LINE_MIN_LENGTH,
  GUARDIAN_FACE_MODES,
  GUARDIAN_ZONE_TYPES,
  LOITER_SECONDS,
  parseGuardianFaceMode,
  parseGuardianZones,
  type Camera,
  type DirectionLine,
  type GuardianFaceMode,
  type GuardianZoneType,
} from '@/types/index'
import { GUARDIAN_ZONE_COLOR, LINE_COLOR } from '../editor/editorColors'
import { hasPendingDrawing, toGuardianZoneList, type EditorZone } from '../editor/editorState'
import { ImageEditor } from '../editor/ImageEditor'
import { useImageEditor } from '../editor/useImageEditor'
import { ToolCard } from './controls'
import { FaceModeChoice, type FaceModeOption } from './FaceModeChoice'
import { SAVED_MESSAGE } from './platesCopy'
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
import { useSheetExit } from './useSheetExit'

export interface GuardianSheetCamera extends SheetCamera {
  /** El Guardián está encendido en la cámara. */
  enableGuardian: boolean
  guardianZones?: Camera['guardianZones']
  guardianPassageLine?: Camera['guardianPassageLine']
  /** Nivel de rostro guardado; ausente = apagado. */
  guardianFaceMode?: GuardianFaceMode
}

export type GuardianSheetTool = 'zones' | 'passage-line'

export interface GuardianSheetProps {
  camera: GuardianSheetCamera
  /** Con `cameras.update`; sin él las zonas y la línea son de solo lectura. */
  canEdit: boolean
  /**
   * Niveles del rostro que la persona puede poner (`selectableFaceModes`): vacío sin `cameras.enable-ia` (el selector es de
   * solo lectura) y sin `shadow` si le falta `biometrics.manage`.
   */
  faceModes: ReadonlyArray<GuardianFaceMode>
  /** La función de rostro del condominio está encendida; `undefined` = no se sabe (el servidor responde 409 si está apagada). */
  faceFunctionEnabled?: boolean
  /** Herramienta con la que abre: las zonas o la línea de paso. */
  initialTool: GuardianSheetTool
  open: boolean
  onClose: () => void
  /** Se llama cuando algo quedó guardado (todo o solo una parte), para que quien abre refresque sus datos. */
  onSaved?: () => void
}

const ZONE_TYPE_LABELS: Record<GuardianZoneType, string> = {
  intrusion: 'Intrusión',
  loitering: 'Merodeo',
  'gate-safety': 'Protege el portón',
}

const GATE_SAFETY_DESCRIPTION = 'No avisa. Mientras haya una persona en la zona, el portón no se abre solo por patente.'

function describeZoneType(zone: Pick<EditorZone, 'type' | 'loiterSeconds'>): string {
  switch (zone.type) {
    case 'intrusion':
      return 'Avisa a portería apenas una persona entra en la zona.'
    case 'loitering':
      return `Avisa si alguien se queda más de ${zone.loiterSeconds} segundos.`
    case 'gate-safety':
      return GATE_SAFETY_DESCRIPTION
  }
}

const TYPE_OPTIONS: ReadonlyArray<SegmentedControlOption<GuardianZoneType>> = GUARDIAN_ZONE_TYPES.map((value) => ({
  value,
  label: ZONE_TYPE_LABELS[value],
}))

const FACE_MODE_OPTIONS: ReadonlyArray<FaceModeOption> = [
  { value: 'off', title: 'Apagado', description: 'No se guarda nada del rostro.' },
  {
    value: 'bestshot',
    title: 'Guardar el mejor recorte',
    description: 'Junto a la foto del paso se guarda un recorte del rostro, para revisar quién cruzó. No se compara con nadie.',
  },
  {
    value: 'shadow',
    title: 'Comparar con rostros registrados (en prueba)',
    description:
      'Además compara el rostro de quien cruza con los residentes que registraron el suyo. El resultado solo lo ve la administración, no abre nada ni avisa a nadie.',
  },
]

const FACE_NEEDS_PERMISSION = 'Necesitas permiso para administrar el registro de rostros.'
const FACE_FUNCTION_OFF = 'El registro de rostros está apagado en esta instalación.'
const FACE_COMPARE_NOTICE =
  'Se procesará el rostro de todas las personas que crucen por esta cámara, también de quienes no se registraron. Asegúrate de tener un aviso visible en el acceso.'

type FaceBlock = 'permission' | 'function-off'

/** El servidor puede rechazar `shadow` con 403 (falta permiso) o 409 (función apagada); se explica sin tecnicismos. */
function faceBlockOf(error: unknown): FaceBlock | null {
  const status = getApiErrorStatus(error)
  if (status === 403) return 'permission'
  if (status === 409) return 'function-off'
  return null
}

type SavePart = 'las zonas' | 'la línea de paso' | 'el rostro de quien cruza'

const RETRY_LABEL: Record<SavePart, string> = {
  'las zonas': 'solo las zonas',
  'la línea de paso': 'solo la línea',
  'el rostro de quien cruza': 'solo el rostro',
}

function failureTitle(parts: ReadonlyArray<SavePart>): string {
  if (parts.length === 1) return parts[0] === 'las zonas' ? 'No se guardaron las zonas' : `No se guardó ${parts[0]}`
  return `No se guardaron ${parts.join(' ni ')}`
}

const FULL_WIDTH_SEGMENTS = 'flex! w-full *:min-w-0 *:flex-1'

const LOITER_RANGE_MESSAGE = `El tiempo va de ${LOITER_SECONDS.min} a ${LOITER_SECONDS.max} segundos (10 minutos).`

export function GuardianSheet({ camera, canEdit, faceModes, faceFunctionEnabled, initialTool, open, onClose, onSaved }: GuardianSheetProps) {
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
      <GuardianSheetForm
        camera={camera}
        canEdit={canEdit}
        faceModes={faceModes}
        faceFunctionEnabled={faceFunctionEnabled}
        initialTool={initialTool}
        onClose={onClose}
        onSaved={onSaved}
        exit={exit}
      />
    </BottomSheet>
  )
}

interface FormProps {
  camera: GuardianSheetCamera
  canEdit: boolean
  faceModes: ReadonlyArray<GuardianFaceMode>
  faceFunctionEnabled?: boolean
  initialTool: GuardianSheetTool
  onClose: () => void
  onSaved?: () => void
  exit: ReturnType<typeof useSheetExit>
}

function zonesKeyOf(zones: ReadonlyArray<EditorZone>): string {
  return JSON.stringify(toGuardianZoneList(zones))
}

function lineKeyOf(line: DirectionLine | null): string {
  return JSON.stringify(line)
}

function GuardianSheetForm({ camera, canEdit, faceModes, faceFunctionEnabled, initialTool, onClose, onSaved, exit }: FormProps) {
  const queryClient = useQueryClient()
  const sectionId = useId()

  const initialZones = useMemo(() => parseGuardianZones(camera.guardianZones), [camera.guardianZones])
  const initialLine = camera.guardianPassageLine ?? null
  const editor = useImageEditor({
    zones: initialZones,
    line: initialLine,
    tool: initialTool === 'passage-line' ? 'line' : 'zones',
  })
  const { state, actions } = editor

  // Lo ya guardado en el servidor: guardar envía solo lo que cambió y un fallo parcial no se repite entero.
  const [savedZonesKey, setSavedZonesKey] = useState(() => zonesKeyOf(editor.state.zones))
  const [savedLineKey, setSavedLineKey] = useState(() => lineKeyOf(editor.state.line))
  // Parte del nivel REAL de la cámara (también `shadow`): guardar otros campos no lo cambia.
  const [faceMode, setFaceMode] = useState<GuardianFaceMode>(() => parseGuardianFaceMode(camera.guardianFaceMode))
  const [savedFaceMode, setSavedFaceMode] = useState<GuardianFaceMode>(() => parseGuardianFaceMode(camera.guardianFaceMode))
  const [faceBlock, setFaceBlock] = useState<FaceBlock | null>(null)
  const [saving, setSaving] = useState(false)
  const [alert, setAlert] = useState<{ title: string; detail?: string; tone: 'danger' | 'warning' } | null>(null)
  const [loiterDraft, setLoiterDraft] = useState<{ zone: number; text: string } | null>(null)
  const [addingZone, setAddingZone] = useState(false)

  const zonesDirty = zonesKeyOf(state.zones) !== savedZonesKey
  const lineDirty = lineKeyOf(state.line) !== savedLineKey
  const canEditFace = faceModes.length > 0
  const faceDirty = faceMode !== savedFaceMode
  const pending = hasPendingDrawing(state)
  const draftInvalid = loiterDraft !== null
  const faceChanged = canEditFace && faceDirty
  const dirty = (canEdit && (zonesDirty || lineDirty || pending || draftInvalid)) || faceChanged

  const { setGuard } = exit
  useEffect(() => setGuard({ dirty, busy: saving }), [dirty, saving, setGuard])

  useEffect(() => {
    if (state.trace.length > 0) setAddingZone(false)
  }, [state.trace.length])

  const selected = state.selectedZone !== null ? (state.zones[state.selectedZone] ?? null) : null
  const selectedIndex = state.selectedZone
  const hasGateSafety = state.zones.some((zone) => zone.type === 'gate-safety')
  const guardianOff = !camera.enableGuardian

  // Un tiempo inválido a medio escribir solo vale mientras su zona siga elegida y sea de merodeo; si la zona
  // se borra, cambia la selección o deja de ser de merodeo, el borrador se descarta (si no, bloquearía guardar).
  useEffect(() => {
    if (loiterDraft === null) return
    if (selectedIndex !== loiterDraft.zone || selected?.type !== 'loitering') setLoiterDraft(null)
  }, [loiterDraft, selectedIndex, selected?.type])

  const startNewZone = () => {
    actions.setTool('zones')
    actions.selectZone(null)
    setAddingZone(true)
  }

  const changeType = (type: GuardianZoneType) => {
    if (selectedIndex === null) return
    setLoiterDraft(null)
    actions.updateZone(selectedIndex, { type })
  }

  const changeLoiter = (event: ChangeEvent<HTMLInputElement>) => {
    if (selectedIndex === null) return
    const text = event.target.value
    const seconds = /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN
    if (Number.isInteger(seconds) && seconds >= LOITER_SECONDS.min && seconds <= LOITER_SECONDS.max) {
      setLoiterDraft(null)
      actions.updateZone(selectedIndex, { loiterSeconds: seconds }, `loiter-${selectedIndex}`)
      return
    }
    setLoiterDraft({ zone: selectedIndex, text })
  }

  const loiterError = loiterDraft !== null && loiterDraft.zone === selectedIndex ? LOITER_RANGE_MESSAGE : undefined
  const loiterText = loiterDraft !== null && loiterDraft.zone === selectedIndex ? loiterDraft.text : String(selected?.loiterSeconds ?? LOITER_SECONDS.default)

  const handleSave = async () => {
    setAlert(null)
    if (pending) {
      setAlert({
        tone: 'warning',
        title: 'Tienes un dibujo sin terminar',
        detail:
          state.trace.length > 0
            ? 'Cierra la zona con "Cerrar zona" o bórrala antes de guardar.'
            : 'Marca el segundo punto de la línea o bórrala antes de guardar.',
      })
      return
    }
    if (draftInvalid) {
      setAlert({ tone: 'warning', title: 'Revisa el tiempo de merodeo', detail: LOITER_RANGE_MESSAGE })
      return
    }
    if (!zonesDirty && !lineDirty && !faceChanged) {
      toast.info('No hay cambios para guardar')
      onClose()
      return
    }
    if (state.line && directionLineLength(state.line) < DIRECTION_LINE_MIN_LENGTH) {
      setAlert({ tone: 'warning', title: 'La línea de paso es muy corta', detail: 'Alárgala o bórrala antes de guardar.' })
      return
    }

    setSaving(true)
    const zonesToSave = toGuardianZoneList(state.zones)
    const lineToSave = state.line
    const failures: { part: SavePart; message: string }[] = []
    const saved: string[] = []
    if (zonesDirty) {
      try {
        await updateCameraGuardianZones(camera.id, zonesToSave)
        setSavedZonesKey(zonesKeyOf(state.zones))
        saved.push('las zonas')
      } catch (error) {
        failures.push({ part: 'las zonas', message: getUserFacingErrorMessage(error, 'Error al guardar las zonas.') })
      }
    }
    if (lineDirty) {
      try {
        await updateCameraGuardianPassageLine(camera.id, lineToSave)
        setSavedLineKey(lineKeyOf(lineToSave))
        saved.push('la línea de paso')
      } catch (error) {
        failures.push({ part: 'la línea de paso', message: getUserFacingErrorMessage(error, 'Error al guardar la línea de paso.') })
      }
    }
    if (faceChanged) {
      try {
        await updateCameraGuardianFace(camera.id, faceMode)
        setSavedFaceMode(faceMode)
        setFaceBlock(null)
        saved.push('el rostro de quien cruza')
      } catch (error) {
        const block = faceBlockOf(error)
        setFaceBlock(block)
        const message =
          block === 'permission'
            ? FACE_NEEDS_PERMISSION
            : block === 'function-off'
              ? FACE_FUNCTION_OFF
              : getUserFacingErrorMessage(error, 'Error al guardar el rostro de quien cruza.')
        failures.push({ part: 'el rostro de quien cruza', message })
      }
    }
    setSaving(false)

    if (saved.length > 0) {
      void queryClient.invalidateQueries({ queryKey: ['cameras'] })
      onSaved?.()
    }
    if (failures.length === 0) {
      toast.success(SAVED_MESSAGE)
      onClose()
      return
    }

    const failedParts = failures.map((failure) => failure.part)
    const detail = failures.map((failure) => failure.message).join(' ')
    if (saved.length > 0) {
      const retry = failedParts.length === 1 ? RETRY_LABEL[failedParts[0]] : 'solo lo que falló'
      setAlert({
        tone: 'warning',
        title: `Se guardó ${saved.join(' y ')}, pero no ${failedParts[0]}`,
        detail: `${detail} Pulsa "Guardar" para reintentar ${retry}.`,
      })
      return
    }
    setAlert({
      tone: 'danger',
      title: failureTitle(failedParts),
      detail,
    })
  }

  const editorNode = (
    <ImageEditor
      editor={editor}
      cameraId={camera.mountPath ?? camera.id}
      cameraName={camera.name}
      active={camera.active !== false}
      readOnly={!canEdit || saving}
      zoneStyle="guardian"
      lineKind="passage"
      zonesTool={{ label: 'Zonas', shortLabel: 'Zonas' }}
      lineTool={{ label: 'Línea de paso', shortLabel: 'Línea' }}
      lineMeaning="exiting"
    />
  )

  const unavailableFaceModes: Partial<Record<GuardianFaceMode, string>> = {}
  if (canEditFace) {
    for (const mode of GUARDIAN_FACE_MODES) {
      const needsExtra = faceModeExtraPermission(mode) !== null
      if (needsExtra && (!faceModes.includes(mode) || faceBlock === 'permission')) unavailableFaceModes[mode] = FACE_NEEDS_PERMISSION
      else if (faceModeCompares(mode) && (faceFunctionEnabled === false || faceBlock === 'function-off')) unavailableFaceModes[mode] = FACE_FUNCTION_OFF
    }
  }
  const comparingIsNew = canEditFace && faceModeCompares(faceMode) && !faceModeCompares(savedFaceMode)

  const controls = (
    <div className="flex flex-col gap-5 pb-2">
      {!canEdit && !canEditFace ? (
        <ReadOnlyBanner>Solo lectura. No tienes permiso para cambiar las zonas, la línea de paso ni el rostro de quien cruza por esta cámara.</ReadOnlyBanner>
      ) : !canEdit ? (
        <ReadOnlyBanner>Solo lectura en las zonas y la línea de paso: no tienes permiso para cambiarlas. Sí puedes cambiar el rostro de quien cruza.</ReadOnlyBanner>
      ) : null}

      <section aria-labelledby={`${sectionId}-zones`} className="flex flex-col gap-2.5">
        <SectionHeading
          id={`${sectionId}-zones`}
          aside={
            canEdit ? (
              <button
                type="button"
                onClick={startNewZone}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-[13px] font-semibold text-accent transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
              >
                <PlusIcon aria-hidden="true" className="size-4" />
                Agregar zona
              </button>
            ) : null
          }
        >
          Zonas
        </SectionHeading>

        {addingZone && state.trace.length === 0 ? (
          <Notice tone="info" role="status">
            Toca la imagen para marcar los puntos de la zona nueva. Con 3 o más, pulsa "Cerrar zona".
          </Notice>
        ) : null}

        {state.zones.length === 0 ? (
          <p className="rounded-[14px] border border-dashed border-border px-3.5 py-4 text-[13px] text-fg-muted">
            Aún no hay zonas. Toca la imagen para marcar los puntos de la primera.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {state.zones.map((zone, index) => {
              const isSelected = state.selectedZone === index
              const typeLabel = ZONE_TYPE_LABELS[zone.type]
              return (
                <li key={`zone-row-${index}`} className="flex items-stretch gap-1.5">
                  <ToolCard
                    color={GUARDIAN_ZONE_COLOR[zone.type]}
                    title={`${index + 1}. ${typeLabel}`}
                    description={describeZoneType(zone)}
                    selected={isSelected}
                    interactive={canEdit}
                    actionLabel=""
                    actionName={`Elegir la zona ${index + 1}: ${typeLabel}`}
                    onSelect={() => {
                      actions.setTool('zones')
                      actions.selectZone(index)
                    }}
                  />
                  {canEdit ? (
                    <button
                      type="button"
                      aria-label={`Eliminar zona ${index + 1}`}
                      onClick={() => actions.deleteZone(index)}
                      className="flex min-h-11 w-11 shrink-0 items-center justify-center self-center rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-danger motion-reduce:transition-none motion-reduce:active:scale-100"
                    >
                      <TrashIcon aria-hidden="true" className="size-[18px]" />
                    </button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}

        {hasGateSafety && guardianOff ? (
          <Notice tone="warning">
            El Guardián está apagado en esta cámara: la zona que protege el portón no está actuando. Enciéndelo para que el portón espere a las personas.
          </Notice>
        ) : null}
      </section>

      {canEdit && selected && selectedIndex !== null ? (
        <section aria-labelledby={`${sectionId}-chosen`} className="flex flex-col gap-2.5 border-t border-hairline pt-5">
          <SectionHeading id={`${sectionId}-chosen`}>Zona elegida</SectionHeading>
          <SegmentedControl<GuardianZoneType>
            aria-label={`Tipo de la zona ${selectedIndex + 1}`}
            className={FULL_WIDTH_SEGMENTS}
            options={TYPE_OPTIONS}
            value={selected.type}
            onChange={changeType}
          />
          <p className="text-[13px] leading-snug text-fg-muted">{describeZoneType(selected)}</p>
          {selected.type === 'loitering' ? (
            <FormField
              id={`${sectionId}-loiter`}
              label="Segundos en la zona"
              error={loiterError}
              hint={`Entre ${LOITER_SECONDS.min} segundos y 10 minutos (${LOITER_SECONDS.max} segundos).`}
              className="max-w-[220px]"
            >
              <input
                id={`${sectionId}-loiter`}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={loiterText}
                onChange={changeLoiter}
                className={clsx(fieldClasses(Boolean(loiterError)))}
                {...fieldA11y(`${sectionId}-loiter`, loiterError)}
              />
            </FormField>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby={`${sectionId}-people`} className="flex flex-col gap-2.5 border-t border-hairline pt-5">
        <SectionHeading id={`${sectionId}-people`}>Conteo de personas</SectionHeading>
        <ToolCard
          color={LINE_COLOR.passage}
          title="Línea de paso"
          description={
            state.line
              ? 'Dibujada sobre la puerta. Cuenta quién entra y quién sale.'
              : describePassageLine(null)
          }
          selected={state.tool === 'line'}
          interactive={canEdit}
          actionLabel={state.line ? 'Editar' : 'Dibujar'}
          actionName={state.line ? 'Editar línea de paso' : 'Dibujar línea de paso'}
          onSelect={() => actions.setTool('line')}
        />
        {state.line || state.tool === 'line' ? (
          <ul className="flex flex-col gap-1.5 rounded-xl bg-surface-2 px-3.5 py-3 text-[13px] text-fg">
            <li className="flex items-baseline justify-between gap-3">
              <span>Cruza hacia la flecha (afuera)</span>
              <span className="shrink-0 font-semibold">Salió</span>
            </li>
            <li className="flex items-baseline justify-between gap-3">
              <span>Cruza en sentido contrario (hacia adentro)</span>
              <span className="shrink-0 font-semibold">Entró</span>
            </li>
          </ul>
        ) : null}
        {state.line && guardianOff ? (
          <Notice tone="warning">El Guardián está apagado en esta cámara. La línea se guarda, pero no contará personas hasta que lo enciendas.</Notice>
        ) : null}
      </section>

      <section aria-labelledby={`${sectionId}-face`} className="flex flex-col gap-2.5 border-t border-hairline pt-5">
        <SectionHeading id={`${sectionId}-face`}>Rostro de quien cruza</SectionHeading>
        <FaceModeChoice
          labelledBy={`${sectionId}-face`}
          options={FACE_MODE_OPTIONS}
          value={faceMode}
          onChange={setFaceMode}
          disabled={!canEditFace || guardianOff || saving}
          unavailable={unavailableFaceModes}
        />
        {guardianOff ? (
          <p className="px-0.5 text-[13px] leading-snug text-fg-muted">Enciende el Guardián en esta cámara para cambiar el rostro de quien cruza.</p>
        ) : !canEditFace ? (
          <p className="px-0.5 text-[13px] leading-snug text-fg-muted">Cambiar el rostro de quien cruza requiere el permiso para activar o desactivar la IA de una cámara.</p>
        ) : null}
        {comparingIsNew && !guardianOff ? (
          <Notice tone="warning" role="status">
            {FACE_COMPARE_NOTICE}
          </Notice>
        ) : null}
        {faceModeCapturesFace(faceMode) && !state.line && !guardianOff ? (
          <Notice tone="warning">
            {faceModeCompares(faceMode)
              ? 'Sin una línea de paso no se registran pasos, así que no habrá fotos del rostro ni comparación.'
              : 'Sin una línea de paso no se registran pasos, así que no habrá fotos del rostro.'}
          </Notice>
        ) : null}
      </section>
    </div>
  )

  return (
    <SheetLayout
      title="Guardián"
      description={describeCamera(camera)}
      editor={editorNode}
      controls={controls}
      footer={
        <SheetFooterBar
          canEdit={canEdit || canEditFace}
          dirty={dirty}
          saving={saving}
          busy={saving}
          note="Los cambios se aplican en hasta un minuto."
          alert={alert ? <FooterAlert title={alert.title} tone={alert.tone}>{alert.detail}</FooterAlert> : undefined}
          onSave={() => void handleSave()}
          onCancel={exit.attemptClose}
        />
      }
      overlay={
        exit.confirming ? (
          <ConfirmOverlay
            title="¿Salir sin guardar?"
            description="Hay cambios sin guardar en las zonas, la línea de paso o el rostro de quien cruza. Si sales, se pierden."
            confirmLabel="Salir sin guardar"
            cancelLabel="Seguir editando"
            onConfirm={exit.leave}
            onCancel={exit.keepEditing}
          />
        ) : undefined
      }
    />
  )
}
