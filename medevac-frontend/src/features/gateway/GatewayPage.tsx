import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useDeferredValue, useState, type ReactNode } from 'react'
import { Link, Navigate, NavLink, useParams, useSearchParams } from 'react-router-dom'
import { api, unwrapPage } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { ResizableAside } from '../../components/ResizableAside'
import { LIST_MIN, listPanelLayout, onRowClick, selectedRow, SIDE_PANEL_WIDTH, sidePanelFrame } from '../../lib/listPanel'
import { formatTime } from '../cases/labels'
import { gatewayVessels, measureCodes, suggestMeasure } from '../master/gateway'
import { ResourceScreen, ScrollTabs, TAB } from '../master/MasterPage'

const TITLE = 'Integrasi perangkat'
const INTRO = 'Monitor Contec mengirim HL7 ke gateway MEDSA. Gateway hanya menerima dari kapal yang aktif (dengan IP publiknya) dan monitor yang diizinkan di kapal itu.'
const TABS = [
  { slug: 'vessels', label: 'Kapal & monitor' },
  { slug: 'codes', label: 'Kode parameter' },
  { slug: 'review', label: 'Tinjauan data perangkat' },
]

function Tabs() {
  return (
    <ScrollTabs label={TITLE}>
      {TABS.map((t) => (
        <NavLink
          key={t.slug}
          to={`/gateway/${t.slug}`}
          className={({ isActive }) => `${TAB} ${isActive ? 'border-primary font-semibold text-primary' : 'border-transparent text-body hover:text-primary'}`}
        >
          {t.label}
        </NavLink>
      ))}
    </ScrollTabs>
  )
}

/** `/gateway/:tab` (GATEWAY_CONTEC.md A3, A4, A6). Admin only. */
export function GatewayPage() {
  const { tab } = useParams()
  const [params] = useSearchParams()
  // "Petakan" in the review opens the code form prefilled with what the monitor sent, plus a suggestion.
  const sent = { code: params.get('code') ?? '', name: params.get('name') ?? '', unit: params.get('unit') ?? '' }
  const codes = {
    ...measureCodes,
    empty: { source_code: sent.code, measure_code: suggestMeasure(sent.name), unit: sent.unit },
    fields: measureCodes.fields.map((f) =>
      f.name === 'source_code' && sent.code
        ? { ...f, hint: `Dikirim monitor: nama "${sent.name || '–'}", satuan "${sent.unit || '–'}"` }
        : f,
    ),
  }
  const screens: Record<string, () => React.ReactNode> = {
    vessels: () => <ResourceScreen def={gatewayVessels} title={TITLE} intro={INTRO} tabs={<Tabs />} />,
    codes: () => <ResourceScreen def={codes} title={TITLE} intro={INTRO} tabs={<Tabs />} />,
    review: () => <Review />,
  }
  const render = tab ? screens[tab] : undefined
  if (!render) return <Navigate to="/gateway/vessels" replace />
  return <div key={tab}>{render()}</div>
}

const KIND: Record<string, { label: string; cls: string }> = {
  ACCEPTED: { label: 'Diterima', cls: 'bg-green-bg text-green-text' },
  UNKNOWN_DEVICE: { label: 'Monitor tidak terdaftar', cls: 'bg-amber-bg text-amber-text' },
  DEVICE_IP_MISMATCH: { label: 'IP tidak cocok', cls: 'bg-red-bg text-red-text' },
}
const FILTERS = [
  { value: '', label: 'Semua' },
  { value: 'ACCEPTED', label: 'Diterima' },
  { value: 'UNMAPPED', label: 'Diterima, ada kode tak dikenal' },
  { value: 'REJECTED', label: 'Ditolak' },
] as const
const LIMIT = 200
const control = 'h-10 rounded-lg border border-input-line bg-white px-3 text-sm'

type ReviewRow = components['schemas']['ReviewOut']
const rowKey = (r: ReviewRow) => `${r.kind}-${r.device_external_id}-${r.source_event_id}`
const skewText = (s: number | null) =>
  s == null ? '–' : Math.abs(s) > 300 ? <span className="font-semibold text-red-text">{Math.round(s / 60)} menit · tidak sinkron</span> : `${s} detik`

/** What reached the gateway (newest first). Counts and codes only, never vital values (rule 3). */
function Review() {
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState<(typeof FILTERS)[number]['value']>('')
  const [open, setOpen] = useState<string | null>(null)
  const q = useDeferredValue(search.trim())
  const list = useQuery({
    queryKey: ['gateway-review', q, kind],
    queryFn: () =>
      unwrapPage(api.GET('/v1/gateway/review', { params: { query: { limit: LIMIT, q: q || undefined, kind: kind || undefined } } })),
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.rows ?? []
  const total = list.data?.total
  const selected = rows.find((r) => rowKey(r) === open) ?? null
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="font-display text-2xl font-bold">{TITLE}</h1>
        <p className="text-sm text-label">{INTRO}</p>
      </div>
      <Tabs />
      <div className={`${listPanelLayout} min-w-0`}>
        <section aria-labelledby="review-title" className="min-w-0 flex-1 rounded-[14px] border border-card-line bg-white">
          <div className="flex flex-col gap-3 border-b border-soft-line px-5 py-4">
            <div className="flex items-center gap-3">
              <h2 id="review-title" className="text-lg font-semibold">
                Tinjauan data perangkat
              </h2>
              <span role="status" className="rounded-full bg-chip px-2 text-xs font-semibold text-primary">
                {total == null ? '…' : total > rows.length ? `${rows.length} terbaru dari ${total}` : total}
              </span>
            </div>
            <p className="text-sm text-label">
              Kiriman terbaru dan yang ditolak gateway. Pilih baris untuk detail. Monitor tidak terdaftar: daftarkan di Master data → Perangkat, pasang di kapal, lalu izinkan di tab Kapal & monitor. Kode tak dikenal: petakan dari detail baris.
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label htmlFor="review-q" className="sr-only">
                Cari monitor, ID pesan, IP, atau kode
              </label>
              <input
                id="review-q"
                type="search"
                placeholder="Cari monitor, ID pesan, IP, atau kode"
                className={`${control} min-w-0 flex-1 basis-56`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <label htmlFor="review-kind" className="sr-only">
                Hasil
              </label>
              <select id="review-kind" className={control} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                {FILTERS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="px-5 pt-3">
            <ErrorNotice error={list.error} />
          </div>
          <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Tabel kiriman, geser ke samping">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">Kiriman perangkat terbaru</caption>
              <thead>
                <tr className="text-left">
                  {['Waktu terima', 'Hasil', 'Monitor (MSH-4)', 'ID pesan (MSH-10)', 'IP pengirim', 'Nilai', 'Kode tak dikenal', 'Selisih jam monitor'].map((h) => (
                    <th key={h} scope="col" className="label-caps px-4 py-2.5 whitespace-nowrap first:pl-5">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const k = KIND[r.kind]
                  const id = rowKey(r)
                  const on = id === open
                  return (
                    <tr key={id} onClick={onRowClick(() => setOpen(id))} className={`cursor-pointer border-t border-soft-line hover:bg-page ${on ? selectedRow : ''}`}>
                      <td className="px-4 py-2.5 whitespace-nowrap first:pl-5">
                        <button type="button" aria-current={on ? 'true' : undefined} onClick={() => setOpen(id)} className="text-primary hover:underline">
                          {formatTime(r.received_at)}
                        </button>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${k.cls}`}>{k.label}</span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[13px] whitespace-nowrap">{r.device_external_id}</td>
                      <td className="max-w-56 truncate px-4 py-2.5 font-mono text-[13px] whitespace-nowrap" title={r.source_event_id}>
                        {r.source_event_id}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[13px] whitespace-nowrap">
                        {r.sender_ip}
                        {r.vessel_code && <span className="text-label"> · {r.vessel_code}</span>}
                      </td>
                      <td className="px-4 py-2.5">{r.readings ?? '–'}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">{r.unmapped_codes.length ? `${r.unmapped_codes.length} kode` : '–'}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">{skewText(r.clock_skew_seconds)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {list.isPending && (
            <p role="status" className="px-5 py-6 text-sm text-muted">
              Memuat…
            </p>
          )}
          {!list.isPending && !list.error && rows.length === 0 && (
            <p role="status" className="px-5 py-8 text-center text-sm text-muted">
              {q || kind ? 'Tidak ada kiriman yang cocok.' : 'Belum ada kiriman dari gateway.'}
            </p>
          )}
        </section>
        {selected && <Detail r={selected} onClose={() => setOpen(null)} />}
      </div>
    </div>
  )
}

/** One message: metadata and, per unmapped code, what the monitor called it (OBX-3.2/6/2). */
function Detail({ r, onClose }: { r: ReviewRow; onClose: () => void }) {
  const dl: [string, ReactNode][] = [
    ['Waktu terima', formatTime(r.received_at)],
    ['Hasil', KIND[r.kind].label],
    ['Monitor (MSH-4)', r.device_external_id],
    ['ID pesan (MSH-10)', r.source_event_id],
    ['IP pengirim', r.vessel_code ? `${r.sender_ip} · ${r.vessel_code}` : r.sender_ip],
    ['Nilai tersimpan', r.readings ?? '–'],
    ['Selisih jam monitor', skewText(r.clock_skew_seconds)],
  ]
  // Rows sent before the gateway reported names/units: show the bare codes.
  const codes = r.unmapped.length ? r.unmapped : r.unmapped_codes.map((code) => ({ code, name: '', unit: '', type: '' }))
  return (
    <ResizableAside
      as="div"
      id="master-form"
      label="Detail kiriman"
      side="right"
      breakpoint="1360"
      defaultWidth={SIDE_PANEL_WIDTH.default}
      min={SIDE_PANEL_WIDTH.min}
      max={SIDE_PANEL_WIDTH.max}
      reserve={248 + LIST_MIN + 96}
      className={`${sidePanelFrame} gap-0`}
    >
      <section aria-labelledby="review-detail" className="flex flex-col gap-4 rounded-[14px] border border-card-line bg-white p-5">
        <div className="flex items-center gap-3">
          <h2 id="review-detail" className="flex-1 text-base font-semibold">
            Detail kiriman
          </h2>
          <button type="button" onClick={onClose} className="h-9 shrink-0 rounded-lg border border-input-line bg-white px-3 text-sm font-semibold hover:border-primary">
            Tutup panel
          </button>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {dl.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-label">{k}</dt>
              <dd className="min-w-0 font-mono text-[13px] break-all">{v}</dd>
            </div>
          ))}
        </dl>
        {codes.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-soft-line pt-4">
            <h3 className="font-semibold">Kode tak dikenal ({codes.length})</h3>
            <p className="text-xs text-label">
              Nama dan satuan seperti dikirim monitor. Tipe ST/ED biasanya gelombang (bukan angka) dan tidak perlu dipetakan. Satuan di pemetaan harus sama persis.
            </p>
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">Kode tak dikenal</caption>
              <thead>
                <tr className="text-left">
                  {['Kode', 'Nama', 'Satuan', 'Tipe', ''].map((h) => (
                    <th key={h} scope="col" className="label-caps py-1.5 pr-3">
                      {h || <span className="sr-only">Aksi</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {codes.map((c) => (
                  <tr key={c.code} className="border-t border-soft-line">
                    <td className="py-1.5 pr-3 font-mono text-[13px]">{c.code}</td>
                    <td className="py-1.5 pr-3">{c.name || '–'}</td>
                    <td className="py-1.5 pr-3 font-mono text-[13px]">{c.unit || '–'}</td>
                    <td className="py-1.5 pr-3 font-mono text-[13px]">{c.type || '–'}</td>
                    <td className="py-1.5 text-right">
                      {c.type !== 'ST' && c.type !== 'ED' && (
                        <Link
                          to={`/gateway/codes?${new URLSearchParams({ item: 'new', code: c.code, name: c.name, unit: c.unit })}`}
                          className="text-sm font-semibold whitespace-nowrap text-primary hover:underline"
                          aria-label={`Petakan kode ${c.code}`}
                        >
                          Petakan
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </ResizableAside>
  )
}
