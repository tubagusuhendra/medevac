import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'
import { z } from 'zod'
import { ErrorNotice } from '../../components/ErrorNotice'
import { pushToast } from '../../lib/toast'
import { AuthShell } from './AuthShell'
import { useAuth } from './AuthProvider'

const schema = z
  .object({
    old: z.string().min(1, 'Isi password sekarang'),
    next: z.string().min(10, 'Minimal 10 karakter').max(128, 'Maksimal 128 karakter'),
    again: z.string(),
  })
  .refine((v) => v.next === v.again, {
    path: ['again'],
    message: 'Tidak sama dengan password baru',
  })
  .refine((v) => v.next !== v.old, {
    path: ['next'],
    message: 'Harus berbeda dari password sekarang',
  })
type Form = z.infer<typeof schema>

const input = 'block h-11 w-full rounded-md border border-line bg-white px-3 text-base text-ink aria-invalid:border-danger'
const FIELDS = [
  { name: 'old', label: 'Password sekarang', auto: 'current-password' },
  { name: 'next', label: 'Password baru', auto: 'new-password' },
  { name: 'again', label: 'Ulangi password baru', auto: 'new-password' },
] as const

/** Own password change (IMP-12b). Required before anything else when the account was imported (IMP-12a). */
export function ChangePasswordPage() {
  const { session, changePassword, logout } = useAuth()
  const navigate = useNavigate()
  const forced = session?.user.must_change_password ?? false
  const [error, setError] = useState<unknown>(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Form>({ resolver: zodResolver(schema) })

  const onSubmit = handleSubmit(async ({ old, next }) => {
    setError(null)
    try {
      const s = await changePassword(old, next)
      pushToast('Password diganti. Sesi di perangkat lain sudah berakhir.')
      navigate(s.context ? '/' : '/select-context', { replace: true })
    } catch (e) {
      setError(e)
    }
  })

  return (
    <AuthShell>
      <h1 className="text-2xl font-semibold">Ganti password</h1>
      <p className="mt-1.5 text-sm text-muted">
        {forced ? 'Akun Anda memakai password awal dari Admin. Ganti dulu sebelum melanjutkan.' : 'Sesi di perangkat lain akan berakhir.'}
      </p>
      <form onSubmit={onSubmit} noValidate className="mt-8 space-y-5">
        {FIELDS.map((f) => (
          <div key={f.name}>
            <label htmlFor={`pw-${f.name}`} className="mb-1.5 block text-sm font-medium">
              {f.label}
            </label>
            <input
              id={`pw-${f.name}`}
              type="password"
              autoComplete={f.auto}
              className={input}
              aria-invalid={!!errors[f.name]}
              aria-describedby={errors[f.name] ? `pw-${f.name}-err` : undefined}
              {...register(f.name)}
            />
            {errors[f.name] && (
              <p id={`pw-${f.name}-err`} className="mt-1 text-sm text-danger">
                {errors[f.name]?.message}
              </p>
            )}
          </div>
        ))}
        <ErrorNotice error={error} />
        <button
          type="submit"
          disabled={isSubmitting}
          className="h-11 w-full rounded-md bg-action font-semibold text-white hover:bg-action-hover disabled:opacity-60"
        >
          Simpan password
        </button>
        <button
          type="button"
          onClick={() => (forced ? logout().then(() => navigate('/login', { replace: true })) : navigate(-1))}
          className="h-11 w-full rounded-md border border-line font-semibold hover:border-action"
        >
          {forced ? 'Keluar' : 'Batal'}
        </button>
      </form>
    </AuthShell>
  )
}
