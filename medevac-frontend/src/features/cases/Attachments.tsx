import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { api, ApiError, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { confirm } from '../../lib/confirm'
import { pushToast } from '../../lib/toast'
import { uuid } from '../../lib/uuid' // plain-HTTP staging has no crypto.randomUUID
import { useAuth } from '../auth/AuthProvider'
import { formatTime } from './labels'

type Att = components['schemas']['AttachmentOut']
type Category = Att['category']

/** What each button accepts; the server checks the real type from the file content. */
const KINDS: { category: Category; label: string; accept: string; capture?: 'environment' }[] = [
  { category: 'PHOTO', label: 'Upload Foto', accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif', capture: 'environment' },
  { category: 'VIDEO', label: 'Upload Video', accept: 'video/mp4,video/quicktime', capture: 'environment' },
  { category: 'DOCUMENT', label: 'Upload Dokumen', accept: 'application/pdf' },
]
const ICON: Record<Category, string> = { PHOTO: '🖼', VIDEO: '🎞', DOCUMENT: '📄' }

const btn = 'h-10 rounded-lg border border-input-line bg-white px-4 text-sm font-semibold hover:border-primary disabled:opacity-50'
const small = 'h-8 rounded-lg border border-input-line bg-white px-2.5 text-xs font-semibold hover:border-primary disabled:opacity-50'

const size = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`)
const key = (caseId: string) => ['cases', 'attachments', caseId] as const

/** File bytes through the API (access checked there); never a direct storage URL. */
async function fetchBlob(caseId: string, id: string): Promise<Blob> {
  const { data, error, response } = await api.GET('/v1/cases/{case_id}/attachments/{attachment_id}/content', {
    params: { path: { case_id: caseId, attachment_id: id } },
    parseAs: 'blob',
  })
  if (!response.ok || !data) {
    const env = error as { error?: components['schemas']['ErrorBody']; request_id?: string } | undefined
    throw new ApiError(response.status, env?.error, env?.request_id ?? response.headers.get('x-request-id') ?? '-')
  }
  return data as Blob
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Photo thumbnail loaded through the API; revoked when it leaves the screen. */
function Thumb({ caseId, att }: { caseId: string; att: Att }) {
  const [src, setSrc] = useState<string | null>(null)
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    let url: string | null = null
    let live = true
    fetchBlob(caseId, att.id)
      .then((b) => {
        url = URL.createObjectURL(b)
        if (live) setSrc(url)
      })
      .catch(() => undefined) // the row still offers "Unduh"; no thumbnail is fine
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [caseId, att.id])
  // HEIC (iPhone) is stored fine but only Safari can draw it: show an icon instead of a broken image.
  return src && !broken ? (
    <img src={src} alt={att.caption ?? att.file_name} onError={() => setBroken(true)} className="size-14 shrink-0 rounded-lg border border-soft-line object-cover" />
  ) : (
    <span aria-hidden="true" className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-page text-xl">
      {ICON.PHOTO}
    </span>
  )
}

/**
 * "Lihat": opens the file in a dialog (bytes via the API, so access is checked and the view is audited).
 * Photo -> image, video -> player, PDF -> the browser's PDF viewer. A format the browser cannot show
 * (e.g. HEIC outside Safari) says so and offers the download.
 */
function Preview({ caseId, att, onClose }: { caseId: string; att: Att; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [unsupported, setUnsupported] = useState(false)
  useEffect(() => {
    ref.current?.showModal()
    let url: string | null = null
    fetchBlob(caseId, att.id)
      .then((b) => setSrc((url = URL.createObjectURL(b))))
      .catch(setError)
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [caseId, att.id])
  const cannot = unsupported || att.content_type === 'image/heic'
  return (
    <dialog ref={ref} onClose={onClose} aria-label={`Pratinjau ${att.file_name}`} className="m-auto w-[min(56rem,calc(100vw-2rem))] rounded-xl border border-card-line p-0 shadow-xl backdrop:bg-ink/50">
      <div className="flex items-center gap-3 border-b border-soft-line px-4 py-3">
        <p className="min-w-0 flex-1 truncate font-semibold">{att.file_name}</p>
        <button type="button" className={small} onClick={() => ref.current?.close()}>
          Tutup
        </button>
      </div>
      <div className="flex min-h-48 items-center justify-center bg-page p-3">
        <ErrorNotice error={error} />
        {!src && !error && <p className="text-sm text-label">Memuat…</p>}
        {src && cannot && (
          <p className="max-w-md text-center text-sm text-label">
            File tersimpan dengan benar, tetapi browser ini tidak bisa menampilkan format {att.content_type === 'image/heic' ? 'HEIC (foto iPhone)' : att.content_type}. Buka dengan Safari atau unduh file-nya.
          </p>
        )}
        {src && !cannot && att.category === 'PHOTO' && <img src={src} alt={att.caption ?? att.file_name} onError={() => setUnsupported(true)} className="max-h-[70vh] max-w-full object-contain" />}
        {src && !cannot && att.category === 'VIDEO' && <video src={src} controls onError={() => setUnsupported(true)} className="max-h-[70vh] max-w-full" />}
        {src && !cannot && att.category === 'DOCUMENT' && <iframe src={src} title={att.file_name} className="h-[70vh] w-full rounded bg-white" />}
      </div>
      <p className="border-t border-soft-line px-4 py-2 text-xs text-label">
        {att.content_type} · {size(att.size_bytes)} · diunggah {att.uploader.full_name}, {formatTime(att.created_at)} · SHA-256 {att.sha256.slice(0, 12)}…
      </p>
    </dialog>
  )
}

type Upload = { id: string; name: string; category: Category; file: File; error?: unknown; ctrl?: AbortController }

/**
 * Case attachments (P1.02, HANDOFF §6.2). `editable`: upload buttons shown (Site Medic while the case
 * is editable, Alarm Center until Closed). Each file uploads on its own: a slow or failed one does not
 * block the rest, and a failed one can be retried or dropped. The API checks type, size and access.
 */
export function Attachments({ caseId, editable }: { caseId: string; editable: boolean }) {
  const qc = useQueryClient()
  const { session } = useAuth()
  const list = useQuery({
    queryKey: key(caseId),
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/attachments', { params: { path: { case_id: caseId } } })),
  })
  const [uploads, setUploads] = useState<Upload[]>([])
  const [viewing, setViewing] = useState<Att | null>(null)
  const [error, setError] = useState<unknown>(null)
  const inputs = useRef<Record<string, HTMLInputElement | null>>({})
  const del = useMutation({
    mutationFn: (id: string) => unwrap(api.DELETE('/v1/cases/{case_id}/attachments/{attachment_id}', { params: { path: { case_id: caseId, attachment_id: id } } })),
    onSettled: () => qc.invalidateQueries({ queryKey: key(caseId) }),
  })

  async function send(u: Upload) {
    const ctrl = new AbortController()
    setUploads((xs) => xs.map((x) => (x.id === u.id ? { ...x, error: undefined, ctrl } : x)))
    try {
      await unwrap(
        api.POST('/v1/cases/{case_id}/attachments', {
          params: { path: { case_id: caseId } },
          // Multipart built by the browser (boundary included); the generated type says string for the file.
          body: { file: u.file as unknown as string, category: u.category },
          bodySerializer: (b) => {
            const fd = new FormData()
            fd.append('file', (b as { file: unknown }).file as File)
            fd.append('category', (b as { category: string }).category)
            return fd
          },
          signal: ctrl.signal,
        }),
      )
      setUploads((xs) => xs.filter((x) => x.id !== u.id))
      pushToast(`${u.name} terunggah.`)
      void qc.invalidateQueries({ queryKey: key(caseId) })
      void qc.invalidateQueries({ queryKey: ['cases', 'work-logs', caseId] })
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === 'AbortError'
      setUploads((xs) => (aborted ? xs.filter((x) => x.id !== u.id) : xs.map((x) => (x.id === u.id ? { ...x, error: e, ctrl: undefined } : x))))
    }
  }

  function pick(category: Category, files: FileList | null) {
    const added = [...(files ?? [])].map((file) => ({ id: uuid(), name: file.name, category, file }))
    setUploads((xs) => [...xs, ...added])
    added.forEach((u) => void send(u))
  }

  async function download(att: Att) {
    setError(null)
    try {
      save(await fetchBlob(caseId, att.id), att.file_name)
    } catch (e) {
      setError(e)
    }
  }

  const rows = list.data ?? []
  return (
    <div className="flex flex-col gap-3">
      {editable && (
        <div className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <span key={k.category}>
              <button type="button" className={btn} onClick={() => inputs.current[k.category]?.click()}>
                {k.label}
              </button>
              <input
                ref={(el) => {
                  inputs.current[k.category] = el
                }}
                type="file"
                multiple
                accept={k.accept}
                capture={k.capture}
                className="sr-only"
                tabIndex={-1}
                aria-label={k.label}
                onChange={(e) => (pick(k.category, e.target.files), (e.target.value = ''))}
              />
            </span>
          ))}
        </div>
      )}
      {editable && <p className="text-xs text-label">Foto JPG/PNG/HEIC/WebP, video MP4/MOV, dokumen PDF. Di ponsel, Upload Foto/Video bisa langsung memakai kamera.</p>}

      {uploads.length > 0 && (
        <ul aria-label="Unggahan berjalan" className="flex flex-col gap-2">
          {uploads.map((u) => (
            <li key={u.id} className="rounded-lg border border-soft-line p-2.5 text-sm">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">
                  {ICON[u.category]} {u.name} <span className="text-label">· {size(u.file.size)}</span>
                </span>
                {u.error ? (
                  <>
                    <button type="button" className={small} onClick={() => void send(u)}>
                      Coba lagi
                    </button>
                    <button type="button" className={small} onClick={() => setUploads((xs) => xs.filter((x) => x.id !== u.id))}>
                      Buang
                    </button>
                  </>
                ) : (
                  <>
                    <span role="status" className="text-xs text-label">
                      Mengunggah…
                    </span>
                    <button type="button" className={small} onClick={() => u.ctrl?.abort()}>
                      Batal
                    </button>
                  </>
                )}
              </div>
              {u.error != null && (
                <div className="mt-2">
                  <ErrorNotice error={u.error} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <ErrorNotice error={list.error ?? error ?? del.error} />
      {viewing && <Preview caseId={caseId} att={viewing} onClose={() => setViewing(null)} />}
      {list.isPending ? (
        <p className="text-sm text-label">Memuat lampiran…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-label">Belum ada lampiran.</p>
      ) : (
        <ul aria-label="Lampiran" className="flex flex-col gap-2">
          {rows.map((a) => (
            <li key={a.id} className="flex items-center gap-3 rounded-lg border border-soft-line p-2.5">
              {a.category === 'PHOTO' ? (
                <Thumb caseId={caseId} att={a} />
              ) : (
                <span aria-hidden="true" className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-page text-xl">
                  {ICON[a.category]}
                </span>
              )}
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-semibold">{a.file_name}</p>
                <p className="text-xs text-label">
                  {size(a.size_bytes)} · {a.uploader.full_name} · {formatTime(a.created_at)}
                </p>
                {a.caption && <p className="text-xs">{a.caption}</p>}
              </div>
              <div className="flex shrink-0 gap-1.5">
                <button type="button" className={small} onClick={() => setViewing(a)} aria-label={`Lihat ${a.file_name}`}>
                  Lihat
                </button>
                <button type="button" className={small} onClick={() => void download(a)} aria-label={`Unduh ${a.file_name}`}>
                  Unduh
                </button>
                {editable && a.uploader.id === session?.user.id && (
                  <button
                    type="button"
                    className={`${small} text-red-text`}
                    disabled={del.isPending}
                    onClick={async () => (await confirm({ title: `Hapus lampiran ${a.file_name}?`, message: 'File dihapus dari kasus ini. Tindakan ini tidak bisa dibatalkan.', confirmLabel: 'Hapus', danger: true })) && del.mutate(a.id)}
                    aria-label={`Hapus ${a.file_name}`}
                  >
                    Hapus
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
