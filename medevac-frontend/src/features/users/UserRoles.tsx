import { useId, useState } from 'react'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { ROLE_LABEL, roleLabel } from '../auth/labels'
import { formatTime } from '../cases/labels'
import { useOptions } from '../master/api'

type S = components['schemas']
type User = S['AdminUserOut']
type Scope = User['scopes'][number]
type Role = S['ScopeIn']['role_code']

/**
 * Vessel scope per role (backend: `user_role_scopes.vessel_id`, NULL = all vessels; every list,
 * search and report filters by it). Site Medic must have one vessel: their reports create cases there.
 */
const VESSEL_RULE: Record<Role, 'one' | 'all' | 'either'> = {
  SITE_MEDIC: 'one',
  ALARM_CENTER: 'either',
  DOCTOR: 'either',
  PJ_KLINIK: 'either',
  ADMIN: 'either',
  VIEWER: 'either',
}

/** What each role does, so the admin picks by job, not by code. */
const ROLE_HELP: Record<Role, string> = {
  SITE_MEDIC: 'Membuat laporan dan assessment dari lokasi kapalnya.',
  ALARM_CENTER: 'Menerima kasus, review, eskalasi ke dokter, koordinasi evakuasi.',
  DOCTOR: 'Memberi keputusan klinis untuk kasus yang dieskalasi.',
  PJ_KLINIK: 'Memeriksa kelengkapan rekam medis.',
  ADMIN: 'Mengelola user, master data, dan perangkat.',
  VIEWER: 'Melihat laporan tanpa identitas pasien.',
}
const ROLES = Object.keys(ROLE_HELP) as Role[]

const label = 'label-caps mb-1.5 block'
const control = 'h-10 w-full min-w-0 rounded-lg border border-input-line bg-white px-3 text-sm'
const btnPrimary = 'h-9 rounded-lg bg-primary px-3.5 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-60'
const btnGhost = 'h-9 rounded-lg border border-input-line bg-white px-3 text-sm font-semibold hover:border-primary disabled:opacity-60'
const btnDanger = 'h-9 rounded-lg bg-red-text px-3.5 text-sm font-semibold text-white disabled:opacity-60'

/** `<input type="datetime-local">` value (browser zone) <-> ISO. */
const toLocal = (iso: string | null | undefined) => {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
const toIso = (local: string) => (local ? new Date(local).toISOString() : null)

const where = (s: Pick<Scope, 'vessel_name'>) => s.vessel_name ?? 'semua kapal'
function period(s: Scope, now: number): { text: string; future: boolean } {
  const future = Date.parse(s.starts_at) > now
  const from = future ? `Mulai ${formatTime(s.starts_at)}` : `Sejak ${formatTime(s.starts_at)}`
  return { text: s.ends_at ? `${from}, sampai ${formatTime(s.ends_at)}` : `${from}, tanpa batas`, future }
}

/** `scope`: 'all' = every vessel (vessel_id NULL), 'one' = the vessel in `vessel`. No role picked yet = ''. */
type Draft = { role: Role | ''; scope: 'all' | 'one'; vessel: string; from: string; until: string }
const draftOf = (s: Scope | null): Draft =>
  s
    ? { role: s.role_code as Role, scope: s.vessel_id ? 'one' : 'all', vessel: s.vessel_id ?? '', from: '', until: toLocal(s.ends_at) }
    : { role: '', scope: 'all', vessel: '', from: '', until: '' }

/**
 * Add or change one role + vessel. Role is picked from cards with a one-line job description;
 * then "Semua kapal" / "Satu kapal" (Site Medic: one vessel only); the period is folded away because
 * the default (from now, no end) fits almost every case.
 */
function RoleEditor({ scope, busy, onSave, onCancel }: { scope: Scope | null; busy: boolean; onSave: (d: Draft) => void; onCancel: () => void }) {
  const id = useId()
  const vessels = useOptions('ref:@vessels')
  const [d, setD] = useState<Draft>(() => draftOf(scope))
  const [showPeriod, setShowPeriod] = useState(!!scope?.ends_at)
  const rule = d.role ? VESSEL_RULE[d.role] : 'either'
  const pick = rule === 'one' ? 'one' : d.scope
  const ready = d.role !== '' && (pick === 'all' || d.vessel !== '')
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const choice = 'flex cursor-pointer items-center gap-2 rounded-lg border border-input-line bg-white px-3 py-2 text-sm has-checked:border-primary has-checked:ring-1 has-checked:ring-primary has-disabled:cursor-not-allowed has-disabled:opacity-50'

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-primary/40 bg-[#F6FBF9] p-4">
      <fieldset>
        <legend className={label}>Role</legend>
        <div className="grid gap-2 @md:grid-cols-2">
          {ROLES.map((r) => (
            <label
              key={r}
              className="flex cursor-pointer gap-2.5 rounded-lg border border-input-line bg-white p-2.5 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-focus"
            >
              <input type="radio" name={`${id}-role`} value={r} checked={d.role === r} onChange={() => set({ role: r })} className="mt-0.5 size-4 accent-primary" />
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{ROLE_LABEL[r]}</span>
                <span className="block text-xs text-label">{ROLE_HELP[r]}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {d.role && (
        <fieldset aria-describedby={`${id}-scope-hint`}>
          <legend className={label}>Kapal</legend>
          <div className="flex flex-wrap gap-2">
            <label className={choice}>
              <input type="radio" name={`${id}-scope`} checked={pick === 'all'} disabled={rule === 'one'} onChange={() => set({ scope: 'all' })} className="size-4 accent-primary" />
              Semua kapal
            </label>
            <label className={choice}>
              <input type="radio" name={`${id}-scope`} checked={pick === 'one'} onChange={() => set({ scope: 'one' })} className="size-4 accent-primary" />
              Satu kapal
            </label>
          </div>
          {pick === 'one' && (
            <>
              <label htmlFor={`${id}-vessel`} className="sr-only">
                Pilih kapal
              </label>
              <select id={`${id}-vessel`} className={`${control} mt-2`} value={d.vessel} onChange={(e) => set({ vessel: e.target.value })} disabled={vessels.loading}>
                <option value="">Pilih kapal…</option>
                {vessels.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </>
          )}
          <p id={`${id}-scope-hint`} className="mt-1.5 text-xs text-label">
            {rule === 'one'
              ? 'Site Medic selalu terikat satu kapal: laporan dan kasusnya dibuat di kapal ini.'
              : pick === 'all'
                ? 'User melihat kasus, laporan, dan data dari semua kapal.'
                : 'User hanya melihat kasus, laporan, dan data kapal ini.'}
          </p>
        </fieldset>
      )}

      {showPeriod ? (
        <div className="grid gap-3 @md:grid-cols-2">
          <div>
            <label htmlFor={`${id}-from`} className={label}>
              Berlaku mulai
            </label>
            <input id={`${id}-from`} type="datetime-local" className={control} value={d.from} onChange={(e) => set({ from: e.target.value })} />
            <p className="mt-1 text-xs text-label">Kosong = sekarang</p>
          </div>
          <div>
            <label htmlFor={`${id}-until`} className={label}>
              Berlaku sampai
            </label>
            <input id={`${id}-until`} type="datetime-local" className={control} value={d.until} onChange={(e) => set({ until: e.target.value })} />
            <p className="mt-1 text-xs text-label">Kosong = tanpa batas</p>
          </div>
        </div>
      ) : (
        <p className="text-sm text-label">
          Berlaku mulai sekarang, tanpa batas.{' '}
          <button type="button" onClick={() => setShowPeriod(true)} className="font-semibold text-primary underline-offset-2 hover:underline">
            Atur masa berlaku
          </button>
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !ready} onClick={() => onSave({ ...d, scope: pick, vessel: pick === 'all' ? '' : d.vessel })} className={btnPrimary}>
          {scope ? 'Simpan role' : 'Tambah role'}
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className={btnGhost}>
          Batal
        </button>
      </div>
    </div>
  )
}

/** One call at a time from this panel: busy flag + last error. */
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
  return { busy, error, setError, run }
}

/**
 * "User Role" section under the user form: each role reads as one line ("Site Medic di [Kapal 1]")
 * with Ubah / Hapus. Ubah opens the editor in place; Hapus asks in place (no browser dialog).
 * Changing a role stops the old one and starts the new one in one step; history is kept by the API.
 */
export function UserRoles({ row, onChange }: { row: User; onChange: (u: User) => void }) {
  const { busy, error, setError, run } = useRun()
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const now = Date.now()
  const path = (scopeId: string) => ({ params: { path: { id: row.id, scope_id: scopeId } } })
  const body = (d: Draft): S['ScopeIn'] => ({ role_code: d.role as Role, vessel_id: d.scope === 'one' ? d.vessel : null, starts_at: toIso(d.from), ends_at: toIso(d.until) })
  const done = (u: User) => (onChange(u), setEditing(null), setRemoving(null))
  const open = (key: string | 'new') => (setError(null), setRemoving(null), setEditing(key))

  const save = (d: Draft) =>
    editing === 'new'
      ? run(() => unwrap(api.POST('/v1/users/{id}/scopes', { params: { path: { id: row.id } }, body: body(d) })), done)
      : run(() => unwrap(api.PUT('/v1/users/{id}/scopes/{scope_id}', { ...path(editing!), body: body(d) })), done)
  const remove = (scopeId: string) => run(() => unwrap(api.DELETE('/v1/users/{id}/scopes/{scope_id}', path(scopeId))), done)

  return (
    <section aria-labelledby="roles-title" className="flex flex-col gap-3 border-t border-soft-line pt-4">
      <div>
        <h3 id="roles-title" className="font-semibold">
          User Role
        </h3>
        <p className="text-xs text-label">Role dan kapal tempat user bekerja. Bila punya lebih dari satu, user memilih salah satu saat login.</p>
      </div>

      <ul className="flex flex-col gap-2">
        {row.scopes.map((s) => {
          const p = period(s, now)
          if (editing === s.id) {
            return (
              <li key={s.id}>
                <RoleEditor scope={s} busy={busy} onSave={save} onCancel={() => setEditing(null)} />
              </li>
            )
          }
          return (
            <li key={s.id} className="rounded-xl border border-soft-line bg-white">
              <div className="flex items-start gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm">
                    <b>{roleLabel(s.role_code)}</b> di <b>{where(s)}</b>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-label">
                    {p.future && <span className="rounded-full bg-sky-bg px-1.5 font-semibold text-sky-text">Belum berlaku</span>}
                    {p.text}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <button type="button" disabled={busy} onClick={() => open(s.id)} className={btnGhost} aria-label={`Ubah ${roleLabel(s.role_code)} di ${where(s)}`}>
                    Ubah
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => (setEditing(null), setRemoving(s.id))}
                    className={`${btnGhost} text-red-text`}
                    aria-label={`Hapus ${roleLabel(s.role_code)} di ${where(s)}`}
                  >
                    Hapus
                  </button>
                </div>
              </div>
              {removing === s.id && (
                <div role="alertdialog" aria-labelledby={`rm-${s.id}`} className="flex flex-col gap-2 border-t border-soft-line bg-red-bg/50 p-3">
                  <p id={`rm-${s.id}`} className="text-sm">
                    Hapus <b>{roleLabel(s.role_code)}</b> di <b>{where(s)}</b>? {row.full_name} tidak bisa lagi masuk sebagai role ini. Riwayat kasus tetap tersimpan.
                  </p>
                  <div className="flex gap-2">
                    <button type="button" disabled={busy} onClick={() => remove(s.id)} className={btnDanger}>
                      Ya, hapus
                    </button>
                    <button type="button" disabled={busy} onClick={() => setRemoving(null)} className={btnGhost}>
                      Batal
                    </button>
                  </div>
                </div>
              )}
            </li>
          )
        })}
        {row.scopes.length === 0 && editing !== 'new' && (
          <li className="rounded-xl border border-dashed border-input-line p-3 text-sm text-label">Belum ada role. User belum bisa login sampai diberi role.</li>
        )}
      </ul>

      {editing === 'new' ? (
        <RoleEditor scope={null} busy={busy} onSave={save} onCancel={() => setEditing(null)} />
      ) : (
        <div>
          <button type="button" disabled={busy} onClick={() => open('new')} className={btnGhost}>
            + Tambah role
          </button>
        </div>
      )}
      <ErrorNotice error={error} />
    </section>
  )
}
