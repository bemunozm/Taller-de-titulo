import { useMemo } from 'react'
import { getLegalParties } from '@/legal/legalConfig'
import { findLegalDocumentByFileName, type LegalDocumentDefinition } from '@/legal/legalDocuments'
import type { LegalRenderContextValue } from '@/legal/markdown/renderContext'

/**
 * Contexto de pintado de un documento: los datos de las partes (config + respaldos + fecha de vigencia del
 * documento) y el mapa de enlaces entre documentos. Se calcula una vez por montaje: el env no cambia en ejecución.
 */
export function useLegalRenderValue(document: LegalDocumentDefinition, embedded: boolean): LegalRenderContextValue {
  const effectiveLabel = document.effectiveFrom?.label
  return useMemo(
    () => ({
      parties: getLegalParties(import.meta.env, effectiveLabel ? { FECHA_VIGENCIA: effectiveLabel } : {}),
      embedded,
      resolveDocument: (fileName) => {
        const found = findLegalDocumentByFileName(fileName)
        return found ? { route: found.route, title: found.title } : undefined
      },
    }),
    [effectiveLabel, embedded],
  )
}
