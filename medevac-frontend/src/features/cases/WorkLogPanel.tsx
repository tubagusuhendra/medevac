import { useState, type FormEvent } from 'react'
import { DataTable } from '../../components/DataTable'
import { ErrorNotice } from '../../components/ErrorNotice'
import { roleLabel } from '../auth/labels'
import { useAddWorkLog, useWorkLogs, type WorkLogIn } from './api'
import { formatTime } from './labels'

type EntryType = WorkLogIn['entry_type']
export const WORK_LOG_LABEL: Record<EntryType, string> = {
  ASSESSMENT_UPDATE: 'Assessment Update',
  ALARM_CENTER_REVIEW: 'Alarm Center Review',
  ESCALATION: 'Escalation',
  CLINICAL_DECISION: 'Clinical Decision',
  EVACUATION_COORDINATION: 'Evacuation Coordination',
  HOSPITAL_HANDOVER: 'Hospital Handover',
  CLOSURE: 'Closure',
}

/** Medical Work Log (A17): table + "Tambahkan catatan work log…" + Add. `types` = choices offered. */
export function WorkLogPanel({ caseId, types, disabled }: { caseId: string; types: EntryType[]; disabled?: boolean }) {
  const logs = useWorkLogs(caseId)
  const add = useAddWorkLog()
  const [type, setType] = useState<EntryType>(types[0])
  const [notes, setNotes] = useState('')

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!notes.trim()) return
    add.mutate({ caseId, body: { entry_type: type, notes: notes.trim() } }, { onSuccess: () => setNotes('') })
  }

  return (
    <section aria-labelledby="wl-title" className="rounded-[14px] border border-card-line bg-white p-4">
      <h3 id="wl-title" className="mb-2 font-semibold">
        Medical Work Log
      </h3>
      <DataTable
        caption="Medical Work Log"
        rows={logs.data ?? []}
        rowKey={(r) => r.id}
        empty="Belum ada work log."
        columns={[
          { key: 't', header: 'Timestamp', cell: (r) => formatTime(r.event_at) },
          { key: 'u', header: 'User', cell: (r) => r.actor.full_name },
          { key: 'r', header: 'Role', cell: (r) => roleLabel(r.role_code) },
          { key: 'y', header: 'Type', cell: (r) => WORK_LOG_LABEL[r.entry_type] },
          { key: 'n', header: 'Notes', cell: (r) => r.notes },
        ]}
      />
      <form onSubmit={submit} className="mt-3 flex flex-wrap gap-2">
        {types.length > 1 && (
          <select aria-label="Tipe work log" value={type} onChange={(e) => setType(e.target.value as EntryType)} disabled={disabled} className="h-10 rounded-lg border border-input-line bg-white px-3 text-sm">
            {types.map((t) => (
              <option key={t} value={t}>
                {WORK_LOG_LABEL[t]}
              </option>
            ))}
          </select>
        )}
        <input
          aria-label="Catatan work log"
          placeholder="Tambahkan catatan work log…"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          disabled={disabled}
          className="h-10 min-w-0 flex-1 rounded-lg border border-input-line px-3 text-sm disabled:bg-input-disabled"
        />
        <button type="submit" disabled={disabled || add.isPending || !notes.trim()} className="h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50">
          Add
        </button>
      </form>
      <ErrorNotice error={add.error} />
    </section>
  )
}
