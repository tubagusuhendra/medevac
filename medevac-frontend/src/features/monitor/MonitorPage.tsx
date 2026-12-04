import { DeviceTodo } from '../../components/DeviceTodo'

const KPI = ['Clinics', 'Beds', 'Patients', 'Live Vitals', 'Waveforms', 'Active Alarms', 'Unread Alerts', 'HL7 Logs']

/** `/monitor` (HANDOFF §6.5): empty KPI + device placeholder. Device ingest is out of scope here. */
export function MonitorPage() {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="font-display text-2xl font-bold">Patient Monitor</h1>
        <p className="text-xs text-label">Bed board dan live vitals menunggu integrasi Contec HL7.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {KPI.map((k) => (
          <div key={k} className="rounded-[14px] border border-card-line bg-white p-4">
            <p className="label-caps">{k}</p>
            <p className="mt-1 text-2xl font-bold">—</p>
          </div>
        ))}
      </div>
      <DeviceTodo title="Patient Monitor dashboard" description="Bed board, live bedside vitals, dan daftar alarm (Contec HL7) belum terhubung. Snapshot vital per kasus tetap diisi manual di Site Medic, Alarm Center dan Doctor." />
    </div>
  )
}
