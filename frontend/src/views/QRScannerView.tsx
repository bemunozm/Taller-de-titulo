import { ClockIcon, PencilSquareIcon, XMarkIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { ManualCodeEntry } from '@/components/scanner/ManualCodeEntry'
import { RecentChecks } from '@/components/scanner/RecentChecks'
import { ScanRegistered } from '@/components/scanner/ScanRegistered'
import { ScanResult } from '@/components/scanner/ScanResult'
import { ScannerStage } from '@/components/scanner/ScannerStage'
import { STAGE_ICON_BUTTON } from '@/components/scanner/scannerStyles'
import { PAGE_PADDING_Y_DESKTOP_PX } from '@/components/shell/PageContainer'
import { BottomSheet, BottomSheetBody, BottomSheetHeader, SheetHandle } from '@/components/ui/BottomSheet'
import { SHEET_MOBILE_SURFACE_CLASS } from '@/components/ui/sheetStyles'
import { reticleToneFor } from '@/hooks/qrScannerMachine'
import { useAvailableArea } from '@/hooks/useAvailableArea'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useQrScanner, type QrScanner } from '@/hooks/useQrScanner'
import { SHEET_BODY_ATTRIBUTE, useSheetDrag } from '@/hooks/useSheetDrag'

/** Alto de la barra inferior del shell en celular (px): el visor llega hasta ella. */
const MOBILE_TAB_BAR_PX = 76
/** Ancho del panel de la derecha en escritorio (px). */
const DESKTOP_PANEL_WIDTH_PX = 460
/** Mínimo para que el visor no quede aplastado en una ventana muy baja. */
const MIN_STAGE_HEIGHT_PX = 360
/** Cuántos registros caben en el panel de escritorio sin recortar la lista. */
const DESKTOP_RECENT_LIMIT = 8

const CLOSE_BUTTON_CLASS =
  'flex size-11 items-center justify-center rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none'

/**
 * Escáner de portería. La cámara parte sola y queda encendida; cada lectura
 * responde una pregunta, ¿puede entrar?, y registrar la entrada o salida es un
 * toque. PC: visor grande y un panel de 460px con el resultado y los últimos
 * registros. Celular: visor a pantalla completa y una hoja inferior.
 *
 * Todo el estado vive en `useQrScanner`; esta vista solo lo reparte.
 *
 * Celular, a sangre: el contenedor de página del shell (`PageContainer`) pone
 * `--layout-gutter` a los lados y `py-6`. El visor los cancela con márgenes
 * negativos propios (solo bajo `lg`), sin tocar el contenedor; su alto lo mide
 * `useAvailableArea` hasta la barra inferior, igual que el visor de Cámaras.
 */
export function QRScannerView() {
  const isDesktop = useIsDesktop()
  const areaRef = useRef<HTMLDivElement | null>(null)
  const safeAreaRef = useRef<HTMLDivElement | null>(null)
  const readerRef = useRef<HTMLDivElement | null>(null)
  const [recentOpen, setRecentOpen] = useState(false)
  const scanner = useQrScanner({ containerRef: readerRef })

  const area = useAvailableArea(areaRef, {
    enabled: true,
    bottomReserve: isDesktop ? PAGE_PADDING_Y_DESKTOP_PX : MOBILE_TAB_BAR_PX,
    reserveRef: safeAreaRef,
    remeasureKey: isDesktop,
  })
  const height = area.height > 0 ? Math.max(area.height, MIN_STAGE_HEIGHT_PX) : undefined

  const { stage, verdict } = scanner
  const reticleTone = reticleToneFor(stage, verdict?.tone ?? null)
  const hasResult = (stage === 'result' && scanner.outcome !== null && verdict !== null) || stage === 'registered'

  // Los últimos registros son para consultar entre lecturas: una lectura nueva cierra la hoja.
  const showRecent = recentOpen && stage === 'searching'
  useEffect(() => {
    if (stage !== 'searching') setRecentOpen(false)
  }, [stage])

  const openManual = () => {
    setRecentOpen(false)
    scanner.openManual()
  }

  return (
    <>
      {isDesktop ? (
        <header className="mb-5 flex items-baseline justify-between gap-4">
          <h1 className="text-[32px] leading-tight font-semibold tracking-tight text-fg">Escanear</h1>
          <p className="text-sm text-fg-muted">Apunta la cámara al código del pase</p>
        </header>
      ) : null}

      <div
        ref={areaRef}
        style={{
          height,
          ...(isDesktop ? { gridTemplateColumns: `minmax(0, 1fr) ${DESKTOP_PANEL_WIDTH_PX}px` } : undefined),
        }}
        className={clsx(
          'relative',
          // Celular: a sangre. Cancela el gutter lateral y el `py-6` del contenedor de página.
          'max-lg:-mx-(--layout-gutter) max-lg:-my-6',
          'lg:grid lg:gap-6',
          height === undefined && 'h-[70svh]',
        )}
      >
        <ScannerStage
          stage={stage}
          readerRef={readerRef}
          camera={scanner.camera}
          reticleTone={reticleTone}
          noticeVerdict={scanner.noticeVerdict}
          compact={!isDesktop}
          heading={!isDesktop ? <h1>Escanear</h1> : undefined}
          extraControl={
            !isDesktop ? (
              <button
                type="button"
                aria-label="Últimos registros"
                className={STAGE_ICON_BUTTON}
                onClick={() => setRecentOpen(true)}
              >
                <ClockIcon aria-hidden="true" className="size-5" />
              </button>
            ) : undefined
          }
          onActivateCamera={scanner.activateCamera}
          onManual={openManual}
          className="size-full"
        />

        {isDesktop ? (
          <aside
            aria-label="Resultado de la lectura"
            className="flex min-h-0 flex-col gap-4 overflow-y-auto rounded-[22px] border border-hairline bg-surface p-5 shadow-card"
          >
            <DesktopPanel scanner={scanner} hasResult={hasResult} onManual={openManual} />
          </aside>
        ) : (
          <MobileSheetHost
            scanner={scanner}
            hasResult={hasResult}
            recentOpen={showRecent}
            onCloseRecent={() => setRecentOpen(false)}
            onManual={openManual}
          />
        )}
      </div>

      {/* Mide la zona segura inferior (barra de inicio del iPhone) para descontarla del alto del visor. */}
      <div
        ref={safeAreaRef}
        aria-hidden="true"
        className="pointer-events-none invisible fixed top-0 left-0 h-[env(safe-area-inset-bottom)] w-0"
      />
    </>
  )
}

interface ResultContentProps {
  scanner: QrScanner
  notchColor?: string
  onManual: () => void
}

function ResultContent({ scanner, notchColor, onManual }: ResultContentProps) {
  const { stage, outcome, verdict, registered } = scanner

  if (stage === 'registered' && registered) {
    return <ScanRegistered registered={registered} onContinue={scanner.dismiss} />
  }
  if (stage === 'result' && outcome && verdict) {
    return (
      <ScanResult
        // Un resultado nuevo es un componente nuevo: el foco vuelve a su veredicto.
        key={outcome.readAt.getTime()}
        outcome={outcome}
        verdict={verdict}
        register={scanner.register}
        actionChanged={scanner.actionChanged}
        actionLocked={scanner.actionLocked}
        onRegister={(action) => void scanner.registerCheck(action)}
        onDismiss={scanner.dismiss}
        onRetry={scanner.retry}
        onManual={onManual}
        notchColor={notchColor}
      />
    )
  }
  return null
}

function ManualContent({ scanner }: { scanner: QrScanner }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-fg">Escribir el código</h2>
        <button type="button" aria-label="Cerrar" onClick={scanner.closeManual} className={CLOSE_BUTTON_CLASS}>
          <XMarkIcon aria-hidden="true" className="size-5" />
        </button>
      </div>
      <ManualCodeEntry
        onSubmit={scanner.submitManual}
        busy={scanner.isVerifying}
        error={scanner.manualError}
        onEdit={scanner.editManual}
      />
    </div>
  )
}

interface DesktopPanelProps {
  scanner: QrScanner
  hasResult: boolean
  onManual: () => void
}

function DesktopPanel({ scanner, hasResult, onManual }: DesktopPanelProps) {
  const isVerifying = scanner.stage === 'verifying'

  return (
    <>
      {hasResult ? (
        <ResultContent scanner={scanner} notchColor="var(--c-surface)" onManual={onManual} />
      ) : scanner.manualOpen ? (
        <ManualContent scanner={scanner} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <h2 className="text-xl font-semibold text-fg">{isVerifying ? 'Verificando el código…' : 'Listo para escanear'}</h2>
            <p role={isVerifying ? 'status' : undefined} className="text-sm/6 text-fg-muted">
              La cámara queda encendida entre una visita y otra. Al leer un código te decimos al tiro si la persona puede entrar.
            </p>
          </div>
          <button
            type="button"
            onClick={onManual}
            className="flex w-full items-start gap-3 rounded-[14px] bg-surface-2 p-3.5 text-left text-sm text-fg-muted transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-selected motion-reduce:transition-none"
          >
            <PencilSquareIcon aria-hidden="true" className="mt-0.5 size-[18px] shrink-0" />
            <span>¿El código no se lee? Pídele a la visita las letras que aparecen bajo el código y escríbelas.</span>
          </button>
        </div>
      )}
      <div className="flex-1" />
      <RecentChecks limit={DESKTOP_RECENT_LIMIT} />
    </>
  )
}

interface MobileSheetHostProps {
  scanner: QrScanner
  hasResult: boolean
  recentOpen: boolean
  onCloseRecent: () => void
  onManual: () => void
}

/**
 * Hojas de celular. El resultado y el registro van en línea sobre el visor: no son un diálogo
 * modal (la cámara sigue viva detrás y no debe atrapar el foco ni bloquear la página), pero
 * tienen el mismo aspecto y se descartan deslizando hacia abajo. "Escribir el código" y
 * "Lo último que registraste" son `BottomSheet`, igual que "Abrir acceso".
 */
function MobileSheetHost({ scanner, hasResult, recentOpen, onCloseRecent, onManual }: MobileSheetHostProps) {
  return (
    <>
      {hasResult ? <InlineResultSheet scanner={scanner} onManual={onManual} /> : null}

      <BottomSheet open={scanner.manualOpen && !hasResult} onClose={scanner.closeManual} initialFocus="first-control">
        <BottomSheetHeader title="Escribir el código" />
        <BottomSheetBody safeArea>
          <ManualCodeEntry
            onSubmit={scanner.submitManual}
            busy={scanner.isVerifying}
            error={scanner.manualError}
            onEdit={scanner.editManual}
          />
        </BottomSheetBody>
      </BottomSheet>

      <BottomSheet open={recentOpen} onClose={onCloseRecent}>
        <BottomSheetHeader title="Últimos registros" hideTitle />
        <BottomSheetBody safeArea>
          <RecentChecks />
        </BottomSheetBody>
      </BottomSheet>
    </>
  )
}

interface InlineResultSheetProps {
  scanner: QrScanner
  onManual: () => void
}

function InlineResultSheet({ scanner, onManual }: InlineResultSheetProps) {
  // Mientras se registra, "Escanear otro código" está deshabilitado: el gesto tampoco descarta.
  const saving = scanner.stage === 'result' && scanner.register.status === 'saving'
  const drag = useSheetDrag({ animateExit: true, dismissible: !saving, onDismiss: scanner.dismiss })

  return (
    <section
      ref={drag.bindSheet}
      {...drag.handlers}
      aria-label="Resultado de la lectura"
      className={clsx(
        'absolute inset-x-0 bottom-0 z-10 flex max-h-[88%] animate-sheet-in flex-col overflow-hidden motion-reduce:animate-none',
        SHEET_MOBILE_SURFACE_CLASS,
      )}
    >
      <SheetHandle />
      <div
        {...{ [SHEET_BODY_ATTRIBUTE]: '' }}
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pb-4"
      >
        <ResultContent scanner={scanner} onManual={onManual} />
      </div>
    </section>
  )
}
