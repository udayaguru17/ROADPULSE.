import { useEffect, useState, type ReactNode } from 'react'
import { OrganizationContext } from './organizationContext'
import type {
  Organization,
  OrganizationContextValue,
  OrganizationMembership,
  OrganizationRole,
} from './organizationContext'
import { createOrganizationSlug } from './organizationSlug'
import { supabase } from '../lib/supabase'

type OrganizationLoadResult = {
  membership: OrganizationMembership | null
  memberships: readonly OrganizationMembership[]
  pendingOrganization: Organization | null
}

const organizationRoles: readonly OrganizationRole[] = [
  'owner',
  'admin',
  'dispatcher',
  'analyst',
  'viewer',
]

function isOrganizationRole(role: string): role is OrganizationRole {
  return organizationRoles.some((knownRole) => knownRole === role)
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected organization error occurred.'
}

function selectedOrganizationStorageKey(userId: string): string {
  return `roadpulse-active-organization:${userId}`
}

async function loadOrganizationForUser(
  userId: string,
  preferredOrganizationId?: string,
): Promise<OrganizationLoadResult> {
  if (!supabase) throw new Error('Supabase is not configured.')

  const { data: memberships, error: membershipError } = await supabase
    .from('organization_members')
    .select('organization_id, role')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })

  if (membershipError) throw membershipError

  const organizationMemberships = (memberships ?? []).flatMap((membership) => {
    if (!isOrganizationRole(membership.role)) return []
    return [{ organizationId: membership.organization_id, role: membership.role }]
  })

  if (organizationMemberships.length > 0) {
    const { data: organizations, error: organizationError } = await supabase
      .from('organizations')
      .select('id, name, slug')
      .in('id', organizationMemberships.map((membership) => membership.organizationId))
      .order('name', { ascending: true })

    if (organizationError) throw organizationError

    const organizationById = new Map((organizations ?? []).map((organization) => [organization.id, organization]))
    const loadedMemberships = organizationMemberships.flatMap((membership) => {
      const organization = organizationById.get(membership.organizationId)
      return organization ? [{ organization, role: membership.role }] : []
    })

    return {
      membership: loadedMemberships.find(
        (item) => item.organization.id === preferredOrganizationId,
      ) ?? loadedMemberships[0] ?? null,
      memberships: loadedMemberships,
      pendingOrganization: null,
    }
  }

  const { data: pendingOrganization, error: pendingError } = await supabase
    .from('organizations')
    .select('id, name, slug')
    .eq('created_by', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (pendingError) throw pendingError

  return { membership: null, memberships: [], pendingOrganization }
}

export function OrganizationProvider({
  userId,
  children,
}: {
  userId: string
  children: ReactNode
}) {
  const [membership, setMembership] = useState<OrganizationMembership | null>(null)
  const [memberships, setMemberships] = useState<readonly OrganizationMembership[]>([])
  const [pendingOrganization, setPendingOrganization] = useState<Organization | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isCreating, setIsCreating] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const preferredOrganizationId = window.localStorage.getItem(selectedOrganizationStorageKey(userId)) ?? undefined

    void loadOrganizationForUser(userId, preferredOrganizationId)
      .then((result) => {
        if (!active) return
        setMembership(result.membership)
        setMemberships(result.memberships)
        setPendingOrganization(result.pendingOrganization)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (!active) return
        setLoadError(getErrorMessage(error))
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
    }
  }, [userId])

  const reload: OrganizationContextValue['reload'] = async () => {
    setIsLoading(true)
    setLoadError(null)

    try {
      const preferredOrganizationId = window.localStorage.getItem(selectedOrganizationStorageKey(userId)) ?? undefined
      const result = await loadOrganizationForUser(userId, preferredOrganizationId)
      setMemberships(result.memberships)
      setPendingOrganization(result.pendingOrganization)
      setMembership((current) => {
        if (current) {
          return result.memberships.find((item) => item.organization.id === current.organization.id)
            ?? result.membership
        }
        return result.membership
      })
      setActionError(null)
    } catch (error) {
      setLoadError(getErrorMessage(error))
    } finally {
      setIsLoading(false)
    }
  }

  const switchOrganization: OrganizationContextValue['switchOrganization'] = (organizationId) => {
    const nextMembership = memberships.find(
      (item) => item.organization.id === organizationId,
    )
    if (!nextMembership) return false
    window.localStorage.setItem(selectedOrganizationStorageKey(userId), organizationId)
    setMembership(nextMembership)
    setActionError(null)
    setLoadError(null)
    return true
  }

  const createOrganization: OrganizationContextValue['createOrganization'] = async (name) => {
    if (!supabase) {
      const message = 'Supabase is not configured.'
      setActionError(message)
      return { error: message }
    }

    const trimmedName = name.trim()
    let targetOrganization = pendingOrganization

    if (!targetOrganization) {
      const slug = createOrganizationSlug(trimmedName)
      if (!trimmedName || !slug) {
        const message = 'Enter an organization name containing letters or numbers.'
        setActionError(message)
        return { error: message }
      }
    }

    setIsCreating(true)
    setActionError(null)

    try {
      if (targetOrganization) {
        const current = await loadOrganizationForUser(userId)
        if (current.membership) {
          setMembership(current.membership)
          setMemberships(current.memberships)
          setPendingOrganization(null)
          return { error: null }
        }
        targetOrganization = current.pendingOrganization ?? targetOrganization
      } else {
        const slug = createOrganizationSlug(trimmedName)
        const { data, error } = await supabase
          .from('organizations')
          .insert({
            id: crypto.randomUUID(),
            name: trimmedName,
            slug,
            created_by: userId,
          })
          .select('id, name, slug')
          .single()

        if (error) {
          const message = error.code === '23505'
            ? 'That organization URL is already in use. Try a different name.'
            : error.message
          setActionError(message)
          return { error: message }
        }

        targetOrganization = data
        setPendingOrganization(data)
      }

      const { error: ownerMembershipError } = await supabase
        .from('organization_members')
        .insert({
          organization_id: targetOrganization.id,
          user_id: userId,
          role: 'owner',
        })

      if (ownerMembershipError) {
        if (ownerMembershipError.code === '23505') {
          const current = await loadOrganizationForUser(userId)
          if (current.membership?.organization.id === targetOrganization.id) {
            setMembership(current.membership)
            setMemberships(current.memberships)
            setPendingOrganization(null)
            return { error: null }
          }
        }

        const message = `The organization was created, but owner membership could not be completed: ${ownerMembershipError.message}`
        setActionError(message)
        return { error: message }
      }

      const result = await loadOrganizationForUser(userId)
      if (result.membership?.organization.id !== targetOrganization.id) {
        throw new Error('Owner membership was created but could not be loaded.')
      }

      window.localStorage.setItem(selectedOrganizationStorageKey(userId), targetOrganization.id)
      setMembership(result.membership)
      setMemberships(result.memberships)
      setPendingOrganization(null)
      setActionError(null)
      return { error: null }
    } catch (error) {
      const detail = getErrorMessage(error)
      const message = targetOrganization
        ? `Organization setup is incomplete and can be retried. ${detail}`
        : detail
      if (targetOrganization) setPendingOrganization(targetOrganization)
      setActionError(message)
      return { error: message }
    } finally {
      setIsCreating(false)
    }
  }

  return (
    <OrganizationContext.Provider
      value={{
        organization: membership?.organization ?? null,
        role: membership?.role ?? null,
        memberships,
        pendingOrganization,
        isLoading,
        isCreating,
        loadError,
        actionError,
        reload,
        switchOrganization,
        createOrganization,
      }}
    >
      {children}
    </OrganizationContext.Provider>
  )
}
