import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Navigate, NavLink, useParams, useSearchParams } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { RowMenu } from '../../components/RowMenu'
import { ResizableAside } from '../../components/ResizableAside'
import { listPanelLayout, onRowClick, selectedRow, LIST_MIN, SIDE_PANEL_WIDTH, sidePanel, sidePanelFrame } from '../../lib/listPanel'
import { useMasterList, useMasterWrites } from './api'
import { DataTransfer } from './DataTransfer'
import { ResourceForm } from './ResourceForm'
import { assets, facilities, operators, refCodes, vessels } from './resources'
import { devices, shifts } from './people'
import type { ResourceDef } from './types'

// Mockup sub-menus still waiting on a decision (SOP for SLA/GPS, PJ Klinik flow for forms); shown disabled so scope is visible.
const LATER = ['Formulir klinis', 'Aturan SLA dan GPS']

const control = 'h-10 rounded-lg border border-input-line bg-white px-3 text-sm'
export const TAB = 'flex h-10 shrink-0 items-center border-b-2 px-3 text-sm whitespace-nowrap'

const ARROW = 'absolute inset-y-0 z-10 flex w-9 items-center justify-center text-lg text-primary from-page from-60% to-transparent'

/**
 * Tab strip that scrolls sideways on narrow screens. Edge arrows (with a fade) appear only while there is
 * more to see on that side; they are mouse/touch helpers, keyboard focus scrolls the strip by itself.
 * The active tab is scrolled into view on load.
 */
export function ScrollTabs({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  const [edge, setEdge] = useState({ left: false, right: false })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setEdge({ left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 })
    el.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update) // jsdom has none
    ro?.observe(el)
    return () => (el.removeEventListener('scroll', update), ro?.disconnect())
  }, [])
  const by = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.7, behavior: 'smooth' })
  return (
    <div className="relative border-b border-soft-line">
      {edge.left && (
        <button type="button" tabIndex={-1} aria-hidden="true" onClick={() => by(-1)} className={`${ARROW} left-0 bg-linear-to-r`}>
          ‹
        </button>
      )}
      <nav ref={ref} aria-label={label} className="flex [scrollbar-width:none] overflow-x-auto scroll-smooth [&::-webkit-scrollbar]:hidden">
        {children}
      </nav>
      {edge.right && (
        <button type="button" tabIndex={-1} aria-hidden="true" onClick={() => by(1)} className={`${ARROW} right-0 justify-end bg-linear-to-l`}>
          ›
        </button>
      )}
    </div>
  )
}

/**
 * Master data (mockup MasterData.html): resource tabs + table, and the add/edit form in a right-hand panel
 * that stays in view while the table scrolls. Tabs sit on top (not a side menu) so table + panel keep the width.
 */
export function MasterPage() {
  const { slug } = useParams()
  const screen = SCREENS.find((s) => s.slug === slug)
  if (!screen) return <Navigate to={`/master/${SCREENS[0].slug}`} replace />
  // `key` resets search/selection state when switching resources.
  return <div key={screen.slug}>{screen.render()}</div>
}

function MasterTabs() {
  return (
    <ScrollTabs label="Master data">
      {TABS.map((r) => (
        <NavLink
          key={r.slug}
          to={`/master/${r.slug}`}
          className={({ isActive }) => `${TAB} ${isActive ? 'border-primary font-semibold text-primary' : 'border-transparent text-body hover:text-primary'}`}
        >
          {r.menu}
        </NavLink>
      ))}
      {LATER.map((label) => (
        <span key={label} aria-disabled="true" className={`${TAB} cursor-not-allowed border-transparent text-label/70`} title="Menyusul di tiket berikutnya">
          {label}
        </span>
      ))}
    </ScrollTabs>
  )
}
const MASTER_INTRO = 'Data acuan untuk kasus, eskalasi, dan evakuasi. Data nonaktif tetap tersimpan untuk kasus lama.'

// Each resource has its own row type; binding the generic `Screen` per resource keeps that typed.
const screen = <Row,>(def: ResourceDef<Row>) => ({
  slug: def.slug,
  render: () => <ResourceScreen def={def} title="Master data" intro={MASTER_INTRO} tabs={<MasterTabs />} />,
})
// Tab order follows REQUIREMENTS ADM-02. Users and roles have their own page (/users), not a tab.
const SCREENS = [screen(vessels), screen(devices), screen(shifts), screen(facilities), screen(operators), screen(assets), screen(refCodes)]
const TABS = [vessels, devices, shifts, facilities, operators, assets, refCodes]

/** List + side panel screen for one resource; used by Master data (with tabs) and Users (alone). */
export function ResourceScreen<Row>({ def, title, intro, tabs }: { def: ResourceDef<Row>; title: string; intro: string; tabs?: ReactNode }) {
  const list = useMasterList(def)
  const writes = useMasterWrites(def)
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const [showInactive, setShowInactive] = useState(true)
  const item = params.get('item')
  const open = (id: string | null) => setParams(id ? { item: id } : {})

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (list.data ?? []).filter(
      (r) => (showInactive || def.isActive(r)) && (!needle || def.searchText(r).toLowerCase().includes(needle)),
    )
  }, [list.data, q, showInactive, def])
  const selected = item && item !== 'new' ? (list.data ?? []).find((r) => def.rowKey(r) === item) ?? null : null
  const formOpen = (item === 'new' && def.canCreate !== false) || selected !== null

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="font-display text-2xl font-bold">{title}</h1>
        <p className="text-sm text-label">{intro}</p>
      </div>
      {tabs}

      <div className={`${listPanelLayout} min-w-0`}>
        <section aria-labelledby="master-title" className="min-w-0 flex-1 rounded-[14px] border border-card-line bg-white">
          <div className="flex flex-col gap-3 border-b border-soft-line px-5 py-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 id="master-title" className="text-lg font-semibold">
                {def.menu}
              </h2>
              <span className="mr-auto rounded-full bg-chip px-2 text-xs font-semibold text-primary">{rows.length}</span>
              <DataTransfer menu={def.slug} title={def.menu} />
              {def.canCreate !== false && (
                <button
                  type="button"
                  onClick={() => open('new')}
                  className="h-10 shrink-0 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover"
                >
                  + Tambah {def.noun}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label htmlFor="master-q" className="sr-only">
                {def.searchPlaceholder}
              </label>
              <input
                id="master-q"
                type="search"
                placeholder={def.searchPlaceholder}
                className={`${control} min-w-0 flex-1 basis-56`}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
                Tampilkan {(def.statusLabels?.[1] ?? 'Nonaktif').toLowerCase()}
              </label>
            </div>
          </div>

          <div className="px-5 pt-3">
            <ErrorNotice error={list.error} />
          </div>
          <div className="relative overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">Daftar {def.menu}</caption>
              <thead>
                <tr className="text-left">
                  {def.columns.map((c) => (
                    <th key={c.label} scope="col" className="label-caps px-4 py-2.5 whitespace-nowrap first:pl-5">
                      {c.label}
                    </th>
                  ))}
                  <th scope="col" className="label-caps px-4 py-2.5">
                    Status
                  </th>
                  <th scope="col" className="py-2.5 pr-4 pl-1.5">
                    <span className="sr-only">Aksi</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const id = def.rowKey(r)
                  const on = id === item
                  return (
                    <tr key={id} onClick={onRowClick(() => open(id))} className={`cursor-pointer border-t border-soft-line hover:bg-page ${on ? selectedRow : ''}`}>
                      {def.columns.map((c, i) => (
                        <td key={c.label} className="px-4 py-2.5 first:pl-5">
                          {i === 0 ? (
                            <button
                              type="button"
                              aria-current={on ? 'true' : undefined}
                              onClick={() => open(id)}
                              className="font-mono text-[13px] font-semibold whitespace-nowrap text-primary hover:underline"
                            >
                              {c.cell(r)}
                            </button>
                          ) : (
                            c.cell(r)
                          )}
                        </td>
                      ))}
                      <td className="px-4 py-2.5">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${def.isActive(r) ? 'bg-green-bg text-green-text' : 'bg-slate-bg text-slate-text'}`}>
                          {def.isActive(r) ? (def.statusLabels?.[0] ?? 'Aktif') : (def.statusLabels?.[1] ?? 'Nonaktif')}
                        </span>
                      </td>
                      <td className="py-2 pr-4 pl-1.5 text-right">
                        <RowMenu
                          name={def.code(r)}
                          items={[{ label: `Ubah ${def.noun}`, onSelect: () => open(id) }, ...(def.rowActions?.(r, () => (writes.remove(r), on && open(null))) ?? [])]}
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {list.isPending && (
            <p role="status" className="px-5 py-6 text-sm text-muted">
              Memuat daftar…
            </p>
          )}
          {!list.isPending && !list.error && rows.length === 0 && (
            <p role="status" className="px-5 py-8 text-center text-sm text-muted">
              {(list.data ?? []).length === 0
                ? def.canCreate === false
                  ? `Belum ada ${def.noun}.`
                  : `Belum ada ${def.noun}. Pilih “Tambah ${def.noun}” untuk membuat yang pertama.`
                : `Tidak ada ${def.noun} yang cocok dengan pencarian.`}
            </p>
          )}
        </section>

        {item && !list.isPending && !formOpen && (
          <p role="alert" className={`${sidePanel} flex p-3 text-sm text-muted min-[1360px]:w-96`}>
            Data tidak ditemukan.{' '}
            <button type="button" className="underline" onClick={() => open(null)}>
              Tutup
            </button>
          </p>
        )}
        {formOpen && (
          // One width for every master tab and Users: resizing one resizes them all (id is per screen kind).
          <ResizableAside
            as="div"
            id="master-form"
            label="Form data"
            side="right"
            breakpoint="1360"
            defaultWidth={SIDE_PANEL_WIDTH.default}
            min={SIDE_PANEL_WIDTH.min}
            max={SIDE_PANEL_WIDTH.max}
            reserve={248 + LIST_MIN + 96}
            className={`${sidePanelFrame} gap-0`}
          >
            <ResourceForm
              key={selected ? def.rowKey(selected) : 'new'}
              def={def}
              row={selected}
              onSaved={(r) => item === 'new' && open(def.rowKey(r))}
              onClose={() => open(null)}
              onRemoved={() => (selected && writes.remove(selected), open(null))}
            />
          </ResizableAside>
        )}
      </div>
    </div>
  )
}
