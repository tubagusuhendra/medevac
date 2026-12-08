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

  it('a right-hand panel grows when its handle is dragged to the left, with its own limits', () => {
    render(
      <ResizableAside id="r" label="Form uji" defaultWidth={440} min={320} max={720} side="right" breakpoint="1360" as="div">
        isi
      </ResizableAside>,
    )
    const h = screen.getByRole('separator', { name: 'Ubah lebar Form uji' })
    const w = () => Number(h.getAttribute('aria-valuenow'))
    h.setPointerCapture = () => undefined
    expect(h).toHaveAttribute('aria-valuemin', '320')
    fireEvent.pointerDown(h, { clientX: 900, pointerId: 1 })
    fireEvent.pointerMove(h, { clientX: 800, pointerId: 1 }) // 100 px to the left -> 100 px wider
    expect(w()).toBe(540)
    fireEvent.pointerMove(h, { clientX: -9000, pointerId: 1 })
    expect(w()).toBe(720)
    fireEvent.pointerMove(h, { clientX: 9000, pointerId: 1 })
    expect(w()).toBe(320)
    fireEvent.pointerUp(h, { pointerId: 1 })
    h.focus()
    fireEvent.keyDown(h, { key: 'ArrowLeft' }) // towards the list = wider
    expect(w()).toBe(336)
    fireEvent.keyDown(h, { key: 'ArrowRight' })
    expect(w()).toBe(320)
  })

  it('on a small window the width is capped so the page next to the panel keeps its space', () => {
    const old = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 1100, configurable: true })
    localStorage.setItem('panel-width:c', '700') // saved on a big screen
    render(
      <ResizableAside id="c" label="Form kecil" defaultWidth={440} min={320} max={720} side="right" breakpoint="1360" reserve={800} as="div">
        isi
      </ResizableAside>,
    )
    const h = screen.getByRole('separator', { name: 'Ubah lebar Form kecil' })
    expect(h).toHaveAttribute('aria-valuenow', '320') // 1100 - 800 = 300, never below min
    Object.defineProperty(window, 'innerWidth', { value: 1500, configurable: true })
    fireEvent(window, new Event('resize'))
    expect(h).toHaveAttribute('aria-valuemax', '700')
    expect(h).toHaveAttribute('aria-valuenow', '700') // the saved width comes back when there is room
    Object.defineProperty(window, 'innerWidth', { value: old, configurable: true })
  })
})
