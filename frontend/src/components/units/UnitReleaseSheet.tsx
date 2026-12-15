import clsx from 'clsx'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { BRAND_LINK_BUTTON } from '@/components/household/panelParts'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { unitTitle } from '@/helpers/unitDisplay'
import type { UnitListItem } from '@/types/index'

interface UnitReleaseSheetProps {
  /** Unidad que no se pudo desactivar ni eliminar; `null` cierra. */
  unit: UnitListItem | null
  /** Lo que respondió el servidor, si el aviso viene de un 409 y no se conocía a la familia. */
  serverMessage: string | null
  /** Hay permiso para abrir la familia (`families.read`). */
  canOpenFamily: boolean
  onClose: () => void
}

/**
 * "Primero libera la unidad": una unidad con familia no se desactiva ni se elimina. Dice quién vive y
 * lleva a la familia, donde se le quita la unidad. Es una hoja (no un diálogo) como el resto del rediseño.
 */
export function UnitReleaseSheet({ unit, serverMessage, canOpenFamily, onClose }: UnitReleaseSheetProps) {
  // La última unidad se conserva mientras la hoja se cierra, para que el texto no desaparezca antes.
  const [shown, setShown] = useState(unit)
  if (unit && unit !== shown) setShown(unit)

  const family = shown?.currentFamily ?? null
  const text = family
    ? `En ${shown ? unitTitle(shown) : 'la unidad'} vive la familia ${family.name}. Quítale la unidad a la familia y después podrás desactivarla o eliminarla.`
    : (serverMessage ?? 'Quítale la unidad a la familia que vive aquí y después podrás desactivarla o eliminarla.')

  return (
    <BottomSheet open={unit !== null} onClose={onClose} size="sm" desktopSurface="surface" spacious>
      <BottomSheetHeader title="Primero libera la unidad" showClose={false} />
      <BottomSheetBody>
        <p className="text-sm leading-relaxed text-fg-muted">{text}</p>
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={onClose}>
            Cancelar
          </button>
          {family && canOpenFamily ? (
            <Link
              to={`/settings/families?family=${encodeURIComponent(family.id)}`}
              className={clsx(BRAND_LINK_BUTTON, 'flex-1 lg:flex-none')}
            >
              Ver la familia
            </Link>
          ) : null}
        </div>
      </BottomSheetFooter>
    </BottomSheet>
  )
}
