import * as Headless from '@headlessui/react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { SHEET_CLOSE_BUTTON_CLASS } from '@/components/ui/sheetStyles'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { buildFeedbackContext, describeFeedbackError } from '@/helpers/feedback'
import { useSendFeedback } from '@/hooks/useFeedback'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import type { FeedbackCategory } from '@/types/feedback'
import { FeedbackFields, FeedbackSent } from './FeedbackFields'

const TITLE = 'Envíanos un comentario'
const LEAD = 'Cuéntanos qué funciona mal o qué mejorarías. Lo lee el equipo de Vigilia.'
const EMPTY_MESSAGE_ERROR = 'Escribe tu comentario antes de enviar.'

interface FeedbackPanelProps {
  open: boolean
  onClose: () => void
}

/**
 * Comentarios al equipo de Vigilia. En escritorio es un panel lateral sobre la app atenuada; en celular, una hoja
 * inferior alta. El borrador se conserva si se cierra sin enviar y se limpia al enviarlo.
 */
export function FeedbackPanel({ open, onClose }: FeedbackPanelProps) {
  const isDesktop = useIsDesktop()
  const { pathname } = useLocation()
  const idPrefix = useId()
  const send = useSendFeedback()
  const { reset: resetSend } = send

  const [category, setCategory] = useState<FeedbackCategory>('problem')
  const [message, setMessage] = useState('')
  const [includeTechnical, setIncludeTechnical] = useState(true)
  const [messageError, setMessageError] = useState<string | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const thanksRef = useRef<HTMLParagraphElement | null>(null)
  const wasOpen = useRef(open)

  // Tras enviar, el siguiente comentario parte en limpio: se prepara cuando el panel vuelve a abrirse.
  useEffect(() => {
    if (open && !wasOpen.current) {
      setSent(false)
      setSendError(null)
      setMessageError(null)
      resetSend()
    }
    wasOpen.current = open
  }, [open, resetSend])

  useEffect(() => {
    if (sent) thanksRef.current?.focus()
  }, [sent])

  const pending = send.isPending

  const submit = () => {
    if (pending) return
    const text = message.trim()
    if (text === '') {
      setMessageError(EMPTY_MESSAGE_ERROR)
      textareaRef.current?.focus()
      return
    }
    setMessageError(null)
    setSendError(null)
    const context = includeTechnical
      ? buildFeedbackContext({
          pathname,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          userAgent: navigator.userAgent,
        })
      : undefined
    send.mutate(
      { category, message: text, ...(context && Object.keys(context).length > 0 ? { context } : {}) },
      {
        onSuccess: () => {
          setMessage('')
          setSent(true)
        },
        onError: (error) => setSendError(describeFeedbackError(error)),
      },
    )
  }

  const close = () => {
    if (!pending) onClose()
  }

  const formId = `${idPrefix}-form`

  const form = sent ? (
    <FeedbackSent headingRef={thanksRef} />
  ) : (
    <form
      id={formId}
      noValidate
      aria-label={TITLE}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <FeedbackFields
        idPrefix={idPrefix}
        category={category}
        onCategoryChange={setCategory}
        message={message}
        onMessageChange={(next) => {
          setMessage(next)
          if (messageError) setMessageError(null)
        }}
        includeTechnical={includeTechnical}
        onIncludeTechnicalChange={setIncludeTechnical}
        messageError={messageError}
        sendError={sendError}
        disabled={pending}
        textareaRef={textareaRef}
        className="flex-1"
      />
    </form>
  )

  const action = sent ? (
    <Button type="button" color="brand" onClick={onClose} className={clsx(BRAND_BUTTON_FIT, 'w-full')}>
      Cerrar
    </Button>
  ) : (
    <Button type="submit" form={formId} color="brand" disabled={pending} className={clsx(BRAND_BUTTON_FIT, 'w-full')}>
      {pending ? 'Enviando…' : 'Enviar'}
    </Button>
  )

  if (!isDesktop) {
    return (
      <BottomSheet open={open} onClose={close} dismissible={!pending} size="lg" className="h-[min(92dvh,100%)]">
        <BottomSheetHeader title={TITLE} description={sent ? undefined : LEAD} />
        <BottomSheetBody className="flex flex-col">{form}</BottomSheetBody>
        <BottomSheetFooter>{action}</BottomSheetFooter>
      </BottomSheet>
    )
  }

  return (
    <Headless.Dialog open={open} onClose={close} initialFocus={textareaRef} className="relative z-50">
      <Headless.DialogBackdrop
        transition
        className="fixed inset-0 bg-black/55 transition-opacity duration-300 ease-(--ease-sheet) data-closed:opacity-0 data-leave:duration-220"
      />
      <div className="fixed inset-y-3 right-3 flex w-[min(420px,calc(100vw-24px))]">
        <Headless.DialogPanel
          transition
          className={clsx(
            'flex min-w-0 flex-1 flex-col overflow-hidden rounded-[22px] border border-border bg-surface shadow-2xl outline-none',
            'transition-[translate,opacity] duration-250 ease-(--ease-sheet) data-closed:translate-x-6 data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-opacity motion-reduce:data-closed:translate-x-0',
          )}
        >
          <header className="flex shrink-0 items-start justify-between gap-3 px-6 pt-5 pb-3">
            <div className="flex min-w-0 flex-col gap-1">
              <Headless.DialogTitle className="text-xl font-semibold text-fg">{TITLE}</Headless.DialogTitle>
              {sent ? null : <Headless.Description className="text-sm text-fg-muted">{LEAD}</Headless.Description>}
            </div>
            <button type="button" onClick={close} aria-label="Cerrar" className={clsx(SHEET_CLOSE_BUTTON_CLASS, '-mt-1 -mr-2 shrink-0')}>
              <XMarkIcon aria-hidden="true" className="size-[22px]" />
            </button>
          </header>
          <PanelBody>{form}</PanelBody>
          <footer className="shrink-0 border-t border-hairline px-6 pt-4 pb-5">{action}</footer>
        </Headless.DialogPanel>
      </div>
    </Headless.Dialog>
  )
}

function PanelBody({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-6 pb-5">{children}</div>
}
