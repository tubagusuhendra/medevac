import { Component, type ErrorInfo, type ReactNode } from 'react'

type State = { failed: boolean }

/**
 * Keeps one broken screen from blanking the whole app: the menu and header stay, the user can go
 * elsewhere or reload. React only supports error boundaries as classes.
 * Source: https://react.dev/reference/react/Component#catching-rendering-errors-with-an-error-boundary
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Name and component stack only: an error message could echo patient data (CLAUDE.md rule 5).
    console.error(`UI crash: ${error.name}`, info.componentStack)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div role="alert" className="rounded-lg border border-danger/30 bg-danger-bg p-5">
        <h1 className="text-lg font-semibold text-danger">Layar ini tidak dapat ditampilkan</h1>
        <p className="mt-1 text-sm text-ink-soft">
          Terjadi kesalahan di aplikasi. Muat ulang halaman; bila berulang, hubungi Admin Sistem dan sebutkan layar yang dibuka.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-3 h-10 rounded-md bg-action px-4 text-sm font-semibold text-white hover:bg-action-hover"
        >
          Muat ulang
        </button>
      </div>
    )
  }
}
