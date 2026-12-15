import { HomeIcon } from '@heroicons/react/24/outline'
import { HomeCard } from './HomeCard'
import { HomeEmpty } from './HomeEmpty'

/** Quien todavía no tiene familia: se le dice por qué no ve visitas ni vehículos y qué hacer. */
export function NoHouseholdCard() {
  return (
    <HomeCard id="household" title="Tu casa">
      <HomeEmpty
        icon={HomeIcon}
        title="Aún no tienes una casa asignada"
        description="Pide a la administración que te agregue a tu familia. Hasta entonces no puedes invitar visitas ni registrar vehículos."
      />
    </HomeCard>
  )
}
