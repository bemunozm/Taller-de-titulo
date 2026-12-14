import { createContext, useContext } from 'react'
import type { LegalParties } from '../legalConfig'

export interface LegalDocumentRef {
  route: string
  title: string
}

export interface LegalRenderContextValue {
  /** Datos que completan los marcadores `[[CLAVE]]`. */
  parties: LegalParties
  /**
   * Dentro del kiosko: encabezados un nivel más abajo (el título del diálogo ya es el h2) y ningún enlace que saque
   * al visitante de la pantalla (correo, otras rutas de la aplicación, sitios externos): se pintan como texto.
   */
  embedded: boolean
  /** Documento legal por nombre de archivo (`04-contrato-….md`), o `undefined` si no se publica. */
  resolveDocument: (fileName: string) => LegalDocumentRef | undefined
}

export const LegalRenderContext = createContext<LegalRenderContextValue>({
  parties: {},
  embedded: false,
  resolveDocument: () => undefined,
})

export function useLegalRender(): LegalRenderContextValue {
  return useContext(LegalRenderContext)
}
