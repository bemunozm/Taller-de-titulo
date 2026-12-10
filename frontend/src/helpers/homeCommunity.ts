import type { AccessRequirement } from '@/helpers/accessRequirement'
import { HOME_ACCESS } from '@/helpers/homeAccess'
import { formatCount } from '@/helpers/metricsFormat'
import type { Community } from '@/types/home'

export interface CommunityRow {
  key: string
  label: string
  total: number
  detail: string
  to: string
  requires: AccessRequirement
}

/** Los textos de cada fila: dice lo que falta por completar, o que no falta nada. */
export function buildCommunityRows(community: Community): CommunityRow[] {
  const { units, families, accounts, vehicles } = community
  return [
    {
      key: 'units',
      label: 'Casas',
      // El servidor garantiza total = con familia + sin familia.
      total: units.total,
      detail:
        units.total === 0
          ? 'Todavía no hay casas registradas'
          : units.withoutFamily === 0
          ? 'Todas con familia'
          : `${formatCount(units.withFamily)} con familia · ${formatCount(units.withoutFamily)} sin familia`,
      to: '/settings/units',
      requires: HOME_ACCESS.units,
    },
    {
      key: 'families',
      label: 'Familias',
      total: families.total,
      detail:
        families.withoutUnit === 0
          ? 'Todas con casa asignada'
          : `${formatCount(families.withoutUnit)} todavía sin casa asignada`,
      to: '/settings/families',
      requires: HOME_ACCESS.families,
    },
    {
      key: 'accounts',
      label: 'Personas con cuenta',
      total: accounts.total,
      detail:
        accounts.notActivated === 0
          ? 'Todas activaron su cuenta'
          : `${formatCount(accounts.notActivated)} no ${accounts.notActivated === 1 ? 'ha activado su cuenta' : 'han activado su cuenta'}`,
      to: '/settings/users',
      requires: HOME_ACCESS.users,
    },
    {
      key: 'vehicles',
      label: 'Vehículos registrados',
      total: vehicles.total,
      detail:
        vehicles.addedThisWeek === 0
          ? 'Ninguno nuevo esta semana'
          : `${formatCount(vehicles.addedThisWeek)} ${vehicles.addedThisWeek === 1 ? 'agregado' : 'agregados'} esta semana`,
      to: '/vehicles',
      requires: HOME_ACCESS.vehicles,
    },
  ]
}
