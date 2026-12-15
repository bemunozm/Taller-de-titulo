import { act, render, screen } from '@testing-library/react'
import { toast } from 'react-toastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { notificationPanel } from '@/components/notifications/responseDialogStore'
import { NOTIFICATION_PANEL_CLEARANCE } from '@/helpers/notifications'
import { ThemedToastContainer } from './ThemedToastContainer'

vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

afterEach(() => notificationPanel.setOpen(false))

describe('ThemedToastContainer', () => {
  it('va bajo la cabecera y, con el panel de avisos abierto, se corre a su izquierda para no taparlo', () => {
    render(<ThemedToastContainer />)
    act(() => {
      toast('Hola')
    })
    const toasts = () => screen.getByText('Hola').closest<HTMLElement>('.Toastify__toast-container')
    expect(toasts()?.style.top).toContain('4.25rem')
    expect(toasts()?.style.right).toBe('')
    act(() => notificationPanel.setOpen(true))
    expect(toasts()?.style.right).toBe(NOTIFICATION_PANEL_CLEARANCE)
    act(() => notificationPanel.setOpen(false))
    expect(toasts()?.style.right).toBe('')
  })
})
