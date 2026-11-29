import { useEffect, useState, type FormEvent } from 'react'
import { Ban, Building2, LoaderCircle, MailPlus, RefreshCw, Save, ShieldCheck, Trash2, Users } from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { OrganizationRole } from '../organizations/organizationContext'
import { createOrganizationSlug } from '../organizations/organizationSlug'
import './OrganizationSettingsPage.css'

type MemberRecord = {
  organization_id: string
  user_id: string
  role: OrganizationRole
  created_at: string
}

type InvitationRecord = {
  id: string
  organization_id: string
  email: string
  normalized_email: string
  role: OrganizationRole
  status: 'pending' | 'accepted' | 'cancelled' | 'expired'
  expires_at: string
  created_at: string
  updated_at: string
}

type AuditRecord = {
  id: number
  organization_id: string
  action: string
  target_email: string | null
  metadata: Record<string, unknown>
  created_at: string
}

const roleOptions: readonly OrganizationRole[] = [
  'owner',
  'admin',
  'dispatcher',
  'analyst',
  'viewer',
]

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('message' in error && typeof error.message === 'string') return error.message
  }
  return 'The settings request could not be completed.'
}

export function OrganizationSettingsPage({
  organizationId,
  organizationName,
  userId,
  role,
}: {
  organizationId: string
  organizationName: string
  userId: string
  role: OrganizationRole
}) {
  const [name, setName] = useState(organizationName)
  const [members, setMembers] = useState<MemberRecord[]>([])
  const [invitations, setInvitations] = useState<InvitationRecord[]>([])
  const [auditEvents, setAuditEvents] = useState<AuditRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [savingProfile, setSavingProfile] = useState(false)
  const [savingMemberId, setSavingMemberId] = useState<string>()
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<OrganizationRole>('dispatcher')
  const [inviteBusy, setInviteBusy] = useState(false)
  const [invitationActionId, setInvitationActionId] = useState<string>()
  const [acceptToken, setAcceptToken] = useState('')
  const [acceptBusy, setAcceptBusy] = useState(false)
  const [confirmMemberId, setConfirmMemberId] = useState<string>()
  const [confirmInvitationId, setConfirmInvitationId] = useState<string>()

  const canManage = role === 'owner' || role === 'admin'

  useEffect(() => {
    let active = true
    void (async () => {
      if (!supabase) {
        if (active) {
          setError('Supabase is not configured.')
          setLoading(false)
        }
        return
      }
      await supabase.rpc('expire_organization_invitations')
      const [memberResult, invitationResult, auditResult] = await Promise.all([
        supabase
          .from('organization_members')
          .select('organization_id, user_id, role, created_at')
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: true }),
        supabase
          .from('organization_invitations')
          .select('id, organization_id, email, normalized_email, role, status, expires_at, created_at, updated_at')
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false }),
        supabase
          .from('organization_audit_events')
          .select('id, organization_id, action, target_email, metadata, created_at')
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .limit(40),
      ])
      if (!active) return
      const loadError = memberResult.error ?? invitationResult.error ?? auditResult.error
      if (loadError) setError(errorMessage(loadError))
      else {
        setMembers((memberResult.data ?? []) as MemberRecord[])
        setInvitations((invitationResult.data ?? []) as InvitationRecord[])
        setAuditEvents((auditResult.data ?? []) as AuditRecord[])
      }
      setLoading(false)
    })()
    return () => { active = false }
  }, [organizationId])

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(undefined)
    setNotice(undefined)
    if (!canManage) {
      setError('Your role can view this workspace but cannot change organization settings.')
      return
    }
    if (!supabase) {
      setError('Supabase is not configured.')
      return
    }
    const trimmedName = name.trim()
    const slug = createOrganizationSlug(trimmedName)
    if (!trimmedName || !slug) {
      setError('Enter an organization name containing letters or numbers.')
      return
    }

    setSavingProfile(true)
    try {
      const { error: updateError } = await supabase
        .from('organizations')
        .update({ name: trimmedName, slug })
        .eq('id', organizationId)
      if (updateError) throw updateError
      setNotice('Organization details updated.')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSavingProfile(false)
    }
  }

  const updateMemberRole = async (member: MemberRecord, nextRole: OrganizationRole) => {
    setError(undefined)
    setNotice(undefined)
    if (!supabase) {
      setError('Supabase is not configured.')
      return
    }
    if (!canManage) {
      setError('Your role cannot change member roles.')
      return
    }
    if (member.role === 'owner' && role !== 'owner') {
      setError('Only an owner can change another owner.')
      return
    }
    setSavingMemberId(member.user_id)
    try {
      const { error: updateError } = await supabase
        .from('organization_members')
        .update({ role: nextRole })
        .eq('organization_id', organizationId)
        .eq('user_id', member.user_id)
      if (updateError) throw updateError
      setMembers((current) => current.map((item) =>
        item.user_id === member.user_id ? { ...item, role: nextRole } : item,
      ))
      setNotice('Member role updated.')
      const { data: auditData } = await supabase
        .from('organization_audit_events')
        .select('id, organization_id, action, target_email, metadata, created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(40)
      setAuditEvents((auditData ?? []) as AuditRecord[])
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSavingMemberId(undefined)
    }
  }

  const removeMember = async (member: MemberRecord) => {
    setError(undefined)
    setNotice(undefined)
    if (!supabase) {
      setError('Supabase is not configured.')
      return
    }
    if (!canManage) {
      setError('Your role cannot remove members.')
      return
    }
    if (member.user_id === userId) {
      setError('Use the account sign-out action; an active account cannot remove itself here.')
      return
    }
    if (member.role === 'owner' && role !== 'owner') {
      setError('Only an owner can remove another owner.')
      return
    }
    setSavingMemberId(member.user_id)
    try {
      const { error: deleteError } = await supabase
        .from('organization_members')
        .delete()
        .eq('organization_id', organizationId)
        .eq('user_id', member.user_id)
      if (deleteError) throw deleteError
      setMembers((current) => current.filter((item) => item.user_id !== member.user_id))
      setNotice('Member removed from this organization.')
      setConfirmMemberId(undefined)
      const { data: auditData } = await supabase
        .from('organization_audit_events')
        .select('id, organization_id, action, target_email, metadata, created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(40)
      setAuditEvents((auditData ?? []) as AuditRecord[])
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSavingMemberId(undefined)
    }
  }

  const createInvitation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(undefined)
    setNotice(undefined)
    if (!canManage) {
      setError('Your role cannot invite members.')
      return
    }
    if (!supabase) {
      setError('Supabase is not configured.')
      return
    }
    setInviteBusy(true)
    try {
      const { data, error: inviteError } = await supabase.rpc('create_organization_invitation', {
        p_organization_id: organizationId,
        p_email: inviteEmail,
        p_role: inviteRole,
      })
      if (inviteError) throw inviteError
      if (!data) throw new Error('The invitation service returned no result.')
      const invitation = data as Record<string, unknown>
      setInviteEmail('')
      setNotice(
        typeof invitation.email === 'string'
          ? `Invitation created for ${invitation.email}. Email delivery is not configured, so no email was sent.`
          : 'Invitation created. Email delivery is not configured, so no email was sent.',
      )
      const { data: invitationsData } = await supabase
        .from('organization_invitations')
        .select('id, organization_id, email, normalized_email, role, status, expires_at, created_at, updated_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
      setInvitations((invitationsData ?? []) as InvitationRecord[])
      const { data: auditData } = await supabase
        .from('organization_audit_events')
        .select('id, organization_id, action, target_email, metadata, created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(40)
      setAuditEvents((auditData ?? []) as AuditRecord[])
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setInviteBusy(false)
    }
  }

  const cancelInvitation = async (invitation: InvitationRecord) => {
    setError(undefined)
    setNotice(undefined)
    if (!supabase) return
    setInvitationActionId(invitation.id)
    try {
      const { error: cancelError } = await supabase.rpc('cancel_organization_invitation', {
        p_invitation_id: invitation.id,
      })
      if (cancelError) throw cancelError
      setInvitations((current) => current.map((item) =>
        item.id === invitation.id
          ? { ...item, status: 'cancelled', updated_at: new Date().toISOString() }
          : item,
      ))
      setNotice(`Invitation for ${invitation.normalized_email} was cancelled.`)
      setConfirmInvitationId(undefined)
      const { data: auditData } = await supabase
        .from('organization_audit_events')
        .select('id, organization_id, action, target_email, metadata, created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(40)
      setAuditEvents((auditData ?? []) as AuditRecord[])
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setInvitationActionId(undefined)
    }
  }

  const resendInvitation = async (invitation: InvitationRecord) => {
    setError(undefined)
    setNotice(undefined)
    if (!supabase) return
    setInvitationActionId(invitation.id)
    try {
      const { data, error: resendError } = await supabase.rpc('resend_organization_invitation', {
        p_invitation_id: invitation.id,
      })
      if (resendError) throw resendError
      if (!data) throw new Error('The resend service returned no result.')
      setInvitations((current) => current.map((item) =>
        item.id === invitation.id
          ? { ...item, status: 'pending', updated_at: new Date().toISOString() }
          : item,
      ))
      setNotice(`Invitation for ${invitation.normalized_email} was prepared again. No email was sent because email delivery is not configured.`)
      const { data: auditData } = await supabase
        .from('organization_audit_events')
        .select('id, organization_id, action, target_email, metadata, created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(40)
      setAuditEvents((auditData ?? []) as AuditRecord[])
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setInvitationActionId(undefined)
    }
  }

  const acceptInvitation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(undefined)
    setNotice(undefined)
    if (!supabase) {
      setError('Supabase is not configured.')
      return
    }
    setAcceptBusy(true)
    try {
      const { data, error: acceptError } = await supabase.rpc('accept_organization_invitation', {
        p_token: acceptToken.trim(),
      })
      if (acceptError) throw acceptError
      setAcceptToken('')
      setNotice(
        data
          ? 'Invitation accepted. The organization membership is now active.'
          : 'The invitation was accepted.',
      )
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setAcceptBusy(false)
    }
  }

  return (
    <div className="organization-settings-page">
      <header className="organization-settings-heading">
        <div>
          <span>WORKSPACE / ACCESS</span>
          <h2>Organization settings</h2>
          <p>Manage this workspace’s profile and team access.</p>
        </div>
        <span className="organization-settings-role"><ShieldCheck size={14} /> {role}</span>
      </header>

      {error && <div className="organization-settings-alert organization-settings-alert--error" role="alert">{error}</div>}
      {notice && <div className="organization-settings-alert organization-settings-alert--success" role="status">{notice}</div>}

      <section className="organization-settings-section" aria-labelledby="organization-profile-title">
        <div className="organization-settings-section-heading">
          <Building2 size={18} />
          <div>
            <span>WORKSPACE</span>
            <h3 id="organization-profile-title">Organization profile</h3>
          </div>
        </div>
        <form className="organization-profile-form" onSubmit={(event) => void saveProfile(event)}>
          <label>
            Organization name
            <input
              disabled={!canManage || savingProfile}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
              value={name}
            />
          </label>
          <label>
            Workspace URL
            <input readOnly value={createOrganizationSlug(name)} />
          </label>
          {canManage && (
            <button disabled={savingProfile || !name.trim()} type="submit">
              {savingProfile ? <LoaderCircle className="organization-settings-spinner" size={15} /> : <Save size={15} />}
              Save details
            </button>
          )}
        </form>
      </section>

      <section className="organization-settings-section" aria-labelledby="organization-members-title">
        <div className="organization-settings-section-heading">
          <Users size={18} />
          <div>
            <span>TEAM ACCESS</span>
            <h3 id="organization-members-title">Members</h3>
          </div>
          <span className="organization-settings-count">{members.length}</span>
        </div>
        {loading ? (
          <div className="organization-settings-state"><LoaderCircle className="organization-settings-spinner" size={18} />Loading members…</div>
        ) : members.length === 0 ? (
          <div className="organization-settings-state">No team members are visible in this organization.</div>
        ) : (
          <div className="organization-member-list">
            {members.map((member) => {
              const isCurrentUser = member.user_id === userId
              const busy = savingMemberId === member.user_id
              return (
                <div className="organization-member-row" key={member.user_id}>
                  <div className="organization-member-avatar">{isCurrentUser ? 'YOU' : member.user_id.slice(0, 2).toUpperCase()}</div>
                  <div className="organization-member-copy">
                    <strong>{isCurrentUser ? 'Current account' : `Member ${member.user_id.slice(0, 8)}`}</strong>
                    <span>{isCurrentUser ? 'Signed-in account' : 'Organization member'}</span>
                  </div>
                  {canManage ? (
                    <label className="organization-member-role">
                      <span>Role</span>
                      <select
                        disabled={busy || (member.role === 'owner' && role !== 'owner')}
                        onChange={(event) => void updateMemberRole(member, event.target.value as OrganizationRole)}
                        value={member.role}
                      >
                        {roleOptions.map((roleOption) => (
                          <option key={roleOption} value={roleOption}>{roleOption}</option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <span className="organization-member-role-readonly">{member.role}</span>
                  )}
                  {canManage && (
                    confirmMemberId === member.user_id ? (
                      <div className="organization-confirm-actions" role="group" aria-label="Confirm member removal">
                        <button
                          className="organization-confirm-cancel"
                          onClick={() => setConfirmMemberId(undefined)}
                          type="button"
                        >Keep</button>
                        <button
                          className="organization-confirm-remove"
                          disabled={busy}
                          onClick={() => void removeMember(member)}
                          type="button"
                        >
                          {busy ? <LoaderCircle className="organization-settings-spinner" size={15} /> : 'Remove'}
                        </button>
                      </div>
                    ) : (
                      <button
                        aria-label={`Remove ${isCurrentUser ? 'current account' : 'member'}`}
                        className="organization-member-remove"
                        disabled={busy || isCurrentUser || (member.role === 'owner' && role !== 'owner')}
                        onClick={() => setConfirmMemberId(member.user_id)}
                        type="button"
                      >
                        {busy ? <LoaderCircle className="organization-settings-spinner" size={15} /> : <Trash2 size={15} />}
                      </button>
                    )
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {canManage && (
        <section className="organization-settings-section" aria-labelledby="organization-invitations-title">
          <div className="organization-settings-section-heading">
            <MailPlus size={18} />
            <div>
              <span>TEAM INVITATIONS</span>
              <h3 id="organization-invitations-title">Invite teammate</h3>
            </div>
          </div>
          <form className="organization-profile-form" onSubmit={(event) => void createInvitation(event)}>
            <label>
              Email address
              <input
                disabled={inviteBusy}
                onChange={(event) => setInviteEmail(event.target.value)}
                placeholder="teammate@example.com"
                type="email"
                value={inviteEmail}
              />
            </label>
            <label>
              Role
              <select
                disabled={inviteBusy}
                onChange={(event) => setInviteRole(event.target.value as OrganizationRole)}
                value={inviteRole}
              >
                {role === 'owner' && <option value="admin">Admin</option>}
                <option value="dispatcher">Dispatcher</option>
                <option value="analyst">Analyst</option>
                <option value="viewer">Viewer</option>
              </select>
            </label>
            <button disabled={inviteBusy || !inviteEmail.trim()} type="submit">
              {inviteBusy ? <LoaderCircle className="organization-settings-spinner" size={15} /> : <MailPlus size={15} />}
              Create invitation
            </button>
          </form>
          <p className="organization-settings-note">
            Secure invitation foundation is enabled, but email delivery is not configured. ROADPULSE did not send an email.
            Configure an SMTP/email provider and invitation acceptance URL before production use.
          </p>

          <div className="organization-invitation-list">
            {invitations.length === 0 ? (
              <div className="organization-settings-state">No invitations created for this organization.</div>
            ) : invitations.map((invitation) => {
              const busy = invitationActionId === invitation.id
              return (
                <div className="organization-invitation-row" key={invitation.id}>
                  <div className="organization-member-copy">
                    <strong>{invitation.normalized_email}</strong>
                    <span>{invitation.role} · {invitation.status} · expires {new Date(invitation.expires_at).toLocaleString()}</span>
                  </div>
                  {invitation.status === 'pending' && (
                    <>
                      <button
                        className="organization-invitation-secondary"
                        disabled={busy}
                        onClick={() => void resendInvitation(invitation)}
                        type="button"
                      >
                        {busy ? <LoaderCircle className="organization-settings-spinner" size={14} /> : <RefreshCw size={14} />}
                        Resend
                      </button>
                      <button
                        className="organization-invitation-danger"
                        disabled={busy}
                        onClick={() => setConfirmInvitationId(invitation.id)}
                        type="button"
                      >
                        <Ban size={14} /> Cancel
                      </button>
                      {confirmInvitationId === invitation.id && (
                        <div className="organization-confirm-actions" role="group" aria-label="Confirm invitation cancellation">
                          <button
                            className="organization-confirm-cancel"
                            onClick={() => setConfirmInvitationId(undefined)}
                            type="button"
                          >Keep</button>
                          <button
                            className="organization-confirm-remove"
                            disabled={busy}
                            onClick={() => void cancelInvitation(invitation)}
                            type="button"
                          >Cancel invitation</button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}

      <section className="organization-settings-section" aria-labelledby="organization-accept-title">
        <div className="organization-settings-section-heading">
          <ShieldCheck size={18} />
          <div>
            <span>INVITATION ACCEPTANCE</span>
            <h3 id="organization-accept-title">Accept an invitation</h3>
          </div>
        </div>
        <form className="organization-profile-form" onSubmit={(event) => void acceptInvitation(event)}>
          <label>
            Invitation token
            <input
              autoComplete="off"
              disabled={acceptBusy}
              onChange={(event) => setAcceptToken(event.target.value)}
              placeholder="Paste the secure invitation token"
              value={acceptToken}
            />
          </label>
          <button disabled={acceptBusy || !acceptToken.trim()} type="submit">
            {acceptBusy ? <LoaderCircle className="organization-settings-spinner" size={15} /> : <ShieldCheck size={15} />}
            Accept invitation
          </button>
        </form>
      </section>

      {canManage && (
        <section className="organization-settings-section" aria-labelledby="organization-audit-title">
          <div className="organization-settings-section-heading">
            <ShieldCheck size={18} />
            <div>
              <span>SECURITY</span>
              <h3 id="organization-audit-title">Audit trail</h3>
            </div>
            <span className="organization-settings-count">{auditEvents.length}</span>
          </div>
          {auditEvents.length === 0 ? (
            <div className="organization-settings-state">No administrative actions recorded yet.</div>
          ) : (
            <div className="organization-audit-list">
              {auditEvents.map((event) => (
                <div className="organization-audit-row" key={event.id}>
                  <div>
                    <strong>{event.action.replaceAll('_', ' ')}</strong>
                    {event.target_email && <span>{event.target_email}</span>}
                  </div>
                  <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
