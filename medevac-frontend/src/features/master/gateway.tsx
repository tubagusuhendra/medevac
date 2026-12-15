import { useState } from 'react'
import { z } from 'zod'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { confirm } from '../../lib/confirm'
import { pushToast } from '../../lib/toast'
import { useMasterList, useMasterWrites, useOptions } from './api'
import type { ExtraProps, FormValues, ResourceDef } from './types'

/** Admin "Integrasi perangkat" (docs/specs/GATEWAY_CONTEC.md A3, A4): which vessel IPs and monitors
 * the Contec gateway accepts, and how Contec parameter codes map to measure codes. */

type S = components['schemas']
export type GatewayVesselRow = S['GatewayVesselOut']
export type GatewayDeviceRow = S['GatewayDeviceOut']
export type CodeMapRow = S['CodeMapOut']

const STATUS = [
  { value: 'ACTIVE', label: 'Aktif' },
  { value: 'INACTIVE', label: 'Nonaktif' },
]
const str = (v: FormValues, k: string) => String(v[k] ?? '').trim()
const ipList = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean)
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/

/** Monitors placed on this vessel, each with its own gateway switch: one panel sets up a whole ship. */
function VesselMonitors({ row }: ExtraProps<GatewayVesselRow>) {
  const list = useMasterList(gatewayDevices)
  const writes = useMasterWrites(gatewayDevices)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const mine = (list.data ?? []).filter((d) => d.vessel_id === row.vessel_id)
  const save = async (d: GatewayDeviceRow, status: string, max: number) => {
    setBusy(d.device_id)
    setError(null)
    try {
      await writes.update.mutateAsync({ row: d, v: { status, max_msg_per_min: String(max) } })
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }
  return (
    <section aria-labelledby="gw-mon-title" className="flex flex-col gap-3 border-t border-soft-line pt-4">
      <h3 id="gw-mon-title" className="font-semibold">
        Monitor di kapal ini
      </h3>
      <p className="text-xs text-label">
        Gateway menerima kiriman bila kapal aktif <b>dan</b> monitornya diizinkan. Tersimpan langsung saat diubah. Pasang/lepas monitor di Master data → Perangkat.
      </p>
      {row.status !== 'ACTIVE' && mine.some((d) => d.status === 'ACTIVE') && (
        <p role="note" className="rounded-lg bg-amber-bg px-3 py-2 text-sm text-amber-text">
          Kapal belum aktif di gateway, jadi monitor di bawah belum bisa mengirim. Aktifkan kapal lalu simpan.
        </p>
      )}
      {list.isPending && <p className="text-sm text-muted">Memuat monitor…</p>}
      {!list.isPending && mine.length === 0 && <p className="text-sm text-muted">Belum ada monitor terpasang di kapal ini.</p>}
      <ul className="flex flex-col divide-y divide-soft-line">
        {mine.map((d) => (
          <MonitorRow key={d.device_id} d={d} busy={busy === d.device_id} onSave={(st, max) => save(d, st, max)} />
        ))}
      </ul>
      <ErrorNotice error={error} />
    </section>
  )
}

function MonitorRow({ d, busy, onSave }: { d: GatewayDeviceRow; busy: boolean; onSave: (status: string, max: number) => void }) {
  const on = d.status === 'ACTIVE'
  const saved = d.max_msg_per_min ?? 120
  const [max, setMax] = useState(String(saved))
  const n = Number(max)
  const valid = /^\d+$/.test(max) && n >= 1 && n <= 600
  const id = `gw-mon-${d.device_id}`
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
      <label htmlFor={id} className="flex min-w-0 flex-1 basis-48 cursor-pointer items-center gap-3">
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="size-4 shrink-0"
          checked={on}
          disabled={busy || !valid}
          onChange={(e) => onSave(e.target.checked ? 'ACTIVE' : 'INACTIVE', valid ? n : saved)}
        />
        <span className="min-w-0">
          <span className="block font-mono text-[13px] font-semibold">{d.external_id}</span>
          <span className="block text-xs text-label">
            {d.model} · {on ? 'Boleh mengirim' : d.status ? 'Diblokir' : 'Belum diizinkan'}
          </span>
        </span>
      </label>
      <label className="flex items-center gap-2 text-xs text-label">
        Batas/menit
        <input
          type="text"
          inputMode="numeric"
          aria-label={`Batas pesan per menit ${d.external_id}`}
          aria-invalid={!valid || undefined}
          className="h-8 w-16 rounded-lg border border-input-line bg-white px-2 text-sm aria-invalid:border-danger"
          value={max}
          disabled={busy}
          onChange={(e) => setMax(e.target.value)}
          onBlur={() => valid && n !== saved && d.status && onSave(d.status, n)}
        />
      </label>
    </li>
  )
}

export const gatewayVessels: ResourceDef<GatewayVesselRow> = {
  slug: 'gateway-vessels',
  menu: 'Kapal & monitor',
  noun: 'kapal',
  searchPlaceholder: 'Cari kode, nama, atau IP',
  canCreate: false,
  statusLabels: ['Aktif di gateway', 'Belum/nonaktif'],
  columns: [
    { label: 'Kode', cell: (r) => r.code },
    { label: 'Nama', cell: (r) => r.name },
    { label: 'IP publik', cell: (r) => (r.ips.length ? r.ips.join(', ') : '–') },
    { label: 'Monitor diizinkan', cell: (r) => <MonitorCount vesselId={r.vessel_id} /> },
    { label: 'Zona waktu monitor', cell: (r) => r.timezone },
  ],
  fields: [
    { name: 'code', label: 'Kapal', kind: 'text', immutable: true },
    { name: 'ips', label: 'IP publik statis', kind: 'text', hint: 'Dari penyedia satelit; beberapa IP dipisah koma. Kapal aktif minimal satu IP.' },
    { name: 'status', label: 'Status di gateway', kind: 'select', options: STATUS },
  ],
  schema: z
    .object({
      code: z.string(),
      ips: z.string().refine((s) => ipList(s).every((ip) => IPV4.test(ip) || ip.includes(':')), 'Ada IP yang tidak valid'),
      status: z.string().min(1, 'Pilih status'),
    })
    .refine((v) => v.status !== 'ACTIVE' || ipList(v.ips).length > 0, { path: ['ips'], message: 'Kapal aktif butuh minimal satu IP' }),
  empty: { code: '', ips: '', status: 'ACTIVE' },
  toForm: (r) => ({ code: `${r.code} · ${r.name}`, ips: r.ips.join(', '), status: r.status ?? 'ACTIVE' }),
  rowKey: (r) => r.vessel_id,
  code: (r) => r.code,
  isActive: (r) => r.status === 'ACTIVE',
  searchText: (r) => `${r.code} ${r.name} ${r.ips.join(' ')}`,
  Extra: VesselMonitors,
  adapter: {
    list: () => unwrap(api.GET('/v1/gateway/vessels')),
    create: () => Promise.reject(new Error('Kapal ditambah di Master data → Kapal')),
    update: (r, v) =>
      unwrap(
        api.PUT('/v1/gateway/vessels/{vessel_id}', {
          params: { path: { vessel_id: r.vessel_id } },
          body: { status: str(v, 'status') as 'ACTIVE' | 'INACTIVE', ips: ipList(str(v, 'ips')) },
        }),
      ),
  },
}

function MonitorCount({ vesselId }: { vesselId: string }) {
  const mine = (useMasterList(gatewayDevices).data ?? []).filter((d) => d.vessel_id === vesselId)
  return mine.length ? `${mine.filter((d) => d.status === 'ACTIVE').length} dari ${mine.length}` : '–'
}

/** Adapter for monitor rows; edited inside the vessel panel (VesselMonitors), not on its own tab. */
export const gatewayDevices: ResourceDef<GatewayDeviceRow> = {
  slug: 'gateway-devices',
  menu: 'Monitor',
  noun: 'monitor',
  searchPlaceholder: 'Cari ID monitor atau kapal',
  canCreate: false,
  statusLabels: ['Boleh mengirim', 'Belum/diblokir'],
  columns: [
    { label: 'ID monitor (MSH-4)', cell: (r) => r.external_id },
    { label: 'Model', cell: (r) => r.model },
    { label: 'Kapal sekarang', cell: (r) => r.vessel_name ?? 'Tidak terpasang' },
    { label: 'Batas/menit', cell: (r) => r.max_msg_per_min ?? '–' },
  ],
  fields: [
    { name: 'external_id', label: 'ID monitor', kind: 'text', immutable: true, hint: 'Harus sama persis dengan MSH-4 yang dikirim monitor. Kapal diatur di Master data → Perangkat.' },
    { name: 'status', label: 'Status di gateway', kind: 'select', options: STATUS },
    { name: 'max_msg_per_min', label: 'Batas pesan per menit', kind: 'text', inputMode: 'numeric' },
  ],
  schema: z.object({
    external_id: z.string(),
    status: z.string().min(1, 'Pilih status'),
    max_msg_per_min: z.string().trim().regex(/^\d+$/, 'Angka bulat').refine((s) => Number(s) >= 1 && Number(s) <= 600, '1 sampai 600'),
  }),
  empty: { external_id: '', status: 'ACTIVE', max_msg_per_min: '120' },
  toForm: (r) => ({ external_id: r.external_id, status: r.status ?? 'ACTIVE', max_msg_per_min: String(r.max_msg_per_min ?? 120) }),
  rowKey: (r) => r.device_id,
  code: (r) => r.external_id,
  isActive: (r) => r.status === 'ACTIVE',
  searchText: (r) => `${r.external_id} ${r.model} ${r.vessel_name ?? ''}`,
  adapter: {
    list: () => unwrap(api.GET('/v1/gateway/devices')),
    create: () => Promise.reject(new Error('Monitor ditambah di Master data → Perangkat')),
    update: (r, v) =>
      unwrap(
        api.PUT('/v1/gateway/devices/{device_id}', {
          params: { path: { device_id: r.device_id } },
          body: { status: str(v, 'status') as 'ACTIVE' | 'INACTIVE', max_msg_per_min: Number(str(v, 'max_msg_per_min')) },
        }),
      ),
  },
}

/** MEDSA measure as the dropdown shows it ("Nadi (x/mnt)") with the stored code, so list and form match. */
function MeasureLabel({ code }: { code: string }) {
  const label = useOptions('ref:MEASURE').options.find((o) => o.value === code)?.label
  return (
    <>
      {label ?? code}
      {label && <span className="ml-1.5 font-mono text-xs text-label">{code}</span>}
    </>
  )
}

/** Likely MEDSA measure for the name a monitor sends in OBX-3.2. Only unambiguous names; else ''.
 * ponytail: guessed from common Contec/HL7 labels (only `HR` seen in a real capture); the admin
 * still confirms. Replace with the vendor code list (spec open question 3) when it arrives. */
export function suggestMeasure(name: string): string {
  const n = name.trim().toUpperCase().replace(/[\s_-]+/g, '')
  if (/^(HR|HEARTRATE|ECGHR)$/.test(n)) return 'HR'
  if (/^SPO2$/.test(n)) return 'SPO2'
  if (/^(RR|RESP|RESPRATE|AWRR)$/.test(n)) return 'RR'
  if (/^(TEMP|TEMP1|T1)$/.test(n)) return 'TEMP'
  if (/^(NIBPS|NIBPSYS|NBPS|SYS)$/.test(n)) return 'BP_SYS'
  if (/^(NIBPD|NIBPDIA|NBPD|DIA)$/.test(n)) return 'BP_DIA'
  return ''
}

/** Delete a wrong mapping: the code becomes "tak dikenal" again for the next messages. */
async function deleteCode(row: CodeMapRow): Promise<boolean> {
  const ok = await confirm({
    title: `Hapus pemetaan kode ${row.source_code}?`,
    message: 'Kiriman berikutnya tidak lagi menyimpan nilai kode ini; data yang sudah tersimpan tidak berubah.',
    confirmLabel: 'Hapus pemetaan',
    danger: true,
  })
  if (ok) await unwrap(api.DELETE('/v1/gateway/measure-codes/{source_code}', { params: { path: { source_code: row.source_code } } }))
  return ok
}

function RemoveCode({ row, onRemoved }: ExtraProps<CodeMapRow>) {
  const [error, setError] = useState<unknown>(null)
  return (
    <section className="flex flex-col gap-2 border-t border-soft-line pt-4">
      <button
        type="button"
        onClick={() => deleteCode(row).then((ok) => ok && onRemoved(), setError)}
        className="h-9 self-start rounded-lg border border-input-line bg-white px-3 text-sm font-semibold text-danger hover:border-danger"
      >
        Hapus pemetaan
      </button>
      <ErrorNotice error={error} />
    </section>
  )
}

export const measureCodes: ResourceDef<CodeMapRow> = {
  slug: 'measure-codes',
  menu: 'Kode parameter',
  noun: 'kode',
  searchPlaceholder: 'Cari kode Contec atau parameter',
  statusLabels: ['Dipetakan', 'Belum dipetakan'],
  columns: [
    { label: 'Kode Contec (OBX-3)', cell: (r) => r.source_code },
    { label: 'Parameter MEDSA', cell: (r) => <MeasureLabel code={r.measure_code} /> },
    { label: 'Satuan', cell: (r) => r.unit },
  ],
  fields: [
    { name: 'source_code', label: 'Kode Contec (OBX-3)', kind: 'text', immutable: true, hint: 'Dari dokumen HL7 resmi Contec, atau dari kolom "Kode tak dikenal" di Log kiriman monitor' },
    {
      name: 'measure_code',
      label: 'Parameter MEDSA',
      kind: 'select',
      options: 'ref:MEASURE',
      hint: 'Pilih yang artinya sama dengan nama dari monitor. Tidak ada yang cocok (mis. ST-1, PVCs)? Jangan dipetakan; kode itu hanya tetap tercatat di Log kiriman monitor.',
    },
    { name: 'unit', label: 'Satuan', kind: 'text', hint: 'Harus sama dengan OBX-6 dari monitor, mis. /min, %, mmHg, Cel' },
  ],
  schema: z.object({
    source_code: z.string().trim().min(1, 'Isi kode Contec').max(40),
    measure_code: z.string().min(1, 'Pilih parameter MEDSA'),
    unit: z.string().trim().min(1, 'Isi satuan').max(40),
  }),
  empty: { source_code: '', measure_code: '', unit: '' },
  toForm: (r) => ({ source_code: r.source_code, measure_code: r.measure_code, unit: r.unit }),
  rowKey: (r) => r.source_code,
  code: (r) => r.source_code,
  isActive: () => true,
  searchText: (r) => `${r.source_code} ${r.measure_code} ${r.unit}`,
  Extra: RemoveCode,
  rowActions: (r, done) => [{ label: 'Hapus pemetaan', onSelect: () => void deleteCode(r).then((ok) => ok && done(), (e) => pushToast(e instanceof Error ? e.message : 'Gagal menghapus pemetaan')) }],
  adapter: {
    list: () => unwrap(api.GET('/v1/gateway/measure-codes')),
    create: (v) => putCode(str(v, 'source_code'), v),
    update: (r, v) => putCode(r.source_code, v),
  },
}

const putCode = (code: string, v: FormValues) =>
  unwrap(api.PUT('/v1/gateway/measure-codes/{source_code}', { params: { path: { source_code: code } }, body: { measure_code: str(v, 'measure_code'), unit: str(v, 'unit') } }))
