import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api, unwrap } from '../../api/client'
import { pushToast } from '../../lib/toast'

const card = 'rounded-[14px] border border-card-line bg-white p-4'
const btn = 'h-10 rounded-lg border border-input-line bg-white px-4 text-sm font-semibold hover:border-primary'

function useDoctors() {
  return useQuery({
    queryKey: ['doctors', 'on-duty', 'admin'],
    queryFn: () => unwrap(api.GET('/v1/doctors/on-duty')),
    staleTime: 5 * 60_000,
  })
}

/** `/admin` (HANDOFF §6.7). "Dokter Spesialis" and "Rumah Sakit Rujukan" point to the master data
 * screens already built, not a new CRUD (REQUIREMENTS §12 reuses master data). */
export function AdminPage() {
  const doctors = useDoctors()
  const empty: [string, string][] = [
    ['Clinics', 'Belum ada klinik.'],
    ['Beds', 'Belum ada bed.'],
    ['Vital parameter thresholds', 'Tidak ada data.'],
    ['API keys', 'Tidak ada data.'],
    ['Alarm codes', 'Tidak ada data.'],
    ['User sessions', 'Tidak ada data.'],
  ]
  const links: [string, string, string, string][] = [
    ['User dan User Role', 'Buat akun, beri role dan kapal, reset password.', '/users', 'Kelola user →'],
    ['Jadwal dokter', 'Dokter jaga utama/cadangan per periode.', '/master/duty-shifts', 'Kelola jadwal →'],
    ['Perangkat', 'GPS dan patient monitor, penempatan di kapal.', '/master/devices', 'Kelola perangkat →'],
    ['Integrasi perangkat', 'IP kapal, monitor yang boleh mengirim ke gateway Contec, kode parameter, tinjauan kiriman.', '/gateway', 'Buka integrasi →'],
  ]
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Administrasi</h1>
        <div className="flex gap-2">
          <button type="button" disabled title="Hanya mode demo" className={btn}>
            Reset data kasus (demo)
          </button>
          <button type="button" onClick={() => pushToast('Sync DB: tidak ada perubahan (belum ada device terhubung).')} className={btn}>
            Sync DB
          </button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {links.map(([title, text, to, cta]) => (
          <section key={to} className={card}>
            <h2 className="mb-2 font-semibold">{title}</h2>
            <p className="mb-3 text-sm text-label">{text}</p>
            <Link to={to} className="text-sm font-semibold text-primary hover:underline">
              {cta}
            </Link>
          </section>
        ))}
        <section className={card}>
          <h2 className="mb-2 font-semibold">Dokter Spesialis</h2>
          {doctors.isPending ? (
            <p className="text-sm text-label">Memuat…</p>
          ) : doctors.data?.length ? (
            <ul className="text-sm">
              {doctors.data.map((d) => (
                <li key={d.id} className="border-b border-soft-line py-1.5 last:border-b-0">
                  {d.full_name} · {d.duty_type === 'MAIN' ? 'utama' : 'cadangan'}
                  {d.busy && ' · sibuk'}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-label">Tidak ada data.</p>
          )}
        </section>
        <section className={card}>
          <h2 className="mb-2 font-semibold">Rumah Sakit Rujukan</h2>
          <p className="mb-3 text-sm text-label">Kelola di Master data.</p>
          <Link to="/master/referral-facilities" className="text-sm font-semibold text-primary hover:underline">
            Buka Master data → RS rujukan →
          </Link>
        </section>
        {empty.map(([title, text]) => (
          <section key={title} className={card}>
            <h2 className="mb-2 font-semibold">{title}</h2>
            <p className="text-sm text-label">{text}</p>
          </section>
        ))}
      </div>
    </div>
  )
}
