import { useMemo, useState } from 'react'
import { Navigate, NavLink, useParams, useSearchParams } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { RowMenu } from '../../components/RowMenu'
import { listPanelLayout, onRowClick, selectedRow, sidePanel } from '../../lib/listPanel'
import { useMasterList } from './api'
import { ResourceForm } from './ResourceForm'
import { RESOURCES, assets, facilities, operators, refCodes, vessels } from './resources'
import type { ResourceDef } from './types'

// Mockup sub-menus that need dedicated screens (own tickets); shown disabled so scope is visible.
const LATER = ['Perangkat dan penempatan', 'Pengguna dan cakupan role', 'Jadwal dokter', 'Formulir klinis', 'Aturan SLA dan GPS']

const control = 'h-9 rounded-md border border-line bg-white px-3 text-sm'
const SUB = 'flex min-h-10 items-center rounded-md px-3 py-2 text-sm'

/**
 * Master data (mockup MasterData.html): sub-menu + table, and the add/edit form in a right-hand panel
 * that stays in view while the table scrolls (same list + panel pattern as the case queue).
 */
export function MasterPage() {
  const { slug } = useParams()
  const screen = SCREENS.find((s) => s.slug === slug)
  if (!screen) return <Navigate to={`/master/${SCREENS[0].slug}`} replace />
  // `key` resets search/selection state when switching resources.
  return <div key={screen.slug}>{screen.render()}</div>
}

// Each resource has its own row type; binding the generic `Screen` per resource keeps that typed.
const screen = <Row,>(def: ResourceDef<Row>) => ({ slug: def.slug, render: () => <Screen def={def} /> })
const SCREENS = [screen(vessels), screen(facilities), screen(operators), screen(assets), screen(refCodes)]

function Screen<Row>({ def }: { def: ResourceDef<Row> }) {
  const list = useMasterList(def)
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
  const formOpen = item === 'new' || selected !== null

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <nav aria-label="Master data" className="flex flex-col gap-0.5 rounded-lg border border-line-soft bg-white p-2 lg:w-56 lg:shrink-0">
        {RESOURCES.map((r) => (
          <NavLink
            key={r.slug}
            to={`/master/${r.slug}`}
            className={({ isActive }) => `${SUB} ${isActive ? 'bg-info-bg font-semibold text-action-hover' : 'text-ink-soft hover:bg-canvas'}`}
          >
            {r.menu}
          </NavLink>
        ))}
        {LATER.map((label) => (
          <span key={label} aria-disabled="true" className={`${SUB} hidden cursor-not-allowed text-muted lg:flex`} title="Menyusul di tiket berikutnya">
            {label}
          </span>
        ))}
      </nav>

      <div className={`${listPanelLayout} min-w-0 flex-1`}>
        <section aria-labelledby="master-title" className="min-w-0 flex-1 rounded-lg border border-line-soft bg-white">
          <div className="flex flex-wrap items-center gap-3 border-b border-line-soft px-5 py-4">
            <h1 id="master-title" className="flex-1 text-lg font-semibold">
              {def.menu}
            </h1>
            <label htmlFor="master-q" className="sr-only">
              {def.searchPlaceholder}
            </label>
            <input
              id="master-q"
              type="search"
              placeholder={def.searchPlaceholder}
              className={`${control} w-full sm:w-64`}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
              Tampilkan nonaktif
            </label>
            <button
              type="button"
              onClick={() => open('new')}
              className="h-9 rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover"
            >
              + Tambah {def.noun}
            </button>
          </div>

          <div className="px-5 pt-3">
            <ErrorNotice error={list.error} />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-160 border-collapse text-sm">
              <caption className="sr-only">Daftar {def.menu}</caption>
              <thead>
                <tr className="text-left text-xs text-muted">
                  {def.columns.map((c) => (
                    <th key={c.label} scope="col" className="px-5 py-2.5 font-semibold first:pl-5">
                      {c.label}
                    </th>
                  ))}
                  <th scope="col" className="px-5 py-2.5 font-semibold">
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
                    <tr key={id} onClick={onRowClick(() => open(id))} className={`cursor-pointer border-t border-line-soft hover:bg-canvas ${on ? selectedRow : ''}`}>
                      {def.columns.map((c, i) => (
                        <td key={c.label} className="px-5 py-2.5">
                          {i === 0 ? (
                            <button
                              type="button"
                              aria-current={on ? 'true' : undefined}
                              onClick={() => open(id)}
                              className="font-semibold text-action hover:text-action-hover hover:underline"
                            >
                              {c.cell(r)}
                            </button>
                          ) : (
                            c.cell(r)
                          )}
                        </td>
                      ))}
                      <td className={`px-5 py-2.5 font-semibold ${def.isActive(r) ? 'text-prio-green' : 'text-muted'}`}>
                        {def.isActive(r) ? 'Aktif' : 'Nonaktif'}
                      </td>
                      <td className="py-2 pr-4 pl-1.5 text-right">
                        <RowMenu name={def.code(r)} items={[{ label: `Ubah ${def.noun}`, onSelect: () => open(id) }]} />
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
                ? `Belum ada ${def.noun}. Pilih “Tambah ${def.noun}” untuk membuat yang pertama.`
                : `Tidak ada ${def.noun} yang cocok dengan pencarian.`}
            </p>
          )}
        </section>

        {item && !list.isPending && !formOpen && (
          <p role="alert" className={`${sidePanel} p-3 text-sm text-muted`}>
            Data tidak ditemukan.{' '}
            <button type="button" className="underline" onClick={() => open(null)}>
              Tutup
            </button>
          </p>
        )}
        {formOpen && (
          <ResourceForm
            className={sidePanel}
            key={selected ? def.rowKey(selected) : 'new'}
            def={def}
            row={selected}
            onSaved={(r) => item === 'new' && open(def.rowKey(r))}
            onClose={() => open(null)}
          />
        )}
      </div>
    </div>
  )
}
