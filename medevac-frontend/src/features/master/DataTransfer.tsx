import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ApiError, api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { RowMenu } from '../../components/RowMenu'
import { formatTime } from '../cases/labels'
import { confirm } from '../../lib/confirm'
import { pushToast } from '../../lib/toast'

type Preview = components['schemas']['PreviewOut']
type Sheet = components['schemas']['SheetReportOut']
type History = components['schemas']['HistoryOut']

const btn = 'h-10 shrink-0 rounded-lg border border-input-line bg-white px-4 text-sm font-semibold hover:border-primary disabled:opacity-50'

/** The workbook comes back as a file, not JSON: read it as a blob and save it under the server's name. */
async function download(menu: string, kind: 'export' | 'template') {
  const path = kind === 'export' ? '/v1/admin/data/{menu}/export' : '/v1/admin/data/{menu}/template'
  const { data, error, response } = await api.GET(path, {
    params: { path: { menu } },
    parseAs: 'blob',
  })
  if (!response.ok || !data) {
    const env = error as { error?: components['schemas']['ErrorBody']; request_id?: string } | undefined
    throw new ApiError(response.status, env?.error, env?.request_id ?? response.headers.get('x-request-id') ?? '-')
  }
  const name = /filename\*=UTF-8''([^;]+)/.exec(response.headers.get('content-disposition') ?? '')?.[1]
  const url = URL.createObjectURL(data as Blob)
  Object.assign(document.createElement('a'), {
    href: url,
    download: decodeURIComponent(name ?? `${menu}.xlsx`),
  }).click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Export + Import (template, upload) for one admin menu (DATA_EXPORT_IMPORT IE-02). Admin only. */
export function DataTransfer({ menu, title }: { menu: string; title: string }) {
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [history, setHistory] = useState(false)

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  const upload = (file: File) =>
    run(async () => {
      const body = new FormData()
      body.append('file', file)
      const p = await unwrap(
        api.POST('/v1/admin/data/{menu}/imports', {
          params: { path: { menu } },
          // openapi-fetch would JSON-encode the typed body; send the multipart form as is.
          body: body as unknown as { file: string },
          bodySerializer: (b) => b as unknown as FormData,
        }),
      )
      setPreview(p)
    })

  async function apply(p: Preview) {
    const n = p.sheets.reduce((a, s) => a + s.new + s.changed, 0)
    if (n === 0) {
      pushToast('Tidak ada perubahan untuk diterapkan.')
      setPreview(null)
      return
    }
    if (
      !(await confirm({
        title: `Terapkan impor ${title}?`,
        message: `${n} baris akan berubah.`,
        confirmLabel: 'Terapkan',
      }))
    )
      return
    await run(async () => {
      const r = await unwrap(
        api.POST('/v1/admin/data/{menu}/imports/{import_id}/apply', {
          params: { path: { menu, import_id: p.import_id } },
        }),
      )
      setPreview(null)
      await qc.invalidateQueries({ queryKey: ['master'] })
      pushToast(
        r.new_users.length ? `Impor diterapkan. User baru (bagikan password awal lewat kanal terpisah): ${r.new_users.join(', ')}` : 'Impor diterapkan.',
        r.new_users.length ? 15000 : 6000,
      )
    })
  }

  return (
    <>
      <button type="button" className={btn} disabled={busy} onClick={() => void run(() => download(menu, 'export'))}>
        Export
      </button>
      <RowMenu
        label="Import"
        name={`Import ${title}`}
        items={[
          {
            label: 'Unduh template',
            onSelect: () => void run(() => download(menu, 'template')),
          },
          {
            label: 'Unggah file…',
            onSelect: () => input.current?.click(),
            disabled: busy,
          },
          { label: 'Riwayat', onSelect: () => setHistory(true) },
        ]}
      />
      <input
        ref={input}
        type="file"
        hidden
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        aria-label={`File impor ${title}`}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void upload(f)
        }}
      />
      {error != null && !preview && (
        <div className="basis-full">
          <ErrorNotice error={error} />
        </div>
      )}
      {history && <HistoryDialog menu={menu} title={title} onClose={() => setHistory(false)} />}
      {preview && (
        <PreviewDialog
          title={title}
          preview={preview}
          busy={busy}
          error={error}
          onApply={() => void apply(preview)}
          onClose={() => (setPreview(null), setError(null))}
        />
      )}
    </>
  )
}

function PreviewDialog({
  title,
  preview,
  busy,
  error,
  onApply,
  onClose,
}: {
  title: string
  preview: Preview
  busy: boolean
  error: unknown
  onApply: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="import-title"
      onCancel={(e) => (e.preventDefault(), onClose())}
      className="m-auto max-h-[90vh] w-[min(56rem,calc(100vw-2rem))] rounded-[14px] border border-card-line bg-white p-0 text-text shadow-xl backdrop:bg-ink/50"
    >
      <div className="flex flex-col gap-4 p-5">
        <h2 id="import-title" className="font-semibold">
          Pratinjau impor {title}
        </h2>
        {preview.has_errors ? (
          <p role="alert" className="rounded-lg bg-red-bg px-3 py-2 text-sm text-red-text">
            Ada baris error. Perbaiki file lalu unggah ulang; tidak ada data yang diubah.
          </p>
        ) : (
          <p className="text-sm text-label">Belum ada data yang diubah. Periksa perubahan lalu pilih Terapkan.</p>
        )}
        {preview.new_users.length > 0 && <p className="text-sm">User baru (password awal, wajib diganti saat login pertama): {preview.new_users.join(', ')}</p>}
        {preview.sheets.map((s) => (
          <SheetReport key={s.sheet} s={s} />
        ))}
        <ErrorNotice error={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>
            Batal
          </button>
          <button
            type="button"
            disabled={busy || preview.has_errors}
            onClick={onApply}
            className="h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
          >
            Terapkan
          </button>
        </div>
      </div>
    </dialog>
  )
}

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v))

function SheetReport({ s }: { s: Sheet }) {
  return (
    <section aria-label={`Sheet ${s.sheet}`} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">
        {s.sheet}{' '}
        <span className="font-normal text-label">
          · Baru {s.new} · Diubah {s.changed} · Tetap {s.same} · Error {s.errors.length}
        </span>
      </h3>
      {s.errors.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-red-text">
          {s.errors.map((e, i) => (
            <li key={i}>
              Baris {e.row}
              {e.column ? `, kolom ${e.column}` : ''}: {e.message}
            </li>
          ))}
        </ul>
      )}
      {s.changes.length > 0 && (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`Perubahan ${s.sheet}`}>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left">
                <th scope="col" className="label-caps px-2 py-1.5">
                  Baris
                </th>
                <th scope="col" className="label-caps px-2 py-1.5">
                  Kunci
                </th>
                <th scope="col" className="label-caps px-2 py-1.5">
                  Perubahan
                </th>
              </tr>
            </thead>
            <tbody>
              {s.changes.map((c) => (
                <tr key={c.row} className="border-t border-soft-line align-top">
                  <td className="px-2 py-1.5">{c.row}</td>
                  <td className="px-2 py-1.5 font-mono text-xs">{c.key}</td>
                  <td className="px-2 py-1.5">
                    {c.action === 'NEW'
                      ? 'Baru'
                      : Object.entries(c.fields).map(([k, [o, n]]) => (
                          <div key={k}>
                            {k}: {show(o)} → {show(n)}
                          </div>
                        ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

const totals = (rows: History['rows']) =>
  Object.entries(rows ?? {})
    .map(([sheet, v]) => (typeof v === 'number' ? `${sheet} ${v}` : `${sheet}: baru ${(v as Record<string, number>).new}, diubah ${(v as Record<string, number>).changed}`))
    .join(' · ')

/** IE-03: export/import runs of this menu, read from the audit trail. */
function HistoryDialog({ menu, title, onClose }: { menu: string; title: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const list = useQuery({
    queryKey: ['master', 'history', menu],
    queryFn: () => unwrap(api.GET('/v1/admin/data/{menu}/history', { params: { path: { menu } } })),
  })
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="history-title"
      onCancel={(e) => (e.preventDefault(), onClose())}
      className="m-auto max-h-[90vh] w-[min(56rem,calc(100vw-2rem))] rounded-[14px] border border-card-line bg-white p-0 text-text shadow-xl backdrop:bg-ink/50"
    >
      <div className="flex flex-col gap-4 p-5">
        <h2 id="history-title" className="font-semibold">
          Riwayat export/import {title}
        </h2>
        <ErrorNotice error={list.error} />
        {list.isPending && (
          <p role="status" className="text-sm text-label">
            Memuat…
          </p>
        )}
        {list.data?.length === 0 && <p className="text-sm text-label">Belum ada export atau import.</p>}
        {!!list.data?.length && (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`Riwayat ${title}`}>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left">
                  {['Waktu', 'Jenis', 'Oleh', 'Jumlah baris', 'Checksum'].map((h) => (
                    <th key={h} scope="col" className="label-caps px-2 py-1.5">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.data.map((h, i) => (
                  <tr key={i} className="border-t border-soft-line align-top">
                    <td className="px-2 py-1.5 whitespace-nowrap">{formatTime(h.at)}</td>
                    <td className="px-2 py-1.5">{h.action === 'IMPORT_MASTER' ? 'Import' : 'Export'}</td>
                    <td className="px-2 py-1.5">{h.by}</td>
                    <td className="px-2 py-1.5">{totals(h.rows)}</td>
                    <td className="px-2 py-1.5 font-mono text-xs" title={h.sha256 ?? undefined}>
                      {h.sha256 ? h.sha256.slice(0, 12) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex justify-end">
          <button type="button" className={btn} onClick={onClose}>
            Tutup
          </button>
        </div>
      </div>
    </dialog>
  )
}
