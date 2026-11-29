import { createContext } from 'react'

export type OrganizationRole = 'owner' | 'admin' | 'dispatcher' | 'analyst' | 'viewer'

export type Organization = {
  id: string
  name: string
  slug: string
}

export type OrganizationMembership = {
  organization: Organization
  role: OrganizationRole
}

export type OrganizationContextValue = {
  organization: Organization | null
  role: OrganizationRole | null
  memberships: readonly OrganizationMembership[]
  pendingOrganization: Organization | null
  isLoading: boolean
  isCreating: boolean
  loadError: string | null
  actionError: string | null
  reload: () => Promise<void>
  switchOrganization: (organizationId: string) => boolean
  createOrganization: (name: string) => Promise<{ error: string | null }>
}

export const OrganizationContext = createContext<OrganizationContextValue | null>(null)
