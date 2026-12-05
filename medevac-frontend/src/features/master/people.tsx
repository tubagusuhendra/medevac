import { useState } from 'react'
import { z } from 'zod'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { ROLE_LABEL, roleLabel } from '../auth/labels'
import { formatTime } from '../cases/labels'
import { useOptions } from './api'
import type { ExtraProps, FormValues, ResourceDef } from './types'

/** Admin screens backed by /v1/users, /v1/duty-shifts, /v1/devices (ADM-04, ADM-05, ADM-06). */

type S = components['schemas']
export type UserRow = S['AdminUserOut']
export type ShiftRow = S['ShiftOut']
export type DeviceRow = S['DeviceOut']

const str = (v: FormValues, k: string) => String(v[k] ?? '').trim()
const opt = (v: FormValues, k: string) => str(v, k) || null
/** `<input type="datetime-local">` value (browser zone) <-> ISO with offset. */
const toLocal = (iso: string | null | undefined) => {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
const toIso = (local: string) => (local ? new Date(local).toISOString() : null)
const nowLocal = () => toLocal(new Date().toISOString())
const required = (msg: string) => z.string().trim().min(1, msg)
const when = z.string().refine((s) => s === '' || !Number.isNaN(Date.parse(s)), 'Tanggal tidak valid')

const card = 'flex flex-col gap-3 border-t border-soft-line pt-4'
const control = 'h-10 w-full min-w-0 rounded-lg border border-input-line bg-white px-3 text-sm'
const label = 'label-caps mb-1.5 block'
const btnPrimary = 'h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-60'
const btnGhost = 'h-9 rounded-lg border border-input-line bg-white px-3 text-sm font-semibold hover:border-primary disabled:opacity-60'

/** Run one API call from an extra panel: busy flag + error, then hand back the new row. */
function useRun() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const run = async <T,>(fn: () => Promise<T>, then: (r: T) => void) => {
    setBusy(true)
    setError(null)
    try {
      then(await fn())
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

// ---------------------------------------------------------------- users

const ROLE_OPTIONS = Object.entries(ROLE_LABEL).map(([value, l]) => ({ value, label: l }))
const scopeText = (s: UserRow['scopes'][number]) => `${roleLabel(s.role_code)} · ${s.vessel_name ?? 'semua kapal'}`
const userBody = (v: FormValues): S['UserIn'] => ({
  full_name: str(v, 'full_name'),
  phone: opt(v, 'phone'),
  specialty: opt(v, 'specialty'),
  is_active: v.is_active === true,
})
const password = z.string().min(10, 'Minimal 10 karakter').max(128, 'Maksimal 128 karakter')

/** Role + vessel the user may work as (`user_role_scopes`); ending one keeps history. */
function UserScopes({ row, onChange }: ExtraProps<UserRow>) {
  const vessels = useOptions('ref:@vessels')
  const { busy, error, run } = useRun()
  const [role, setRole] = useState('SITE_MEDIC')
  const [vessel, setVessel] = useState('')
  const [from, setFrom] = useState('')
  const [until, setUntil] = useState('')
  const [pw, setPw] = useState('')
  const [pwDone, setPwDone] = useState(false)
  const path = { params: { path: { id: row.id } } }
  const now = Date.now()

  const add = () =>
    run(
      () => unwrap(api.POST('/v1/users/{id}/scopes', { ...path, body: { role_code: role as S['ScopeIn']['role_code'], vessel_id: vessel || null, starts_at: toIso(from), ends_at: toIso(until) } })),
      (r) => (onChange(r), setVessel(''), setFrom(''), setUntil('')),
    )
  const end = (scopeId: string, text: string) =>
    window.confirm(`Akhiri akses ${text} untuk ${row.full_name}?`) &&
    run(() => unwrap(api.DELETE('/v1/users/{id}/scopes/{scope_id}', { params: { path: { id: row.id, scope_id: scopeId } } })), onChange)
  const reset = () =>
    run(() => unwrap(api.POST('/v1/users/{id}/password', { ...path, body: { password: pw } })), (r) => (onChange(r), setPw(''), setPwDone(true)))

  return (
    <>
      <section aria-labelledby="scopes-title" className={card}>
        <div>
          <h3 id="scopes-title" className="font-semibold">
            Role dan kapal
          </h3>
          <p className="text-xs text-label">Akun bisa punya beberapa role; saat login pengguna memilih salah satu. Site Medic wajib terikat satu kapal.</p>
        </div>
        <ul className="flex flex-col gap-2">
          {row.scopes.map((s) => {
            const future = Date.parse(s.starts_at) > now
            return (
              <li key={s.id} className="flex items-center gap-3 rounded-lg border border-soft-line px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{scopeText(s)}</span>
                  <span className="block text-xs text-label">
                    {future ? `Mulai ${formatTime(s.starts_at)}` : `Sejak ${formatTime(s.starts_at)}`}
                    {s.ends_at ? ` · sampai ${formatTime(s.ends_at)}` : ''}
                  </span>
                </span>
                <button type="button" disabled={busy} onClick={() => end(s.id, scopeText(s))} className={btnGhost} aria-label={`Akhiri ${scopeText(s)}`}>
                  {future ? 'Batalkan' : 'Akhiri'}
                </button>
              </li>
            )
          })}
          {row.scopes.length === 0 && <li className="text-sm text-label">Belum ada role. Pengguna belum bisa login.</li>}
        </ul>
        <div className="grid gap-3 @md:grid-cols-2">
          <div>
            <label htmlFor="sc-role" className={label}>
              Role
            </label>
            <select id="sc-role" className={control} value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sc-vessel" className={label}>
              Kapal
            </label>
            <select id="sc-vessel" className={control} value={vessel} onChange={(e) => setVessel(e.target.value)} disabled={vessels.loading}>
              <option value="">{role === 'SITE_MEDIC' ? 'Pilih kapal…' : 'Semua kapal'}</option>
              {vessels.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sc-from" className={label}>
              Mulai (kosong = sekarang)
            </label>
            <input id="sc-from" type="datetime-local" className={control} value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <label htmlFor="sc-until" className={label}>
              Sampai (kosong = tanpa batas)
            </label>
            <input id="sc-until" type="datetime-local" className={control} value={until} onChange={(e) => setUntil(e.target.value)} />
          </div>
        </div>
        <div>
          <button type="button" disabled={busy || (role === 'SITE_MEDIC' && !vessel)} onClick={add} className={btnPrimary}>
            + Tambah role
          </button>
        </div>
      </section>

      <section aria-labelledby="pw-title" className={card}>
        <h3 id="pw-title" className="font-semibold">
          Reset password
        </h3>
        <p className="text-xs text-label">Semua sesi pengguna ini berakhir; berikan password baru lewat jalur aman.</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-48">
            <label htmlFor="pw-new" className={label}>
              Password baru
            </label>
            <input id="pw-new" type="password" autoComplete="new-password" className={control} value={pw} onChange={(e) => (setPw(e.target.value), setPwDone(false))} />
          </div>
          <button type="button" disabled={busy || pw.length < 10} onClick={reset} className={btnGhost}>
            Reset password
          </button>
        </div>
        <p role="status" className="text-sm text-prio-green">
          {pwDone ? 'Password diganti. Sesi lama berakhir.' : ''}
        </p>
      </section>
      <ErrorNotice error={error} />
    </>
  )
}

export const users: ResourceDef<UserRow> = {
  slug: 'users',
  menu: 'Pengguna dan cakupan role',
  noun: 'pengguna',
  searchPlaceholder: 'Cari username, nama, role, atau kapal',
  columns: [
    { label: 'Username', cell: (r) => r.username },
    { label: 'Nama', cell: (r) => r.full_name },
    {
      label: 'Role dan kapal',
      cell: (r) =>
        r.scopes.length ? (
          <ul className="flex flex-wrap gap-1">
            {r.scopes.map((s) => (
              <li key={s.id} className="rounded-full bg-chip px-2 py-0.5 text-xs whitespace-nowrap">
                {scopeText(s)}
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-label">Belum ada role</span>
        ),
    },
  ],
  fields: [
    { name: 'username', label: 'Username', kind: 'text', immutable: true, hint: 'Huruf, angka, titik, - atau _; tidak bisa diubah', autoComplete: 'off' },
    { name: 'full_name', label: 'Nama lengkap', kind: 'text' },
    { name: 'password', label: 'Password awal', kind: 'password', createOnly: true, hint: 'Minimal 10 karakter' },
    { name: 'phone', label: 'Telepon', kind: 'text', inputMode: 'tel' },
    { name: 'specialty', label: 'Spesialisasi (dokter)', kind: 'text', hint: 'Contoh Sp.EM; kosongkan bila bukan dokter' },
    { name: 'is_active', label: 'Akun aktif', kind: 'checkbox' },
  ],
  schema: (editing) =>
    z.object({
      username: editing ? z.string() : z.string().trim().regex(/^[A-Za-z0-9._-]{3,40}$/, 'Huruf, angka, titik, - atau _ (3–40 karakter)'),
      full_name: required('Isi nama lengkap').pipe(z.string().max(200, 'Maksimal 200 karakter')),
      password: editing ? z.string() : password,
      phone: z.string().trim().max(200),
      specialty: z.string().trim().max(200),
      is_active: z.boolean(),
    }),
  empty: { username: '', full_name: '', password: '', phone: '', specialty: '', is_active: true },
  toForm: (r) => ({ username: r.username, full_name: r.full_name, password: '', phone: r.phone ?? '', specialty: r.specialty ?? '', is_active: r.is_active }),
  rowKey: (r) => r.id,
  code: (r) => r.username,
  isActive: (r) => r.is_active,
  searchText: (r) => `${r.username} ${r.full_name} ${r.scopes.map(scopeText).join(' ')}`,
  Extra: UserScopes,
  adapter: {
    list: () => unwrap(api.GET('/v1/users')),
    create: (v) => unwrap(api.POST('/v1/users', { body: { ...userBody(v), username: str(v, 'username'), password: String(v.password ?? '') } })),
    update: (r, v) => unwrap(api.PUT('/v1/users/{id}', { params: { path: { id: r.id } }, body: userBody(v) })),
  },
}

// ---------------------------------------------------------------- duty shifts

const DUTY = [
  { value: 'MAIN', label: 'Utama' },
  { value: 'BACKUP', label: 'Cadangan' },
]
const shiftBody = (v: FormValues): S['ShiftIn'] => ({
  doctor_id: str(v, 'doctor_id'),
  vessel_id: opt(v, 'vessel_id'),
  starts_at: toIso(str(v, 'starts_at'))!,
  ends_at: toIso(str(v, 'ends_at'))!,
  duty_type: str(v, 'duty_type') as S['ShiftIn']['duty_type'],
})
const live = (r: ShiftRow) => Date.parse(r.starts_at) <= Date.now()

/** A shift that has not started can be deleted; a started one stays as the duty record. */
function ShiftDelete({ row, onRemoved }: ExtraProps<ShiftRow>) {
  const { busy, error, run } = useRun()
  if (live(row)) return <p className="border-t border-soft-line pt-4 text-xs text-label">Jadwal yang sudah mulai tidak bisa dihapus; ubah jam selesai bila perlu.</p>
  const del = () =>
    window.confirm('Hapus jadwal ini?') && run(() => unwrap(api.DELETE('/v1/duty-shifts/{id}', { params: { path: { id: row.id } } })), onRemoved)
  return (
    <div className={card}>
      <div>
        <button type="button" disabled={busy} onClick={del} className={`${btnGhost} text-red-text`}>
          Hapus jadwal
        </button>
      </div>
      <ErrorNotice error={error} />
    </div>
  )
}

export const shifts: ResourceDef<ShiftRow> = {
  slug: 'duty-shifts',
  menu: 'Jadwal dokter',
  noun: 'jadwal',
  searchPlaceholder: 'Cari dokter atau kapal',
  statusLabels: ['Sedang jaga', 'Akan datang'],
  columns: [
    { label: 'Dokter', cell: (r) => r.doctor_name },
    { label: 'Jenis', cell: (r) => DUTY.find((d) => d.value === r.duty_type)?.label ?? r.duty_type },
    { label: 'Kapal', cell: (r) => r.vessel_name ?? 'Semua kapal' },
    { label: 'Mulai', cell: (r) => formatTime(r.starts_at) },
    { label: 'Selesai', cell: (r) => formatTime(r.ends_at) },
  ],
  fields: [
    { name: 'doctor_id', label: 'Dokter', kind: 'select', options: 'ref:@doctors' },
    { name: 'duty_type', label: 'Jenis jaga', kind: 'select', options: DUTY },
    { name: 'vessel_id', label: 'Kapal', kind: 'select', options: 'ref:@vessels', emptyLabel: 'Semua kapal' },
    { name: 'starts_at', label: 'Mulai', kind: 'datetime' },
    { name: 'ends_at', label: 'Selesai', kind: 'datetime' },
  ],
  schema: z
    .object({
      doctor_id: required('Pilih dokter'),
      duty_type: required('Pilih jenis jaga'),
      vessel_id: z.string(),
      starts_at: required('Isi waktu mulai').pipe(when),
      ends_at: required('Isi waktu selesai').pipe(when),
    })
    .refine((v) => Date.parse(v.ends_at) > Date.parse(v.starts_at), { path: ['ends_at'], message: 'Selesai harus setelah mulai' }),
  empty: { doctor_id: '', duty_type: 'MAIN', vessel_id: '', starts_at: '', ends_at: '' },
  toForm: (r) => ({ doctor_id: r.doctor_id, duty_type: r.duty_type, vessel_id: r.vessel_id ?? '', starts_at: toLocal(r.starts_at), ends_at: toLocal(r.ends_at) }),
  rowKey: (r) => r.id,
  code: (r) => `${r.doctor_name}, ${formatTime(r.starts_at)}`,
  isActive: live,
  searchText: (r) => `${r.doctor_name} ${r.vessel_name ?? 'semua kapal'}`,
  Extra: ShiftDelete,
  adapter: {
    list: () => unwrap(api.GET('/v1/duty-shifts')),
    create: (v) => unwrap(api.POST('/v1/duty-shifts', { body: shiftBody(v) })),
    update: (r, v) => unwrap(api.PUT('/v1/duty-shifts/{id}', { params: { path: { id: r.id } }, body: shiftBody(v) })),
  },
}

// ---------------------------------------------------------------- devices

const TYPE = [
  { value: 'MONITOR', label: 'Patient monitor' },
  { value: 'GPS', label: 'GPS' },
]

/** Where the device is now; moving or removing it records the real time (readings match by time). */
function DevicePlacement({ row, onChange }: ExtraProps<DeviceRow>) {
  const vessels = useOptions('ref:@vessels')
  const { busy, error, run } = useRun()
  const [vessel, setVessel] = useState('')
  const [at, setAt] = useState(nowLocal)
  const place = (vesselId: string | null) =>
    run(() => unwrap(api.POST('/v1/devices/{id}/placement', { params: { path: { id: row.id } }, body: { vessel_id: vesselId, at: toIso(at)! } })), (r) => (onChange(r), setVessel('')))
  return (
    <section aria-labelledby="place-title" className={card}>
      <div>
        <h3 id="place-title" className="font-semibold">
          Penempatan
        </h3>
        <p className="text-sm">
          {row.vessel_name ? (
            <>
              Terpasang di <b>{row.vessel_name}</b> sejak {formatTime(row.installed_at!)}
              {row.verified_at ? ' · terverifikasi' : ' · belum diverifikasi Site Medic'}
            </>
          ) : (
            'Tidak terpasang di kapal mana pun.'
          )}
        </p>
      </div>
      <div className="grid gap-3 @md:grid-cols-2">
        <div>
          <label htmlFor="pl-vessel" className={label}>
            {row.vessel_name ? 'Pindah ke kapal' : 'Pasang di kapal'}
          </label>
          <select id="pl-vessel" className={control} value={vessel} onChange={(e) => setVessel(e.target.value)} disabled={vessels.loading}>
            <option value="">Pilih kapal…</option>
            {vessels.options
              .filter((o) => o.value !== row.vessel_id)
              .map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label htmlFor="pl-at" className={label}>
            Waktu dipasang/dilepas
          </label>
          <input id="pl-at" type="datetime-local" className={control} value={at} onChange={(e) => setAt(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !vessel || !at} onClick={() => place(vessel)} className={btnPrimary}>
          {row.vessel_name ? 'Pindahkan' : 'Pasang'}
        </button>
        {row.vessel_name && (
          <button type="button" disabled={busy || !at} onClick={() => window.confirm(`Lepas dari ${row.vessel_name}?`) && place(null)} className={btnGhost}>
            Lepas dari kapal
          </button>
        )}
      </div>
      <ErrorNotice error={error} />
    </section>
  )
}

export const devices: ResourceDef<DeviceRow> = {
  slug: 'devices',
  menu: 'Perangkat dan penempatan',
  noun: 'perangkat',
  searchPlaceholder: 'Cari vendor, ID, atau kapal',
  statusLabels: ['Terpasang', 'Tidak terpasang'],
  columns: [
    { label: 'ID perangkat', cell: (r) => r.external_id },
    { label: 'Tipe', cell: (r) => TYPE.find((t) => t.value === r.type)?.label ?? r.type },
    { label: 'Vendor / model', cell: (r) => `${r.vendor} ${r.model}` },
    { label: 'Kapal', cell: (r) => r.vessel_name ?? '–' },
  ],
  fields: [
    { name: 'external_id', label: 'ID perangkat', kind: 'text', immutable: true, hint: 'Nomor seri/ID dari vendor; tidak bisa diubah' },
    { name: 'type', label: 'Tipe', kind: 'select', options: TYPE, immutable: true },
    { name: 'vendor', label: 'Vendor', kind: 'text', immutable: true },
    { name: 'model', label: 'Model', kind: 'text' },
  ],
  schema: z.object({
    external_id: required('Isi ID perangkat').pipe(z.string().max(200)),
    type: required('Pilih tipe'),
    vendor: required('Isi vendor').pipe(z.string().max(200)),
    model: required('Isi model').pipe(z.string().max(200)),
  }),
  empty: { external_id: '', type: 'MONITOR', vendor: '', model: '' },
  toForm: (r) => ({ external_id: r.external_id, type: r.type, vendor: r.vendor, model: r.model }),
  rowKey: (r) => r.id,
  code: (r) => r.external_id,
  isActive: (r) => r.vessel_id != null,
  searchText: (r) => `${r.vendor} ${r.model} ${r.external_id} ${r.vessel_name ?? ''}`,
  Extra: DevicePlacement,
  adapter: {
    list: () => unwrap(api.GET('/v1/devices')),
    create: (v) =>
      unwrap(api.POST('/v1/devices', { body: { external_id: str(v, 'external_id'), type: str(v, 'type') as S['DeviceCreateIn']['type'], vendor: str(v, 'vendor'), model: str(v, 'model') } })),
    update: (r, v) => unwrap(api.PUT('/v1/devices/{id}', { params: { path: { id: r.id } }, body: { model: str(v, 'model') } })),
  },
}
