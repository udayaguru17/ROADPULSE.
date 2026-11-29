import { useState, type FormEvent } from 'react'
import { LoaderCircle, LockKeyhole, Mail, Radio } from 'lucide-react'
import type { AuthActionResult } from '../auth/authContext'
import './AuthScreen.css'

type AuthScreenProps = {
  isConfigured: boolean
  initializationError: string | null
  onSignIn: (email: string, password: string) => Promise<AuthActionResult>
  onSignUp: (email: string, password: string) => Promise<AuthActionResult>
}

type Feedback = {
  kind: 'error' | 'success'
  message: string
}

export function AuthLoadingScreen({
  message = 'Restoring your ROADPULSE session…',
}: {
  message?: string
} = {}) {
  return (
    <main className="auth-loading" aria-live="polite">
      <span className="auth-loading-mark"><Radio size={22} /></span>
      <span className="auth-loading-spinner" />
      <p>{message}</p>
    </main>
  )
}

export function AuthScreen({
  isConfigured,
  initializationError,
  onSignIn,
  onSignUp,
}: AuthScreenProps) {
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setIsSubmitting(true)
    setFeedback(null)

    try {
      const result = mode === 'sign-in'
        ? await onSignIn(email, password)
        : await onSignUp(email, password)

      if (result.error) {
        setFeedback({ kind: 'error', message: result.error })
      } else if (result.message) {
        setMode('sign-in')
        setPassword('')
        setFeedback({ kind: 'success', message: result.message })
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const isSigningIn = mode === 'sign-in'

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand">
          <span className="auth-brand-mark"><Radio size={19} strokeWidth={2.2} /></span>
          <span className="auth-brand-name">ROAD<span>PULSE</span></span>
          <span className="auth-brand-caption">MOBILITY INTELLIGENCE</span>
        </div>

        <div className="auth-heading">
          <span className="auth-eyebrow">FLEET OPERATIONS PLATFORM</span>
          <h1 id="auth-title">{isSigningIn ? 'Welcome back' : 'Create your account'}</h1>
          <p>{isSigningIn ? 'Sign in to continue to your workspace.' : 'Use your work email to get started.'}</p>
        </div>

        {!isConfigured && (
          <div className="auth-notice" role="status">
            Supabase is not configured. Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>.
          </div>
        )}

        {initializationError && (
          <div className="auth-feedback auth-feedback--error" role="alert">
            Could not restore your session: {initializationError}
          </div>
        )}

        {feedback && (
          <div
            className={`auth-feedback auth-feedback--${feedback.kind}`}
            role={feedback.kind === 'error' ? 'alert' : 'status'}
          >
            {feedback.message}
          </div>
        )}

        <form className="auth-form" onSubmit={(event) => { void submit(event) }}>
          <label className="auth-field">
            <span>Email address</span>
            <span className="auth-input-wrap">
              <Mail size={16} aria-hidden="true" />
              <input
                autoComplete="email"
                autoFocus
                disabled={!isConfigured || isSubmitting}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@company.com"
                required
                type="email"
                value={email}
              />
            </span>
          </label>

          <label className="auth-field">
            <span>Password</span>
            <span className="auth-input-wrap">
              <LockKeyhole size={16} aria-hidden="true" />
              <input
                autoComplete={isSigningIn ? 'current-password' : 'new-password'}
                disabled={!isConfigured || isSubmitting}
                minLength={6}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least 6 characters"
                required
                type="password"
                value={password}
              />
            </span>
          </label>

          <button className="auth-submit" disabled={!isConfigured || isSubmitting} type="submit">
            {isSubmitting
              ? <><LoaderCircle className="auth-button-spinner" size={16} />{isSigningIn ? 'Signing in…' : 'Creating account…'}</>
              : isSigningIn ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <div className="auth-switch">
          <span>{isSigningIn ? 'New to ROADPULSE?' : 'Already have an account?'}</span>
          <button
            disabled={isSubmitting}
            onClick={() => {
              setMode(isSigningIn ? 'sign-up' : 'sign-in')
              setFeedback(null)
            }}
            type="button"
          >
            {isSigningIn ? 'Create account' : 'Sign in'}
          </button>
        </div>

        <p className="auth-footnote">Mobility intelligence for safer fleet operations.</p>
      </section>
    </main>
  )
}
