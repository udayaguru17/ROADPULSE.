import { useState, type FormEvent } from 'react'
import { Building2, LoaderCircle, LogOut, Radio } from 'lucide-react'
import type { AuthActionResult } from '../auth/authContext'
import type { Organization } from '../organizations/organizationContext'
import { supabase } from '../lib/supabase'
import './OrganizationOnboardingScreen.css'

type OrganizationOnboardingScreenProps = {
  email: string
  pendingOrganization: Organization | null
  isCreating: boolean
  error: string | null
  onCreate: (name: string) => Promise<{ error: string | null }>
  onInvitationAccepted: () => Promise<void>
  onSignOut: () => Promise<AuthActionResult>
}

export function OrganizationOnboardingScreen({
  email,
  pendingOrganization,
  isCreating,
  error,
  onCreate,
  onInvitationAccepted,
  onSignOut,
}: OrganizationOnboardingScreenProps) {
  const [name, setName] = useState('')
  const [isSigningOut, setIsSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)
  const [invitationToken, setInvitationToken] = useState('')
  const [isAccepting, setIsAccepting] = useState(false)
  const [invitationError, setInvitationError] = useState<string | null>(null)
  const [invitationNotice, setInvitationNotice] = useState<string | null>(null)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void onCreate(pendingOrganization?.name ?? name)
  }

  const handleSignOut = async () => {
    setIsSigningOut(true)
    setSignOutError(null)
    const result = await onSignOut()
    setIsSigningOut(false)
    if (result.error) setSignOutError(result.error)
  }

  const acceptInvitation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setInvitationError(null)
    setInvitationNotice(null)
    if (!supabase) {
      setInvitationError('Supabase is not configured.')
      return
    }
    setIsAccepting(true)
    try {
      const { error: acceptError } = await supabase.rpc('accept_organization_invitation', {
        p_token: invitationToken.trim(),
      })
      if (acceptError) throw acceptError
      setInvitationToken('')
      setInvitationNotice('Invitation accepted. Loading your organization workspace…')
      await onInvitationAccepted()
    } catch (caught) {
      setInvitationError(caught instanceof Error ? caught.message : 'The invitation could not be accepted.')
    } finally {
      setIsAccepting(false)
    }
  }

  return (
    <main className="onboarding-page">
      <section className="onboarding-card" aria-labelledby="onboarding-title">
        <div className="onboarding-brand">
          <span className="onboarding-brand-mark"><Radio size={19} strokeWidth={2.2} /></span>
          <span>ROAD<span>PULSE</span></span>
          <small>MOBILITY INTELLIGENCE</small>
        </div>

        <div className="onboarding-heading">
          <span className="onboarding-eyebrow">WORKSPACE SETUP</span>
          <h1 id="onboarding-title">
            {pendingOrganization ? 'Finish organization setup' : 'Create your organization'}
          </h1>
          <p>
            {pendingOrganization
              ? 'Your organization exists, but owner access still needs to be completed.'
              : 'Create an organization workspace to continue to ROADPULSE.'}
          </p>
        </div>

        <div className="onboarding-account">
          <span className="onboarding-account-icon"><Building2 size={15} /></span>
          <span><small>Signed in as</small><strong>{email}</strong></span>
        </div>

        {error && <div className="onboarding-error" role="alert">{error}</div>}

        <form className="onboarding-form" onSubmit={submit}>
          <label htmlFor="organization-name">Organization name</label>
          <input
            autoComplete="organization"
            disabled={isCreating || Boolean(pendingOrganization)}
            id="organization-name"
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Northstar Logistics"
            required
            value={pendingOrganization?.name ?? name}
          />
          <p className="onboarding-hint">
            {pendingOrganization
              ? `Workspace URL: ${pendingOrganization.slug}`
              : 'You will be added as the organization owner.'}
          </p>
          <button className="onboarding-submit" disabled={isCreating} type="submit">
            {isCreating
              ? <><LoaderCircle className="onboarding-spinner" size={16} />Setting up workspace…</>
              : pendingOrganization ? 'Retry owner setup' : 'Create organization'}
          </button>
        </form>

        <div className="onboarding-invitation-divider"><span>or</span></div>
        <form className="onboarding-form onboarding-invitation-form" onSubmit={(event) => void acceptInvitation(event)}>
          <label htmlFor="invitation-token">Accept an invitation</label>
          <input
            autoComplete="off"
            disabled={isAccepting || isCreating}
            id="invitation-token"
            onChange={(event) => setInvitationToken(event.target.value)}
            placeholder="Paste the secure invitation token"
            value={invitationToken}
          />
          {invitationError && <p className="onboarding-error" role="alert">{invitationError}</p>}
          {invitationNotice && <p className="onboarding-notice" role="status">{invitationNotice}</p>}
          <button className="onboarding-submit" disabled={isAccepting || !invitationToken.trim()} type="submit">
            {isAccepting ? <><LoaderCircle className="onboarding-spinner" size={16} />Accepting invitation…</> : 'Accept invitation'}
          </button>
        </form>

        {signOutError && <p className="onboarding-error" role="alert">{signOutError}</p>}
        <button
          className="onboarding-signout"
          disabled={isSigningOut || isCreating}
          onClick={() => { void handleSignOut() }}
          type="button"
        >
          <LogOut size={14} />
          {isSigningOut ? 'Signing out…' : 'Sign out'}
        </button>
      </section>
    </main>
  )
}

export function OrganizationLoadErrorScreen({
  error,
  onRetry,
  onSignOut,
}: {
  error: string
  onRetry: () => Promise<void>
  onSignOut: () => Promise<AuthActionResult>
}) {
  const [isRetrying, setIsRetrying] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)

  const retry = async () => {
    setIsRetrying(true)
    await onRetry()
    setIsRetrying(false)
  }

  const signOut = async () => {
    const result = await onSignOut()
    setSignOutError(result.error)
  }

  return (
    <main className="onboarding-page">
      <section className="onboarding-card onboarding-card--error">
        <div className="onboarding-brand">
          <span className="onboarding-brand-mark"><Radio size={19} strokeWidth={2.2} /></span>
          <span>ROAD<span>PULSE</span></span>
          <small>MOBILITY INTELLIGENCE</small>
        </div>
        <div className="onboarding-heading">
          <span className="onboarding-eyebrow">ORGANIZATION ACCESS</span>
          <h1>We could not load your workspace</h1>
          <p className="onboarding-error" role="alert">{error}</p>
        </div>
        <button className="onboarding-submit" disabled={isRetrying} onClick={() => { void retry() }} type="button">
          {isRetrying ? 'Retrying…' : 'Try again'}
        </button>
        {signOutError && <p className="onboarding-error" role="alert">{signOutError}</p>}
        <button className="onboarding-signout" onClick={() => { void signOut() }} type="button">
          <LogOut size={14} />
          Sign out
        </button>
      </section>
    </main>
  )
}
