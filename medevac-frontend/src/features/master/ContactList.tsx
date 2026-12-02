import { useState } from 'react'
import { ErrorNotice } from '../../components/ErrorNotice'
import type { ContactInput, ContactRow } from './types'

const input = 'h-9 min-w-0 flex-1 rounded-md border border-line bg-white px-2.5 text-sm'

type Props = {
  rows: ContactRow[]
  withRole: boolean
  onAdd: (c: ContactInput) => Promise<unknown>
  onRemove: (id: string) => Promise<unknown>
  /** Contacts belong to a saved row; a new row must be saved first. */
  disabled: boolean
}

/** Official contacts of a row: list with remove, plus an inline add form. */
export function ContactList({ rows, withRole, onAdd, onRemove, disabled }: Props) {
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState<ContactInput>({ name: '', role: '', phone: '' })
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const valid = draft.name.trim() !== '' && draft.phone.trim().length >= 3

  async function run(fn: () => Promise<unknown>, after?: () => void) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      after?.()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="contacts-title">
      <h3 id="contacts-title" className="mb-1.5 text-xs font-semibold text-ink-soft">
        Kontak resmi
      </h3>
      {disabled && <p className="text-sm text-muted">Simpan dulu, lalu tambahkan kontak.</p>}
      {!disabled && (
        <>
          <ul className="flex flex-wrap gap-2 text-sm">
            {rows.map((c) => (
              <li key={c.id} className="flex items-center gap-2 rounded-md border border-line-soft px-2.5 py-1.5">
                <span>{[c.role, c.name, c.phone].filter(Boolean).join(' · ')}</span>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Hapus kontak ${c.name}`}
                  onClick={() => run(() => onRemove(c.id))}
                  className="text-muted hover:text-danger"
                >
                  Hapus
                </button>
              </li>
            ))}
            {rows.length === 0 && !adding && <li className="text-muted">Belum ada kontak.</li>}
          </ul>
          {adding ? (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="sr-only" htmlFor="c-name">Nama kontak</label>
              <input id="c-name" className={input} placeholder="Nama" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              {withRole && (
                <>
                  <label className="sr-only" htmlFor="c-role">Peran kontak</label>
                  <input id="c-role" className={input} placeholder="Peran, mis. IGD" value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value })} />
                </>
              )}
              <label className="sr-only" htmlFor="c-phone">Nomor kontak</label>
              <input id="c-phone" inputMode="tel" className={input} placeholder="Nomor telepon" value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
              <button
                type="button"
                disabled={!valid || busy}
                onClick={() => run(() => onAdd(draft), () => { setDraft({ name: '', role: '', phone: '' }); setAdding(false) })}
                className="h-9 rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover disabled:opacity-60"
              >
                Simpan kontak
              </button>
              <button type="button" onClick={() => setAdding(false)} className="h-9 px-2 text-sm text-muted hover:text-ink">
                Batal
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setAdding(true)} className="mt-2 h-9 text-sm font-semibold text-action hover:text-action-hover">
              + Tambah kontak
            </button>
          )}
          <div className="mt-2">
            <ErrorNotice error={error} />
          </div>
        </>
      )}
    </section>
  )
}
