/** Placeholder for device graphs (Contec HL7 not integrated yet): HANDOFF §1 "Grafik device = TODO". */
export function DeviceTodo({
  title,
  description = 'Grafik device (vital realtime, waveform EKG/PLETH/RESP, alarm) belum dibuat. Snapshot vital case tetap tampil di bawah.',
}: {
  title: string
  description?: string
}) {
  return (
    <div role="note" className="rounded-xl border-2 border-dashed border-todo-line bg-todo-bg px-4 py-3.5 text-[13px] text-todo-text">
      <b>TODO · {title}</b>
      <br />
      {description}
    </div>
  )
}
