import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronDown,
  Radio,
  X,
} from 'lucide-react'
import { navSections } from './navigation'
import type { OrganizationMembership } from '../organizations/organizationContext'

type SidebarProps = {
  activePage: string
  collapsed: boolean
  eventCount: number
  mobileOpen: boolean
  organizationName: string
  userEmail: string
  role: string
  memberships: readonly OrganizationMembership[]
  activeOrganizationId: string
  onSwitchOrganization: (organizationId: string) => void
  onSelect: (page: string) => void
  onToggleCollapse: () => void
  onCloseMobile: () => void
}

export function Sidebar({
  activePage,
  collapsed,
  eventCount,
  mobileOpen,
  organizationName,
  userEmail,
  role,
  memberships,
  activeOrganizationId,
  onSwitchOrganization,
  onSelect,
  onToggleCollapse,
  onCloseMobile,
}: SidebarProps) {
  const userInitials = userEmail.slice(0, 2).toUpperCase()

  return (
    <aside className={`sidebar${collapsed ? ' sidebar--collapsed' : ''}${mobileOpen ? ' sidebar--mobile-open' : ''}`}>
      <div className="brand-row">
        <div className="brand-mark" aria-hidden="true"><Radio size={19} strokeWidth={2.2} /></div>
        <div className="brand-copy"><span>ROAD<span>PULSE</span></span><small>FLEET INTELLIGENCE</small></div>
        <button className="icon-button sidebar-close" onClick={onCloseMobile} type="button" aria-label="Close navigation">
          <X size={18} />
        </button>
      </div>

      {memberships.length > 1 ? (
        <label className="workspace-select workspace-select--switcher">
          <span className="workspace-avatar">{organizationName.slice(0, 2).toUpperCase()}</span>
          <span className="workspace-copy">
            <strong>Organization</strong>
            <select
              aria-label="Switch organization"
              onChange={(event) => onSwitchOrganization(event.target.value)}
              value={activeOrganizationId}
            >
              {memberships.map((membership) => (
                <option key={membership.organization.id} value={membership.organization.id}>
                  {membership.organization.name}
                </option>
              ))}
            </select>
          </span>
        </label>
      ) : (
        <div className="workspace-select" title={organizationName}>
          <span className="workspace-avatar">{organizationName.slice(0, 2).toUpperCase()}</span>
          <span className="workspace-copy"><strong>{organizationName}</strong><small>Organization workspace</small></span>
        </div>
      )}

      <nav className="sidebar-nav" aria-label="Main navigation">
        {navSections.map((section) => {
          const Icon = section.icon
          const selected = section.items.some((item) => item.label === activePage)
          const hasSubpages = section.items.length > 1
          const expanded = selected && hasSubpages
          return (
            <div className={`nav-section${selected ? ' nav-section--active' : ''}`} key={section.id}>
              <button
                aria-current={selected ? 'page' : undefined}
                aria-expanded={hasSubpages ? expanded : undefined}
                className={`nav-section-button${selected ? ' nav-section-button--active' : ''}`}
                onClick={() => onSelect(section.defaultPage)}
                title={collapsed ? section.label : undefined}
                type="button"
              >
                <Icon size={18} strokeWidth={1.8} />
                <span>{section.label}</span>
                {section.id === 'alerts' && eventCount > 0 && (
                  <span className="nav-count">{Math.min(eventCount, 99)}</span>
                )}
                {hasSubpages && <ChevronDown className="nav-section-chevron" size={14} />}
              </button>
              {expanded && !collapsed && (
                <div className="nav-submenu" aria-label={`${section.label} pages`}>
                  {section.items.map((item) => (
                    <button
                      aria-current={activePage === item.label ? 'page' : undefined}
                      className={`nav-subitem${activePage === item.label ? ' nav-subitem--active' : ''}`}
                      key={item.label}
                      onClick={() => onSelect(item.label)}
                      title={item.description}
                      type="button"
                    >
                      <span className="nav-subitem-indicator" />
                      <span>{item.navigationLabel}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </nav>

      <div className="sidebar-bottom">
        <div className="sidebar-user">
          <span className="avatar">{userInitials}</span>
          <span className="sidebar-user-copy"><strong>{userEmail}</strong><small>{role}</small></span>
          <button className="collapse-button" onClick={onToggleCollapse} type="button" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            {collapsed ? <ArrowRightToLine size={16} /> : <ArrowLeftToLine size={16} />}
          </button>
        </div>
      </div>
    </aside>
  )
}
