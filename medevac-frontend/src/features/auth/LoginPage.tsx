import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'
import { z } from 'zod'
import { ErrorNotice } from '../../components/ErrorNotice'
import { AuthShell } from './AuthShell'
import { useAuth } from './AuthProvider'

const schema = z.object({
  username: z.string().trim().min(1, 'Isi username'),
  password: z.string().min(1, 'Isi password'),
})
type Form = z.infer<typeof schema>

const input =
  'block h-11 w-full rounded-md border border-line bg-white px-3 text-base text-ink ' +
  'aria-invalid:border-danger'

export function LoginPage() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<unknown>(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Form>({ resolver: zodResolver(schema) })

  const onSubmit = handleSubmit(async ({ username, password }) => {
    setError(null)
    try {
      const s = await login(username, password)
      navigate(s.user.must_change_password ? '/change-password' : s.context ? '/' : '/select-context', { replace: true })
    } catch (e) {
      setError(e)
    }
  })

  return (
    <AuthShell>
      <h1 className="text-2xl font-semibold">Masuk</h1>
      <p className="mt-1.5 text-sm text-muted">Gunakan akun yang diberikan Admin Sistem.</p>

      <form onSubmit={onSubmit} noValidate className="mt-8 space-y-5">
        <div>
          <label htmlFor="username" className="mb-1.5 block text-sm font-medium">
            Username
          </label>
          <input
            id="username"
            autoComplete="username"
            autoCapitalize="none"
            className={input}
            aria-invalid={!!errors.username}
            aria-describedby={errors.username ? 'username-err' : undefined}
            {...register('username')}
          />
          {errors.username && (
            <p id="username-err" className="mt-1 text-sm text-danger">
              {errors.username.message}
            </p>
          )}
        </div>
        <div>
          <label htmlFor="password" className="mb-1.5 block text-sm font-medium">
            Password
          </label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            className={input}
            aria-invalid={!!errors.password}
            aria-describedby={errors.password ? 'password-err' : undefined}
            {...register('password')}
          />
          {errors.password && (
            <p id="password-err" className="mt-1 text-sm text-danger">
              {errors.password.message}
            </p>
          )}
        </div>

        <ErrorNotice error={error} />

        <button
          type="submit"
          disabled={isSubmitting}
          className="h-11 w-full rounded-md bg-action font-semibold text-white hover:bg-action-hover disabled:opacity-60"
        >
          {isSubmitting ? 'Memeriksa…' : 'Masuk'}
        </button>
      </form>
    </AuthShell>
  )
}
