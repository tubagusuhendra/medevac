import { z } from 'zod'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import type { FormValues, ResourceDef } from './types'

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

export const gatewayVessels: ResourceDef<GatewayVesselRow> = {
  slug: 'gateway-vessels',
  menu: 'IP kapal',
  noun: 'kapal',
  searchPlaceholder: 'Cari kode, nama, atau IP',
  canCreate: false,
  statusLabels: ['Aktif di gateway', 'Belum/nonaktif'],
  columns: [
    { label: 'Kode', cell: (r) => r.code },
    { label: 'Nama', cell: (r) => r.name },
    { label: 'IP publik', cell: (r) => (r.ips.length ? r.ips.join(', ') : '–') },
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

export const measureCodes: ResourceDef<CodeMapRow> = {
  slug: 'measure-codes',
  menu: 'Kode parameter',
  noun: 'kode',
  searchPlaceholder: 'Cari kode Contec atau kode ukur',
  statusLabels: ['Dipetakan', 'Belum dipetakan'],
  columns: [
    { label: 'Kode Contec (OBX-3)', cell: (r) => r.source_code },
    { label: 'Kode ukur MEDSA', cell: (r) => r.measure_code },
    { label: 'Satuan', cell: (r) => r.unit },
  ],
  fields: [
    { name: 'source_code', label: 'Kode Contec (OBX-3)', kind: 'text', immutable: true, hint: 'Dari dokumen HL7 resmi Contec, atau dari kolom "Kode tak dikenal" di Tinjauan' },
    { name: 'measure_code', label: 'Kode ukur MEDSA', kind: 'select', options: 'ref:MEASURE' },
    { name: 'unit', label: 'Satuan', kind: 'text', hint: 'Harus sama dengan OBX-6 dari monitor, mis. /min, %, mmHg, Cel' },
  ],
  schema: z.object({
    source_code: z.string().trim().min(1, 'Isi kode Contec').max(40),
    measure_code: z.string().min(1, 'Pilih kode ukur'),
    unit: z.string().trim().min(1, 'Isi satuan').max(40),
  }),
  empty: { source_code: '', measure_code: '', unit: '' },
  toForm: (r) => ({ source_code: r.source_code, measure_code: r.measure_code, unit: r.unit }),
  rowKey: (r) => r.source_code,
  code: (r) => r.source_code,
  isActive: () => true,
  searchText: (r) => `${r.source_code} ${r.measure_code} ${r.unit}`,
  adapter: {
    list: () => unwrap(api.GET('/v1/gateway/measure-codes')),
    create: (v) => putCode(str(v, 'source_code'), v),
    update: (r, v) => putCode(r.source_code, v),
  },
}

const putCode = (code: string, v: FormValues) =>
  unwrap(api.PUT('/v1/gateway/measure-codes/{source_code}', { params: { path: { source_code: code } }, body: { measure_code: str(v, 'measure_code'), unit: str(v, 'unit') } }))
