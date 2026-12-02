import { z } from 'zod'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { RefLabels } from './RefLabels'
import type { Adapter, FormValues, ResourceDef } from './types'

type S = components['schemas']
export type Facility = S['FacilityOut']
export type Vessel = S['VesselDetailOut']
export type Operator = S['OperatorOut']
export type Asset = S['AssetOut']
export type RefCode = S['RefCodeMasterOut']

const str = (v: FormValues, k: string) => String(v[k] ?? '').trim()
const opt = (v: FormValues, k: string) => str(v, k) || null
const bool = (v: FormValues, k: string) => v[k] === true
const list = (v: FormValues, k: string) => (Array.isArray(v[k]) ? (v[k] as string[]) : [])
const num = (v: FormValues, k: string) => (str(v, k) === '' ? null : Number(str(v, k)))

const required = (msg: string) => z.string().trim().min(1, msg)
const maxText = (n = 200) => z.string().trim().max(n, `Maksimal ${n} karakter`)
const decimal = (name: string, lo: number, hi: number) =>
  z.string().trim().refine((s) => s === '' || (Number.isFinite(Number(s)) && Number(s) >= lo && Number(s) <= hi), `${name} harus ${lo} sampai ${hi}`)
const codeRule = z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/, 'Huruf, angka, - atau _ (2–40 karakter)')

// ---------------------------------------------------------------- RS rujukan

const facilityBody = (v: FormValues): S['FacilityIn'] => ({
  name: str(v, 'name'),
  facility_type: str(v, 'facility_type'),
  city: str(v, 'city'),
  address: opt(v, 'address'),
  lat: opt(v, 'lat'),
  lon: opt(v, 'lon'),
  phone: opt(v, 'phone'),
  emergency_phone: opt(v, 'emergency_phone'),
  email: opt(v, 'email'),
  has_emergency: bool(v, 'has_emergency'),
  has_helipad: bool(v, 'has_helipad'),
  capabilities: list(v, 'capabilities'),
  active: bool(v, 'active'),
})

const facilityAdapter: Adapter<Facility> = {
  list: () => unwrap(api.GET('/v1/referral-facilities')),
  create: (v) => unwrap(api.POST('/v1/referral-facilities', { body: { ...facilityBody(v), code: str(v, 'code') } })),
  update: (r, v) => unwrap(api.PUT('/v1/referral-facilities/{id}', { params: { path: { id: r.id } }, body: facilityBody(v) })),
  addContact: (r, c) =>
    unwrap(api.POST('/v1/referral-facilities/{id}/contacts', { params: { path: { id: r.id } }, body: { name: c.name, role: c.role || null, phone: c.phone } })),
  removeContact: (r, id) =>
    unwrap(api.DELETE('/v1/referral-facilities/{id}/contacts/{contact_id}', { params: { path: { id: r.id, contact_id: id } } })),
}

export const facilities: ResourceDef<Facility> = {
  slug: 'referral-facilities',
  menu: 'RS rujukan',
  noun: 'RS',
  searchPlaceholder: 'Cari kode, nama, atau kota',
  columns: [
    { label: 'Kode', cell: (r) => r.code },
    { label: 'Nama', cell: (r) => r.name },
    { label: 'Kota', cell: (r) => r.city },
    { label: 'Kemampuan', cell: (r) => <RefLabels group="FACILITY_CAPABILITY" codes={r.capabilities} /> },
    { label: 'Helipad', cell: (r) => (r.has_helipad ? 'Ya' : 'Tidak') },
  ],
  fields: [
    { name: 'code', label: 'Kode', kind: 'text', immutable: true, hint: 'Contoh RS-BPN-002; tidak bisa diubah' },
    { name: 'name', label: 'Nama', kind: 'text' },
    { name: 'facility_type', label: 'Jenis / kelas', kind: 'select', options: 'ref:FACILITY_TYPE' },
    { name: 'city', label: 'Kota', kind: 'text' },
    { name: 'lat', label: 'Latitude', kind: 'text', inputMode: 'decimal', hint: '-90 sampai 90' },
    { name: 'lon', label: 'Longitude', kind: 'text', inputMode: 'decimal', hint: '-180 sampai 180' },
    { name: 'emergency_phone', label: 'Telepon IGD', kind: 'text', inputMode: 'tel', autoComplete: 'off' },
    { name: 'phone', label: 'Telepon utama', kind: 'text', inputMode: 'tel', autoComplete: 'off' },
    { name: 'email', label: 'Email', kind: 'text', inputMode: 'email', autoComplete: 'off' },
    { name: 'address', label: 'Alamat', kind: 'text' },
    { name: 'capabilities', label: 'Kemampuan layanan', kind: 'checks', options: 'ref:FACILITY_CAPABILITY' },
    { name: 'has_emergency', label: 'Punya IGD', kind: 'checkbox' },
    { name: 'has_helipad', label: 'Punya helipad', kind: 'checkbox' },
    { name: 'active', label: 'Aktif, tampil sebagai pilihan tujuan medevac', kind: 'checkbox' },
  ],
  schema: z.object({
    code: z.string().trim().refine((s) => s === '' || codeRule.safeParse(s).success, 'Huruf, angka, - atau _ (2–40 karakter)'),
    name: required('Isi nama RS').pipe(maxText()),
    facility_type: required('Pilih jenis RS'),
    city: required('Isi kota').pipe(maxText()),
    lat: decimal('Latitude', -90, 90),
    lon: decimal('Longitude', -180, 180),
    emergency_phone: maxText(40),
    phone: maxText(40),
    email: z.string().trim().max(200).refine((s) => s === '' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s), 'Format email tidak valid'),
    address: maxText(),
    capabilities: z.array(z.string()),
    has_emergency: z.boolean(),
    has_helipad: z.boolean(),
    active: z.boolean(),
  }).refine((v) => (v.lat === '') === (v.lon === ''), { path: ['lat'], message: 'Isi latitude dan longitude bersamaan' }),
  empty: {
    code: '', name: '', facility_type: '', city: '', lat: '', lon: '', emergency_phone: '', phone: '', email: '',
    address: '', capabilities: [], has_emergency: true, has_helipad: false, active: true,
  },
  toForm: (r) => ({
    code: r.code, name: r.name, facility_type: r.facility_type, city: r.city,
    lat: r.lat == null ? '' : String(r.lat), lon: r.lon == null ? '' : String(r.lon),
    emergency_phone: r.emergency_phone ?? '', phone: r.phone ?? '', email: r.email ?? '', address: r.address ?? '',
    capabilities: r.capabilities, has_emergency: r.has_emergency, has_helipad: r.has_helipad, active: r.active,
  }),
  rowKey: (r) => r.id,
  code: (r) => r.code,
  isActive: (r) => r.active,
  searchText: (r) => `${r.code} ${r.name} ${r.city}`,
  contacts: { list: (r) => r.contacts, withRole: true },
  adapter: facilityAdapter,
}

// ---------------------------------------------------------------- Kapal

const TZ = [
  { value: 'Asia/Jakarta', label: 'WIB (Asia/Jakarta)' },
  { value: 'Asia/Makassar', label: 'WITA (Asia/Makassar)' },
  { value: 'Asia/Jayapura', label: 'WIT (Asia/Jayapura)' },
]
const vesselBody = (v: FormValues): S['VesselIn'] => ({
  name: str(v, 'name'),
  timezone: str(v, 'timezone') as S['VesselIn']['timezone'],
  active: bool(v, 'active'),
})

export const vessels: ResourceDef<Vessel> = {
  slug: 'vessels',
  menu: 'Kapal dan kontak',
  noun: 'kapal',
  searchPlaceholder: 'Cari kode atau nama kapal',
  columns: [
    { label: 'Kode', cell: (r) => r.code },
    { label: 'Nama', cell: (r) => r.name },
    { label: 'Zona waktu', cell: (r) => TZ.find((t) => t.value === r.timezone)?.label ?? r.timezone },
    { label: 'Nomor kontak', cell: (r) => r.contacts.length },
  ],
  fields: [
    { name: 'code', label: 'Kode', kind: 'text', immutable: true, hint: 'Contoh VSL-006; tidak bisa diubah' },
    { name: 'name', label: 'Nama', kind: 'text' },
    { name: 'timezone', label: 'Zona waktu', kind: 'select', options: TZ },
    { name: 'active', label: 'Aktif', kind: 'checkbox' },
  ],
  schema: z.object({
    code: z.string().trim().refine((s) => s === '' || codeRule.safeParse(s).success, 'Huruf, angka, - atau _ (2–40 karakter)'),
    name: required('Isi nama kapal').pipe(maxText()),
    timezone: required('Pilih zona waktu'),
    active: z.boolean(),
  }),
  empty: { code: '', name: '', timezone: 'Asia/Jakarta', active: true },
  toForm: (r) => ({ code: r.code, name: r.name, timezone: r.timezone, active: r.active }),
  rowKey: (r) => r.id,
  code: (r) => r.code,
  isActive: (r) => r.active,
  searchText: (r) => `${r.code} ${r.name}`,
  contacts: { list: (r) => r.contacts, withRole: false },
  adapter: {
    list: () => unwrap(api.GET('/v1/vessels', { params: { query: { status: 'all' } } })),
    create: (v) => unwrap(api.POST('/v1/vessels', { body: { ...vesselBody(v), code: str(v, 'code') } })),
    update: (r, v) => unwrap(api.PUT('/v1/vessels/{id}', { params: { path: { id: r.id } }, body: vesselBody(v) })),
    addContact: (r, c) => unwrap(api.POST('/v1/vessels/{id}/contacts', { params: { path: { id: r.id } }, body: { label: c.name, phone: c.phone } })),
    removeContact: (r, id) => unwrap(api.DELETE('/v1/vessels/{id}/contacts/{contact_id}', { params: { path: { id: r.id, contact_id: id } } })),
  },
}

// ---------------------------------------------------------------- Operator aset

export const operators: ResourceDef<Operator> = {
  slug: 'asset-operators',
  menu: 'Operator aset',
  noun: 'operator',
  searchPlaceholder: 'Cari kode atau nama operator',
  columns: [
    { label: 'Kode', cell: (r) => r.code },
    { label: 'Nama', cell: (r) => r.name },
    { label: 'Kontak', cell: (r) => r.contacts.length },
  ],
  fields: [
    { name: 'code', label: 'Kode', kind: 'text', immutable: true, hint: 'Contoh OPR-002; tidak bisa diubah' },
    { name: 'name', label: 'Nama', kind: 'text' },
    { name: 'active', label: 'Aktif', kind: 'checkbox' },
  ],
  schema: z.object({
    code: z.string().trim().refine((s) => s === '' || codeRule.safeParse(s).success, 'Huruf, angka, - atau _ (2–40 karakter)'),
    name: required('Isi nama operator').pipe(maxText()),
    active: z.boolean(),
  }),
  empty: { code: '', name: '', active: true },
  toForm: (r) => ({ code: r.code, name: r.name, active: r.active }),
  rowKey: (r) => r.id,
  code: (r) => r.code,
  isActive: (r) => r.active,
  searchText: (r) => `${r.code} ${r.name}`,
  contacts: { list: (r) => r.contacts, withRole: true },
  adapter: {
    list: () => unwrap(api.GET('/v1/asset-operators')),
    create: (v) => unwrap(api.POST('/v1/asset-operators', { body: { code: str(v, 'code'), name: str(v, 'name'), active: bool(v, 'active') } })),
    update: (r, v) => unwrap(api.PUT('/v1/asset-operators/{id}', { params: { path: { id: r.id } }, body: { name: str(v, 'name'), active: bool(v, 'active') } })),
    addContact: (r, c) =>
      unwrap(api.POST('/v1/asset-operators/{id}/contacts', { params: { path: { id: r.id } }, body: { name: c.name, role: c.role || null, phone: c.phone } })),
    removeContact: (r, id) =>
      unwrap(api.DELETE('/v1/asset-operators/{id}/contacts/{contact_id}', { params: { path: { id: r.id, contact_id: id } } })),
  },
}

// ---------------------------------------------------------------- Aset evakuasi

const MODE = [
  { value: 'HELICOPTER', label: 'Helikopter' },
  { value: 'BOAT', label: 'Kapal / boat' },
  { value: 'AMBULANCE', label: 'Ambulans' },
]
const LEVEL = [
  { value: '', label: 'Tidak ditentukan' },
  { value: 'BLS', label: 'BLS' },
  { value: 'ALS', label: 'ALS' },
]
const assetBody = (v: FormValues): S['AssetIn'] => ({
  operator_id: str(v, 'operator_id'),
  mode: str(v, 'mode') as S['AssetIn']['mode'],
  home_base: opt(v, 'home_base'),
  medical_level: (opt(v, 'medical_level') as S['AssetIn']['medical_level']) ?? null,
  capacity: num(v, 'capacity'),
  range_nm: opt(v, 'range_nm'),
  night_capable: bool(v, 'night_capable'),
  active: bool(v, 'active'),
})

export const assets: ResourceDef<Asset> = {
  slug: 'transport-assets',
  menu: 'Aset evakuasi',
  noun: 'aset',
  searchPlaceholder: 'Cari registrasi atau pangkalan',
  columns: [
    { label: 'Registrasi', cell: (r) => r.registration },
    { label: 'Operator', cell: (r) => r.operator_name },
    { label: 'Jenis', cell: (r) => MODE.find((m) => m.value === r.mode)?.label ?? r.mode },
    { label: 'Level medis', cell: (r) => r.medical_level ?? '–' },
    { label: 'Malam', cell: (r) => (r.night_capable ? 'Ya' : 'Tidak') },
  ],
  fields: [
    { name: 'registration', label: 'Registrasi', kind: 'text', immutable: true, hint: 'Contoh PK-XXX1; tidak bisa diubah' },
    { name: 'operator_id', label: 'Operator', kind: 'select', options: 'ref:@operators' },
    { name: 'mode', label: 'Jenis', kind: 'select', options: MODE },
    { name: 'medical_level', label: 'Level medis', kind: 'select', options: LEVEL },
    { name: 'home_base', label: 'Pangkalan', kind: 'text' },
    { name: 'capacity', label: 'Kapasitas (orang)', kind: 'text', inputMode: 'numeric' },
    { name: 'range_nm', label: 'Jangkauan (NM)', kind: 'text', inputMode: 'decimal' },
    { name: 'night_capable', label: 'Bisa beroperasi malam', kind: 'checkbox' },
    { name: 'active', label: 'Aktif', kind: 'checkbox' },
  ],
  schema: z.object({
    registration: z.string().trim().refine((s) => s === '' || codeRule.safeParse(s).success, 'Huruf, angka, - atau _ (2–40 karakter)'),
    operator_id: required('Pilih operator'),
    mode: required('Pilih jenis aset'),
    medical_level: z.string(),
    home_base: maxText(),
    capacity: z.string().trim().refine((s) => s === '' || (/^\d+$/.test(s) && +s >= 1 && +s <= 100), 'Bilangan bulat 1–100'),
    range_nm: z.string().trim().refine((s) => s === '' || (Number.isFinite(+s) && +s > 0), 'Harus lebih dari 0'),
    night_capable: z.boolean(),
    active: z.boolean(),
  }),
  empty: { registration: '', operator_id: '', mode: '', medical_level: '', home_base: '', capacity: '', range_nm: '', night_capable: false, active: true },
  toForm: (r) => ({
    registration: r.registration, operator_id: r.operator_id, mode: r.mode, medical_level: r.medical_level ?? '',
    home_base: r.home_base ?? '', capacity: r.capacity == null ? '' : String(r.capacity),
    range_nm: r.range_nm == null ? '' : String(r.range_nm), night_capable: r.night_capable, active: r.active,
  }),
  rowKey: (r) => r.id,
  code: (r) => r.registration,
  isActive: (r) => r.active,
  searchText: (r) => `${r.registration} ${r.operator_name} ${r.home_base ?? ''}`,
  adapter: {
    list: () => unwrap(api.GET('/v1/transport-assets')),
    create: (v) => unwrap(api.POST('/v1/transport-assets', { body: { ...assetBody(v), registration: str(v, 'registration') } })),
    update: (r, v) => unwrap(api.PUT('/v1/transport-assets/{id}', { params: { path: { id: r.id } }, body: assetBody(v) })),
  },
}

// ---------------------------------------------------------------- Kode operasional

/** ref_codes has a composite key (group + code), so the row id is `group/code`. */
export type RefCodeRow = RefCode & { id: string }
const refRow = (r: RefCode): RefCodeRow => ({ ...r, id: `${r.code_group}/${r.code}` })

export const refCodes: ResourceDef<RefCodeRow> = {
  slug: 'ref-codes',
  menu: 'Kode operasional',
  noun: 'kode',
  searchPlaceholder: 'Cari grup, kode, atau label',
  columns: [
    { label: 'Grup', cell: (r) => r.code_group },
    { label: 'Kode', cell: (r) => r.code },
    { label: 'Label', cell: (r) => r.label },
    { label: 'Urutan', cell: (r) => r.sort_order },
  ],
  fields: [
    { name: 'code_group', label: 'Grup', kind: 'text', immutable: true, hint: 'Contoh PRIORITY; tidak bisa diubah' },
    { name: 'code', label: 'Kode', kind: 'text', immutable: true, hint: 'Contoh RED; tidak bisa diubah' },
    { name: 'label', label: 'Label tampilan', kind: 'text' },
    { name: 'sort_order', label: 'Urutan', kind: 'text', inputMode: 'numeric' },
    { name: 'active', label: 'Aktif', kind: 'checkbox' },
  ],
  schema: z.object({
    code_group: z.string().trim().refine((s) => s === '' || codeRule.safeParse(s).success, 'Huruf, angka, - atau _ (2–40 karakter)'),
    code: z.string().trim().refine((s) => s === '' || codeRule.safeParse(s).success, 'Huruf, angka, - atau _ (2–40 karakter)'),
    label: required('Isi label').pipe(maxText()),
    sort_order: z.string().trim().refine((s) => /^\d{1,4}$/.test(s), 'Bilangan 0–9999'),
    active: z.boolean(),
  }),
  empty: { code_group: '', code: '', label: '', sort_order: '0', active: true },
  toForm: (r) => ({ code_group: r.code_group, code: r.code, label: r.label, sort_order: String(r.sort_order), active: r.active }),
  rowKey: (r) => r.id,
  code: (r) => `${r.code_group}/${r.code}`,
  isActive: (r) => r.active,
  searchText: (r) => `${r.code_group} ${r.code} ${r.label}`,
  adapter: {
    list: async () => (await unwrap(api.GET('/v1/ref-codes', { params: { query: { status: 'all' } } }))).map(refRow),
    create: async (v) =>
      refRow(await unwrap(api.POST('/v1/ref-codes', { body: { code_group: str(v, 'code_group'), code: str(v, 'code'), label: str(v, 'label'), sort_order: Number(str(v, 'sort_order')), active: bool(v, 'active') } }))),
    update: async (r, v) =>
      refRow(await unwrap(api.PUT('/v1/ref-codes/{code_group}/{code}', { params: { path: { code_group: r.code_group, code: r.code } }, body: { label: str(v, 'label'), sort_order: Number(str(v, 'sort_order')), active: bool(v, 'active') } }))),
  },
}

// shortcut: the other four sub-menus in the mockup (users, doctor schedule, devices, clinical
// forms) need dedicated screens; the menu lists them as disabled until their tickets land.
export const RESOURCES = [vessels, facilities, operators, assets, refCodes] as const
