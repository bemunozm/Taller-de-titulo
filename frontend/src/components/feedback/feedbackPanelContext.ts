import { createContext, useContext } from 'react'

export interface FeedbackPanelContextValue {
  /** El servidor recibe comentarios: solo entonces se ofrece "Enviar comentarios". */
  available: boolean
  /**
   * Abre el panel. `returnFocusTo` es el elemento estable al que vuelve el foco al cerrarlo (el disparador que sigue
   * en pantalla); sin él se usa el elemento enfocado al abrir. Solo recibe el foco si sigue en el documento.
   */
  open: (returnFocusTo?: HTMLElement | null) => void
}

export const FeedbackPanelContext = createContext<FeedbackPanelContextValue>({ available: false, open: () => undefined })

/** Lee si "Enviar comentarios" se ofrece y cómo abrir el panel. Fuera del proveedor nunca se ofrece. */
export function useFeedbackPanel(): FeedbackPanelContextValue {
  return useContext(FeedbackPanelContext)
}
