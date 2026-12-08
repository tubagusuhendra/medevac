import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { ResizableAside } from './ResizableAside'

const setup = () => render(<ResizableAside id="t" label="Daftar uji" defaultWidth={300}>isi</ResizableAside>)
const handle = () => screen.getByRole('separator', { name: 'Ubah lebar Daftar uji' })
const width = () => Number(handle().getAttribute('aria-valuenow'))

describe('ResizableAside', () => {
  beforeEach(() => localStorage.clear())

  it('starts at the default width and exposes it as a window splitter', () => {
    setup()
    expect(width()).toBe(300)
    expect(handle()).toHaveAttribute('aria-valuemin', '240')
    expect(handle()).toHaveAttribute('aria-valuemax', '560')
    expect(screen.getByRole('complementary', { name: 'Daftar uji' })).toHaveStyle({ '--panel-w': '300px' })
  })

  it('arrow keys resize by 16px, Home/End jump to the limits, double click resets', async () => {
    setup()
    handle().focus()
    await userEvent.keyboard('{ArrowRight}{ArrowRight}')
    expect(width()).toBe(332)
    await userEvent.keyboard('{ArrowLeft}')
    expect(width()).toBe(316)
    await userEvent.keyboard('{End}')
    expect(width()).toBe(560)
    await userEvent.keyboard('{ArrowRight}') // never beyond the max
    expect(width()).toBe(560)
    await userEvent.keyboard('{Home}')
    expect(width()).toBe(240)
    fireEvent.doubleClick(handle())
    expect(width()).toBe(300)
  })

  it('dragging follows the pointer and stays inside the limits', () => {
    setup()
    const h = handle()
    h.setPointerCapture = () => undefined
    fireEvent.pointerDown(h, { clientX: 500, pointerId: 1 })
    fireEvent.pointerMove(h, { clientX: 560, pointerId: 1 })
    expect(width()).toBe(360)
    fireEvent.pointerMove(h, { clientX: 5000, pointerId: 1 })
    expect(width()).toBe(560)
    fireEvent.pointerMove(h, { clientX: -5000, pointerId: 1 })
    expect(width()).toBe(240)
    fireEvent.pointerUp(h, { pointerId: 1 })
    fireEvent.pointerMove(h, { clientX: 900, pointerId: 1 }) // released: no more resizing
    expect(width()).toBe(240)
  })

  it('remembers the width per panel and ignores a corrupt stored value', () => {
    const { unmount } = setup()
    handle().focus()
    fireEvent.keyDown(handle(), { key: 'ArrowRight' })
    expect(localStorage.getItem('panel-width:t')).toBe('316')
    unmount()
    setup()
    expect(width()).toBe(316)
    localStorage.setItem('panel-width:t', '99999')
    document.body.innerHTML = ''
    setup()
    expect(width()).toBe(300)
  })
})
