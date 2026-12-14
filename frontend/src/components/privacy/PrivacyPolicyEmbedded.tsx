import { LegalSectionView } from '@/components/legal/LegalSectionView'
import { useLegalRenderValue } from '@/components/legal/useLegalRenderValue'
import { getLegalDocument, getParsedLegalDocument } from '@/legal/legalDocuments'
import { LegalBlocks } from '@/legal/markdown/LegalBlocks'
import { LegalRenderContext } from '@/legal/markdown/renderContext'

/**
 * La política de privacidad completa (`01-politica-de-privacidad.md`) para el kiosko: el mismo texto y el mismo
 * pintado que la página pública, en modo `embedded` (un nivel más abajo en los encabezados, y sin enlaces que
 * saquen al visitante de la pantalla: correo, "Mi perfil" u otras rutas se muestran como texto).
 */
export function PrivacyPolicyEmbedded() {
  const definition = getLegalDocument('privacidad')
  const parsed = getParsedLegalDocument('privacidad')
  const renderValue = useLegalRenderValue(definition, true)

  return (
    <LegalRenderContext.Provider value={renderValue}>
      <div className="space-y-10">
        {parsed.preface.length > 0 && (
          <div className="space-y-4 text-base/7 text-fg">
            <LegalBlocks blocks={parsed.preface} />
          </div>
        )}
        {parsed.sections.map((section) => (
          <LegalSectionView key={section.heading.id} section={section} />
        ))}
      </div>
    </LegalRenderContext.Provider>
  )
}
