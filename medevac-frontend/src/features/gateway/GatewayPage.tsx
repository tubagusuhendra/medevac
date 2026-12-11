import { useQuery } from '@tanstack/react-query'
import { Navigate, NavLink, useParams } from 'react-router-dom'
import { api, unwrap } from '../../api/client'
import { ErrorNotice } from '../../components/ErrorNotice'
import { formatTime } from '../cases/labels'
import { gatewayDevices, gatewayVessels, measureCodes } from '../master/gateway'
import { ResourceScreen, ScrollTabs, TAB } from '../master/MasterPage'

const TITLE = 'Integrasi perangkat'
const INTRO = 'Monitor Contec mengirim HL7 ke gateway MEDSA. Gateway hanya menerima dari IP kapal dan monitor yang aktif di sini.'
const TABS = [
  { slug: 'vessels', label: 'IP kapal' },
  { slug: 'devices', label: 'Monitor' },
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
  const screens: Record<string, () => React.ReactNode> = {
    vessels: () => <ResourceScreen def={gatewayVessels} title={TITLE} intro={INTRO} tabs={<Tabs />} />,
    devices: () => <ResourceScreen def={gatewayDevices} title={TITLE} intro={INTRO} tabs={<Tabs />} />,
    codes: () => <ResourceScreen def={measureCodes} title={TITLE} intro={INTRO} tabs={<Tabs />} />,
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

/** What reached the gateway (newest first). Counts and codes only, never vital values (rule 3). */
function Review() {
  const q = useQuery({
    queryKey: ['gateway-review'],
    queryFn: () => unwrap(api.GET('/v1/gateway/review', { params: { query: { limit: 200 } } })),
    refetchInterval: 15_000,
  })
  const rows = q.data ?? []
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="font-display text-2xl font-bold">{TITLE}</h1>
        <p className="text-sm text-label">{INTRO}</p>
      </div>
      <Tabs />
      <section aria-labelledby="review-title" className="min-w-0 rounded-[14px] border border-card-line bg-white">
        <div className="border-b border-soft-line px-5 py-4">
          <h2 id="review-title" className="text-lg font-semibold">
            Tinjauan data perangkat
          </h2>
          <p className="text-sm text-label">
            Kiriman terbaru dan yang ditolak gateway. Monitor tidak terdaftar: daftarkan di Master data → Perangkat lalu aktifkan di tab Monitor. Kode tak dikenal: tambahkan di tab Kode parameter.
          </p>
        </div>
        <div className="px-5 pt-3">
          <ErrorNotice error={q.error} />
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
                const skew = r.clock_skew_seconds
                return (
                  <tr key={`${r.kind}-${r.device_external_id}-${r.source_event_id}`} className="border-t border-soft-line">
                    <td className="px-4 py-2.5 whitespace-nowrap first:pl-5">{formatTime(r.received_at)}</td>
                    <td className="px-4 py-2.5">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${k.cls}`}>{k.label}</span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[13px] whitespace-nowrap">{r.device_external_id}</td>
                    <td className="px-4 py-2.5 font-mono text-[13px] whitespace-nowrap">{r.source_event_id}</td>
                    <td className="px-4 py-2.5 font-mono text-[13px] whitespace-nowrap">
                      {r.sender_ip}
                      {r.vessel_code && <span className="text-label"> · {r.vessel_code}</span>}
                    </td>
                    <td className="px-4 py-2.5">{r.readings ?? '–'}</td>
                    <td className="px-4 py-2.5 font-mono text-[13px] whitespace-nowrap">{r.unmapped_codes.length ? r.unmapped_codes.join(', ') : '–'}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {skew == null ? '–' : Math.abs(skew) > 300 ? <span className="font-semibold text-red-text">{Math.round(skew / 60)} menit · tidak sinkron</span> : `${skew} detik`}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {q.isPending && (
          <p role="status" className="px-5 py-6 text-sm text-muted">
            Memuat…
          </p>
        )}
        {!q.isPending && !q.error && rows.length === 0 && (
          <p role="status" className="px-5 py-8 text-center text-sm text-muted">
            Belum ada kiriman dari gateway.
          </p>
        )}
      </section>
    </div>
  )
}
