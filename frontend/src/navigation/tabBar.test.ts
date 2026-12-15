import { describe, expect, it } from 'vitest'
import { accessUser, ADMIN_PERMISSIONS, CONCIERGE_PERMISSIONS } from '@/test/accessUsers'
import { selectTabBar } from './tabBar'

const labels = (items: ReadonlyArray<{ label: string } | null>) => items.map((item) => item?.label ?? null)

describe('selectTabBar', () => {
  it('administrador: Inicio, Cámaras, Abrir, Visitas; Escanear QR queda en Más', () => {
    const bar = selectTabBar(accessUser('Administrador', ADMIN_PERMISSIONS))

    expect(bar.home).toMatchObject({ label: 'Inicio', to: '/dashboard' })
    expect(labels(bar.sides)).toEqual(['Cámaras', 'Visitas'])
    expect(bar.center).toEqual({ kind: 'open' })
    expect(labels(bar.more)).toEqual(['Vehículos', 'Escanear QR', 'Trazabilidad', 'Familias', 'Métricas', 'Configuración'])
  })

  it('conserje: el inicio se muestra como Cámaras y no se repite en los lados', () => {
    const bar = selectTabBar(accessUser('Conserje', CONCIERGE_PERMISSIONS))

    expect(bar.home).toMatchObject({ label: 'Cámaras', to: '/cameras' })
    expect(labels(bar.sides)).toEqual(['Visitas', 'Escanear QR'])
    expect(bar.center).toEqual({ kind: 'open' })
    expect(labels(bar.more)).toEqual(['Trazabilidad', 'Familias'])
  })

  it('personal con cámaras, vista de todo y apertura: el inicio es Cámaras y el centro es Abrir', () => {
    const bar = selectTabBar(
      accessUser('Seguridad', ['condominium.view-all', 'visits.read', 'vehicles.read', 'cameras.read', 'access.manual-open']),
    )

    expect(bar.home).toMatchObject({ label: 'Cámaras', to: '/cameras' })
    expect(labels(bar.sides)).toEqual(['Visitas', 'Vehículos'])
    expect(bar.center).toEqual({ kind: 'open' })
    expect(bar.more).toEqual([])
  })

  it('residente del seed con familia: Inicio en la barra (no Cámaras), con Cámaras y Visitas a los lados', () => {
    const resident = {
      ...accessUser('Residente', [
        'visits.read',
        'vehicles.read',
        'cameras.read',
        'cameras.view-stream',
        'streams.read',
        'access.manual-open',
      ]),
    }
    const bar = selectTabBar(resident)

    expect(bar.home).toMatchObject({ label: 'Inicio', to: '/resident' })
    expect(labels(bar.sides)).toEqual(['Cámaras', 'Visitas'])
    expect(bar.center).toEqual({ kind: 'open' })
    expect(labels(bar.more)).toEqual(['Vehículos'])
  })

  it('usuario sin apertura: el centro es Nueva visita hacia el flujo de visitas', () => {
    const bar = selectTabBar(accessUser('Residente', ['visits.read', 'vehicles.read']))

    expect(bar.home).toMatchObject({ label: 'Inicio', to: '/resident' })
    expect(labels(bar.sides)).toEqual(['Visitas', 'Vehículos'])
    expect(bar.center).toEqual({ kind: 'new-visit', to: '/visits?new=1' })
    expect(bar.more).toEqual([])
  })

  it('con pocas secciones deja las posiciones libres en null', () => {
    const bar = selectTabBar(accessUser('Residente', ['visits.read']))

    expect(labels(bar.sides)).toEqual(['Visitas', null])
  })

  it('sin sesión no hay inicio ni secciones', () => {
    const bar = selectTabBar(null)

    expect(bar.home).toBeNull()
    expect(bar.sides).toEqual([null, null])
    expect(bar.more).toEqual([])
    expect(bar.center).toEqual({ kind: 'new-visit', to: '/visits?new=1' })
  })

  it('ninguna entrada visible se pierde: o está en la barra o en Más', () => {
    const bar = selectTabBar(accessUser('Administrador', ADMIN_PERMISSIONS))
    const shown = [bar.home, ...bar.sides, ...bar.more].filter((item) => item !== null)

    expect(shown).toHaveLength(9)
    expect(new Set(shown.map((item) => item.to)).size).toBe(9)
  })
})
