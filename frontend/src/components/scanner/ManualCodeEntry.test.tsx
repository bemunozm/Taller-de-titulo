import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ManualCodeEntry } from './ManualCodeEntry'

function setup(props: Partial<React.ComponentProps<typeof ManualCodeEntry>> = {}) {
  const onSubmit = vi.fn()
  const onEdit = vi.fn()
  const user = userEvent.setup()
  const view = render(<ManualCodeEntry onSubmit={onSubmit} onEdit={onEdit} busy={false} error={null} {...props} />)
  const input = screen.getByRole('textbox', { name: 'Código del pase' })
  return { ...view, user, input, onSubmit, onEdit }
}

describe('ManualCodeEntry', () => {
  it('pide las 8 letras y números que están bajo el código del pase, con foco en el campo', () => {
    const { input } = setup()

    expect(screen.getByText('Son las 8 letras y números que aparecen bajo el código del pase.')).toBeInTheDocument()
    expect(input).toHaveFocus()
    expect(screen.getByText('Faltan 8 caracteres')).toBeInTheDocument()
  })

  it('dibuja lo escrito en las casillas, en mayúsculas, y dice cuánto falta', async () => {
    const { user, input, container } = setup()

    await user.type(input, 'k7mq')

    expect(container.textContent).toContain('K7MQ')
    expect(input).toHaveValue('K7MQ')
    expect(screen.getByText('Faltan 4 caracteres')).toBeInTheDocument()
  })

  it('dice "Falta 1 carácter" en singular', async () => {
    const { user, input } = setup()

    await user.type(input, 'K7MQ2RX')

    expect(screen.getByText('Falta 1 carácter')).toBeInTheDocument()
  })

  it('descarta lo que no puede ser parte de un código (0, 1, O, I, L y símbolos)', async () => {
    const { user, input } = setup()

    await user.type(input, 'K0O1IL7-!')

    expect(input).toHaveValue('K7')
  })

  it('al completar los 8 se verifica solo, con el código normalizado', async () => {
    const { user, input, onSubmit } = setup()

    await user.type(input, 'K7MQ2RX')
    expect(onSubmit).not.toHaveBeenCalled()
    await user.type(input, '9')

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith('K7MQ2RX9')
  })

  it('acepta pegar con guion y en minúsculas', async () => {
    const { user, input, onSubmit } = setup()

    await user.click(input)
    await user.paste('k7mq-2rx9')

    expect(input).toHaveValue('K7MQ2RX9')
    expect(onSubmit).toHaveBeenCalledWith('K7MQ2RX9')
  })

  it('acepta pegar con espacios y descarta lo que sobra del código', async () => {
    const { user, input, onSubmit } = setup()

    await user.click(input)
    await user.paste(' K7MQ 2RX9 ZZZ ')

    expect(onSubmit).toHaveBeenCalledWith('K7MQ2RX9')
    expect(input).toHaveValue('K7MQ2RX9')
  })

  it('con los 8 ya escritos, otra tecla no vuelve a enviar el mismo código ni borra el error', async () => {
    const { user, input, onSubmit, onEdit } = setup({ error: 'No hay ningún pase con este código.' })

    await user.type(input, 'K7MQ2RX9')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const edits = onEdit.mock.calls.length

    await user.type(input, 'ABCD')

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onEdit).toHaveBeenCalledTimes(edits)
    expect(input).toHaveValue('K7MQ2RX9')
  })

  it('el campo admite pegar con guion o espacios, pero no un texto larguísimo', () => {
    const { input } = setup()

    expect(Number(input.getAttribute('maxlength'))).toBeGreaterThanOrEqual(10)
    expect(Number(input.getAttribute('maxlength'))).toBeLessThanOrEqual(20)
  })

  it('"Verificar" está deshabilitado hasta completar y envía el código completo', async () => {
    const { user, input, onSubmit } = setup({ error: 'No hay ningún pase con este código. Revisa las letras.' })
    const verify = screen.getByRole('button', { name: 'Verificar' })
    expect(verify).toBeDisabled()

    await user.type(input, 'K7MQ2RX9')
    onSubmit.mockClear()
    expect(verify).toBeEnabled()
    await user.click(verify)

    expect(onSubmit).toHaveBeenCalledWith('K7MQ2RX9')
  })

  it('muestra el error bajo el campo, como alerta, y marca el campo como inválido', () => {
    const { input } = setup({ error: 'No hay ningún pase con este código. Revisa las letras.' })

    expect(screen.getByRole('alert')).toHaveTextContent('No hay ningún pase con este código. Revisa las letras.')
    expect(input).toHaveAttribute('aria-invalid', 'true')
  })

  it('al editar avisa para que el error se quite', async () => {
    const { user, input, onEdit } = setup({ error: 'No hay ningún pase con este código. Revisa las letras.' })

    await user.type(input, 'K')

    expect(onEdit).toHaveBeenCalled()
  })

  it('mientras verifica no se puede editar ni enviar de nuevo', () => {
    const { input, onSubmit } = setup({ busy: true })

    expect(input).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Verificando…' })).toBeDisabled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('el campo es uno solo de texto: el teclado del teléfono lo trata como mayúsculas sin autocorrección', () => {
    const { input } = setup()

    expect(input).toHaveAttribute('autocapitalize', 'characters')
    expect(input).toHaveAttribute('autocomplete', 'off')
    expect(input).toHaveAttribute('spellcheck', 'false')
  })
})
