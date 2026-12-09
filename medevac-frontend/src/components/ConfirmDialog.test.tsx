import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { confirm } from '../lib/confirm'
import { ConfirmDialog } from './ConfirmDialog'

const ask = (title = 'Hapus?') => {
  let p!: Promise<boolean>
  act(() => {
    p = confirm({ title, message: 'Tidak bisa dibatalkan.', confirmLabel: 'Hapus', danger: true })
  })
  return p
}

describe('ConfirmDialog', () => {
  it('resolves true on the confirm button and closes', async () => {
    render(<ConfirmDialog />)
    const p = ask()
    const d = screen.getByRole('alertdialog', { name: 'Hapus?' })
    expect(d).toHaveAccessibleDescription('Tidak bisa dibatalkan.')
    expect(within(d).getByRole('button', { name: 'Batal' })).toHaveFocus()
    await userEvent.click(within(d).getByRole('button', { name: 'Hapus' }))
    await expect(p).resolves.toBe(true)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('Esc and a backdrop click both answer false', async () => {
    render(<ConfirmDialog />)
    const esc = ask()
    fireEvent(screen.getByRole('alertdialog'), new Event('cancel', { cancelable: true }))
    await expect(esc).resolves.toBe(false)

    const backdrop = ask()
    fireEvent.click(screen.getByRole('alertdialog')) // target = the <dialog> itself, i.e. outside the panel
    await expect(backdrop).resolves.toBe(false)
  })

  it('a new request cancels the pending one, so no promise hangs', async () => {
    render(<ConfirmDialog />)
    const first = ask('Pertama?')
    const second = ask('Kedua?')
    await expect(first).resolves.toBe(false)
    expect(screen.getByRole('alertdialog', { name: 'Kedua?' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Batal' }))
    await expect(second).resolves.toBe(false)
  })
})
