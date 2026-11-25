import { Component, type ReactNode, type ErrorInfo } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  errorKey: number
  error?: Error
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, errorKey: 0, error: undefined }

  static getDerivedStateFromError(): Partial<State> {
    return { hasError: true, error: undefined }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary caught:', error, info.componentStack)
    this.setState({ error })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div key={this.state.errorKey} className="archive-shell flex min-h-screen flex-col items-center justify-center px-6 text-[var(--text)]">
          <div className="editorial-panel rounded-ed-lg flex w-full max-w-md flex-col items-center gap-4 p-8">
            <h2 className="editorial-title text-2xl text-[var(--text)]">页面出现错误</h2>
            <div className="flex items-center gap-3">
              <button
                onClick={() => this.setState({ hasError: false, errorKey: this.state.errorKey + 1 })}
                className="btn btn-primary px-4 py-2 text-sm"
              >
                重试
              </button>
              <button
                onClick={() => window.location.reload()}
                className="btn px-4 py-2 text-sm"
              >
                刷新页面
              </button>
            </div>

            {this.state.error?.message && (
              <details className="mt-2 w-full text-left">
                <summary className="cursor-pointer text-sm text-[var(--muted)] transition-colors hover:text-[var(--text)]">
                  错误详情
                </summary>
                <pre className="mt-2 text-xs text-[var(--muted)] break-all whitespace-pre-wrap">
                  {this.state.error.message}
                </pre>
              </details>
            )}
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
