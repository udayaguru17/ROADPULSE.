import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import {
  Bell,
  ChevronDown,
  Command,
  Menu,
  Search,
  Settings2,
} from 'lucide-react'
import { type AuthActionResult } from './auth/authContext'
import { useAuth } from './auth/useAuth'
import { AuthLoadingScreen, AuthScreen } from './components/AuthScreen'
import {
  OrganizationLoadErrorScreen,
  OrganizationOnboardingScreen,
} from './components/OrganizationOnboardingScreen'
import { DashboardPanels, MetricCard, type MetricCardData } from './components/DashboardPanels'
import { Sidebar } from './components/Sidebar'
import { SimulationControls } from './components/SimulationControls'
import { navItems, navSections } from './components/navigation'
import { createSupabaseVehicleHealthService } from './health/supabaseVehicleHealthStore'
import type { VehicleHealthAssessmentRecord } from './health/vehicleHealthService'
import { useMobilitySimulation } from './hooks/useMobilitySimulation'
import {
  AlertHistoryPage,
  HazardIntelligencePage,
  RiskMonitoringPage,
} from './pages/PhaseThreePages'
import { GeofencingPage } from './pages/GeofencingPage'
import { BehaviorEventsPage, TrafficIntelligencePage } from './pages/IntelligencePages'
import { PredictiveIntelligencePage } from './pages/PredictiveIntelligencePage'
import { FleetManagementPage } from './pages/FleetManagementPage'
import { HistoricalAnalyticsPage } from './pages/HistoricalAnalyticsPage'
import { IntegrationsPage } from './pages/IntegrationsPage'
import { OrganizationSettingsPage } from './pages/OrganizationSettingsPage'
import { DispatchOperationsPage } from './pages/DispatchOperationsPage'
import { HazardIncidentPage } from './pages/HazardIncidentPage'
import { VehicleHealthPage } from './pages/VehicleHealthPage'
import { OrganizationProvider } from './organizations/OrganizationProvider'
import type { OrganizationRole } from './organizations/organizationContext'
import type { OrganizationMembership } from './organizations/organizationContext'
import { useOrganization } from './organizations/useOrganization'
import './App.css'
import './design-system.css'

const LiveMapPage = lazy(() =>
  import('./pages/LiveMapPage').then((module) => ({ default: module.LiveMapPage })),
)

function App() {
  const {
    user,
    isLoading,
    isConfigured,
    initializationError,
    signIn,
    signUp,
    signOut,
  } = useAuth()

  if (isLoading) return <AuthLoadingScreen />
  if (!user) {
    return (
      <AuthScreen
        isConfigured={isConfigured}
        initializationError={initializationError}
        onSignIn={signIn}
        onSignUp={signUp}
      />
    )
  }

  return (
    <OrganizationProvider key={user.id} userId={user.id}>
      <OrganizationGate user={user} onSignOut={signOut} />
    </OrganizationProvider>
  )
}

type OrganizationGateProps = {
  user: User
  onSignOut: () => Promise<AuthActionResult>
}

function OrganizationGate({
  user,
  onSignOut,
}: OrganizationGateProps) {
  const {
    organization,
    role,
    pendingOrganization,
    memberships,
    isLoading,
    isCreating,
    loadError,
    actionError,
    reload,
    switchOrganization,
    createOrganization,
  } = useOrganization()

  if (isLoading) {
    return <AuthLoadingScreen message="Loading your organization workspace…" />
  }

  if (loadError) {
    return (
      <OrganizationLoadErrorScreen
        error={loadError}
        onRetry={reload}
        onSignOut={onSignOut}
      />
    )
  }

  if (!organization) {
    return (
      <OrganizationOnboardingScreen
        email={user.email ?? 'Authenticated user'}
        pendingOrganization={pendingOrganization}
        isCreating={isCreating}
        error={actionError}
        onCreate={createOrganization}
        onInvitationAccepted={reload}
        onSignOut={onSignOut}
      />
    )
  }

  if (!organization || !role) {
    return <AuthLoadingScreen message="Preparing your organization workspace…" />
  }

  return (
    <DashboardApp
      key={organization.id}
      user={user}
      onSignOut={onSignOut}
      organizationId={organization.id}
      organizationName={organization.name}
      role={role}
      memberships={memberships}
      onSwitchOrganization={switchOrganization}
    />
  )
}

type DashboardAppProps = OrganizationGateProps & {
  organizationId: string
  organizationName: string
  role: OrganizationRole
  memberships: readonly OrganizationMembership[]
  onSwitchOrganization: (organizationId: string) => boolean
}

type OverviewHealthData = {
  organizationId: string
  status: 'ready' | 'error'
  vehicleCount: number
  assessments: readonly VehicleHealthAssessmentRecord[]
  error: string | null
}

function DashboardApp({
  user,
  onSignOut,
  organizationId,
  organizationName,
  role,
  memberships,
  onSwitchOrganization,
}: DashboardAppProps) {
  const {
    snapshot,
    zones,
    hazardAnalysis,
    alertHistory,
    predictiveSnapshot,
    start,
    pause,
    resume,
    reset,
    setSpeedMultiplier,
  } = useMobilitySimulation()
  const [activePage, setActivePage] = useState('Overview')
  const [mapInitialMode, setMapInitialMode] = useState<'persisted' | 'test-replay'>('persisted')
  const [collapsed, setCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)
  const [isSigningOut, setIsSigningOut] = useState(false)
  const [healthRetry, setHealthRetry] = useState(0)
  const [overviewHealthData, setOverviewHealthData] = useState<OverviewHealthData | null>(null)
  const healthService = useMemo(() => createSupabaseVehicleHealthService(), [])
  const searchInputRef = useRef<HTMLInputElement>(null)
  const userEmail = user.email ?? 'Authenticated user'
  const userInitials = user.email?.slice(0, 2).toUpperCase() ?? 'RP'
  const activeNav = navItems.find((item) => item.label === activePage) ?? navItems[0]
  const activeSection = navSections.find((section) => section.items.some((item) => item.label === activePage))
  const movingVehicles = snapshot.vehicles.filter((vehicle) => vehicle.status === 'moving').length
  const overviewHealth = overviewHealthData?.organizationId === organizationId
    ? overviewHealthData
    : null
  const latestAssessments = overviewHealth?.assessments ?? []
  const ratedAssessments = latestAssessments.filter((record) =>
    record.assessment.score !== null && record.assessment.status !== 'unknown',
  )
  const attentionCount = ratedAssessments.filter((record) =>
    ['warning', 'critical', 'severe'].includes(record.assessment.status),
  ).length
  const needsAttentionValue = overviewHealth?.status === 'ready'
    ? ratedAssessments.length > 0 || overviewHealth.vehicleCount === 0
      ? String(attentionCount)
      : '—'
    : '—'
  const metrics: MetricCardData[] = [
    {
      label: 'Total vehicles',
      value: overviewHealth?.status === 'ready' ? String(overviewHealth.vehicleCount) : '—',
      detail: overviewHealth?.status === 'error' ? 'Organization records unavailable' : 'Registered in this organization',
      icon: 'vehicles',
      tone: 'orange',
      source: overviewHealth?.status === 'error' ? 'UNAVAILABLE' : 'ORGANIZATION DATA',
    },
    {
      label: 'Moving vehicles',
      value: String(movingVehicles),
      detail: 'In the demo scenario · not live',
      icon: 'moving',
      tone: 'blue',
      source: 'SIMULATED',
    },
    {
      label: 'Needs attention',
      value: needsAttentionValue,
      detail: overviewHealth?.status === 'ready'
        ? overviewHealth.vehicleCount === 0
          ? 'No registered vehicles'
          : `${ratedAssessments.length} scored health assessments`
        : overviewHealth?.status === 'error'
          ? 'Health records unavailable'
          : 'Loading health assessments',
      icon: 'events',
      tone: attentionCount > 0 ? 'red' : 'orange',
      source: 'RECORDED HEALTH',
    },
    {
      label: 'Offline vehicles',
      value: '—',
      detail: 'Live vehicle connection not configured',
      icon: 'offline',
      tone: 'neutral',
      source: 'NOT CONNECTED',
    },
  ]
  const searchMatches = search.trim()
    ? navItems.filter((item) =>
        `${item.navigationLabel} ${item.description}`.toLowerCase().includes(search.trim().toLowerCase()),
      ).slice(0, 6)
    : []

  useEffect(() => {
    let active = true
    void healthService.loadWorkspace(organizationId)
      .then(async (workspace) => {
        const assessments = await healthService.loadLatestAssessments(
          organizationId,
          workspace.vehicles.map((vehicle) => vehicle.id),
        )
        if (active) {
          setOverviewHealthData({
            organizationId,
            status: 'ready',
            vehicleCount: workspace.vehicles.length,
            assessments,
            error: null,
          })
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setOverviewHealthData({
            organizationId,
            status: 'error',
            vehicleCount: 0,
            assessments: [],
            error: error instanceof Error ? error.message : 'Could not load organization health records.',
          })
        }
      })
    return () => { active = false }
  }, [healthRetry, healthService, organizationId])

  useEffect(() => {
    const handleSearchShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchInputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handleSearchShortcut)
    return () => window.removeEventListener('keydown', handleSearchShortcut)
  }, [])

  const selectPage = (page: string) => {
    if (page !== 'Live Mobility Map') setMapInitialMode('persisted')
    setActivePage(page)
    setMobileMenuOpen(false)
    setSearch('')
    setSearchOpen(false)
  }

  const showIntegrationTestMap = () => {
    setMapInitialMode('test-replay')
    selectPage('Live Mobility Map')
  }

  const handleSignOut = async () => {
    setIsSigningOut(true)
    setSignOutError(null)
    const result = await onSignOut()
    setIsSigningOut(false)
    if (result.error) {
      setSignOutError(result.error)
    } else {
      setProfileOpen(false)
    }
  }

  const simulationControls = {
    snapshot,
    onStart: start,
    onPause: pause,
    onResume: resume,
    onReset: reset,
    onSpeedChange: setSpeedMultiplier,
  }

  return (
    <div className="app-shell">
      <Sidebar
        activePage={activePage}
        collapsed={collapsed}
        eventCount={alertHistory.length}
        mobileOpen={mobileMenuOpen}
        organizationName={organizationName}
        userEmail={userEmail}
        role={role}
        memberships={memberships}
        activeOrganizationId={organizationId}
        onSwitchOrganization={(nextOrganizationId) => {
          if (onSwitchOrganization(nextOrganizationId)) {
            setActivePage('Overview')
            setSearch('')
            setSearchOpen(false)
          }
        }}
        onSelect={selectPage}
        onToggleCollapse={() => setCollapsed((value) => !value)}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <main className={`main-area${collapsed ? ' main-area--wide' : ''}`}>
        <header className="topbar">
          <div className="topbar-leading">
            <button
              aria-label="Open navigation"
              className="icon-button mobile-menu-button"
              onClick={() => setMobileMenuOpen(true)}
              type="button"
            >
              <Menu size={19} />
            </button>
            <div className="page-heading">
              <span className="eyebrow">WORKSPACE / {activeSection?.label.toUpperCase() ?? 'OPERATIONS'}</span>
              <h1>{activeNav.label}</h1>
            </div>
          </div>

          <div className="topbar-actions">
            <div
              className="search-control"
              onBlur={(event) => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                  setSearchOpen(false)
                }
              }}
            >
              <label className="search-box">
                <Search size={16} aria-hidden="true" />
                <input
                  aria-label="Search pages and tools"
                  aria-controls="page-search-results"
                  aria-expanded={searchOpen && search.trim().length > 0}
                  ref={searchInputRef}
                  onChange={(event) => setSearch(event.target.value)}
                  onFocus={() => setSearchOpen(true)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setSearchOpen(false)
                    if (event.key === 'Enter' && searchMatches[0]) selectPage(searchMatches[0].label)
                  }}
                  placeholder="Search pages..."
                  value={search}
                />
                <kbd><Command size={11} /> K</kbd>
              </label>
              {searchOpen && search.trim() && (
                <div className="search-suggestions" id="page-search-results" role="listbox" aria-label="Matching pages">
                  {searchMatches.length > 0 ? searchMatches.map((item) => {
                    const Icon = item.icon
                    return (
                      <button
                        key={item.label}
                        onClick={() => selectPage(item.label)}
                        role="option"
                        type="button"
                      >
                        <Icon size={16} />
                        <span><strong>{item.navigationLabel}</strong><small>{item.description}</small></span>
                      </button>
                    )
                  }) : <p>No matching pages. Try a different search.</p>}
                </div>
              )}
            </div>
            <div className={`system-status system-status--${snapshot.status}`}>
              <span className="status-dot" />
              <span>Demo data · {snapshot.status}</span>
            </div>
            <div className="notification-wrap">
              <button
                aria-expanded={notificationsOpen}
                aria-label="Notifications"
                className="icon-button notification-button"
                onClick={() => setNotificationsOpen((value) => !value)}
                type="button"
              >
                <Bell size={18} />
                {snapshot.events.length > 0 && <span className="notification-dot" />}
              </button>
              {notificationsOpen && (
                <div className="notification-popover">
                  <strong>Simulated event feed</strong>
                  <p>{snapshot.events.length} threshold detections have been generated in this session.</p>
                  <button type="button" onClick={() => { selectPage('Driver Behaviour'); setNotificationsOpen(false) }}>
                    View behaviour events
                  </button>
                </div>
              )}
            </div>
            <div className="profile-wrap">
              <button
                aria-expanded={profileOpen}
                aria-label="User profile"
                className="profile-button"
                onClick={() => setProfileOpen((value) => !value)}
                type="button"
              >
                <span className="avatar">{userInitials}</span>
                <span className="profile-copy"><strong>{userEmail}</strong><small>Authenticated account</small></span>
                <ChevronDown size={14} className="profile-chevron" />
              </button>
              {profileOpen && (
                <div className="profile-popover">
                  <strong>{userEmail}</strong>
                  <p>Signed in to {organizationName}. Demo activity is simulated.</p>
                  {signOutError && <p className="profile-auth-error" role="alert">{signOutError}</p>}
                  <button
                    className="sign-out-button"
                    disabled={isSigningOut}
                    onClick={() => { void handleSignOut() }}
                    type="button"
                  >
                    {isSigningOut ? 'Signing out…' : 'Sign out'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="dashboard-content">
          {activePage === 'Overview' ? (
            <>
              <div className="welcome-row">
                <div>
                  <p className="section-kicker">YOUR FLEET <span className="kicker-divider">/</span> {new Date(snapshot.simulatedAt).toLocaleDateString()}</p>
                  <h2>Fleet at a glance</h2>
                  <p className="welcome-subtitle">Organization records and demo activity are shown separately.</p>
                </div>
                <div className="welcome-actions welcome-actions--controls">
                  <span className="demo-pill"><span /> DEMO SCENARIO</span>
                  <SimulationControls {...simulationControls} compact />
                </div>
              </div>

                <section className="metrics-grid" aria-label="Fleet overview">
                  {metrics.map((metric, index) => <MetricCard key={metric.label} metric={metric} index={index} />)}
              </section>
                <DashboardPanels
                  snapshot={snapshot}
                  health={overviewHealth}
                  onNavigate={selectPage}
                  onRetryHealth={() => setHealthRetry((current) => current + 1)}
                />
              <footer className="dashboard-footer">
                  <span><span className="footer-status-dot" /> Demo scenario · {snapshot.status}</span>
                  <span>Vehicle movement is simulated · Not connected to live systems</span>
              </footer>
            </>
          ) : activePage === 'Dispatch Operations' ? (
            <DispatchOperationsPage
              organizationId={organizationId}
              role={role}
              onOpenLiveMap={() => selectPage('Live Mobility Map')}
            />
          ) : activePage === 'Fleet Management' ? (
            <FleetManagementPage
              organizationId={organizationId}
              role={role}
              simulationSnapshot={snapshot}
            />
          ) : activePage === 'Historical Analytics' ? (
            <HistoricalAnalyticsPage key={organizationId} organizationId={organizationId} />
          ) : activePage === 'Vehicle Health' ? (
            <VehicleHealthPage key={organizationId} organizationId={organizationId} userId={user.id} role={role} />
          ) : activePage === 'Live Mobility Map' ? (
            <Suspense fallback={<div className="map-route-loading"><span className="loading-spinner" />Loading mobility map tools…</div>}>
              <LiveMapPage
                organizationId={organizationId}
                role={role}
                initialMode={mapInitialMode}
                {...simulationControls}
              />
            </Suspense>
          ) : activePage === 'Integrations' ? (
            <IntegrationsPage
              organizationId={organizationId}
              role={role}
              onNavigate={selectPage}
              onShowTestReplay={showIntegrationTestMap}
            />
          ) : activePage === 'Settings' ? (
            <OrganizationSettingsPage
              key={organizationId}
              organizationId={organizationId}
              organizationName={organizationName}
              userId={user.id}
              role={role}
            />
          ) : activePage === 'Driver Behaviour' || activePage === 'Safety Alerts' ? (
            <BehaviorEventsPage snapshot={snapshot} />
          ) : activePage === 'Traffic Intelligence' ? (
            <TrafficIntelligencePage snapshot={snapshot} />
          ) : activePage === 'Smart Geofencing' ? (
            <GeofencingPage organizationId={organizationId} role={role} />
          ) : activePage === 'Hazard Detection' ? (
            <HazardIntelligencePage analysis={hazardAnalysis} snapshot={snapshot} />
          ) : activePage === 'Hazard Incident Records' ? (
            <HazardIncidentPage organizationId={organizationId} role={role} />
          ) : activePage === 'Risk Monitoring' ? (
            <RiskMonitoringPage analysis={hazardAnalysis} />
          ) : activePage === 'Alert History' ? (
            <AlertHistoryPage items={alertHistory} />
          ) : [
            'Predictive Overview',
            'Traffic Forecast',
            'Road Risk Forecast',
            'Temporal Analytics',
            'Route Risk Comparison',
            'Predictive Alert Center',
          ].includes(activePage) ? (
            <PredictiveIntelligencePage
              page={activePage}
              snapshot={snapshot}
              predictive={predictiveSnapshot}
              zones={zones}
              hazards={hazardAnalysis.clusters}
            />
          ) : (
            <section className="module-placeholder">
              <div className="module-placeholder-icon"><Settings2 size={22} /></div>
              <span className="eyebrow">WORKSPACE SETTINGS</span>
              <h3>{activePage}</h3>
              <p>{activeNav.description} Settings are local placeholders; the mobility simulation does not connect to external systems.</p>
              <div className="module-placeholder-note">
                <span className="status-dot" /> Simulated workspace <span className="note-divider">·</span> No external account connected
              </div>
            </section>
          )}
        </div>
      </main>
      {mobileMenuOpen && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMobileMenuOpen(false)} type="button" />}
    </div>
  )
}

export default App
