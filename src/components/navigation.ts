import {
  Activity,
  AlertTriangle,
  BellRing,
  Cable,
  Clock3,
  Gauge,
  HeartPulse,
  History,
  LayoutDashboard,
  Map,
  Route,
  Settings,
  Shield,
  TrendingUp,
  Truck,
  type LucideIcon,
} from 'lucide-react'

export type NavSectionId = 'overview' | 'operations' | 'vehicles' | 'live-map' | 'alerts' | 'reports' | 'settings'

export type NavItem = {
  label: string
  navigationLabel: string
  description: string
  icon: LucideIcon
  section: NavSectionId
}

export const navItems: NavItem[] = [
  { label: 'Overview', navigationLabel: 'Overview', description: 'A clear summary of your fleet and current activity.', icon: LayoutDashboard, section: 'overview' },
  { label: 'Dispatch Operations', navigationLabel: 'Routes & dispatch', description: 'Plan routes, assign vehicles and drivers, and monitor transportation jobs.', icon: Route, section: 'operations' },
  { label: 'Fleet Management', navigationLabel: 'Fleet & vehicles', description: 'Manage organization fleets and registered vehicles.', icon: Truck, section: 'vehicles' },
  { label: 'Vehicle Health', navigationLabel: 'Vehicle health', description: 'Review recorded vehicle condition and maintenance guidance.', icon: HeartPulse, section: 'vehicles' },
  { label: 'Live Mobility Map', navigationLabel: 'Live map', description: 'Explore vehicle movement on the map. Demo positions are simulated.', icon: Map, section: 'live-map' },
  { label: 'Smart Geofencing', navigationLabel: 'Geofences', description: 'Manage monitored areas and simulated zone activity.', icon: Shield, section: 'live-map' },
  { label: 'Safety Alerts', navigationLabel: 'Alert inbox', description: 'Review safety events from the current demo session.', icon: BellRing, section: 'alerts' },
  { label: 'Hazard Detection', navigationLabel: 'Road hazards', description: 'Review possible road hazards and the evidence behind them.', icon: AlertTriangle, section: 'alerts' },
  { label: 'Hazard Incident Records', navigationLabel: 'Persisted hazards & incidents', description: 'Review or record persisted road hazards and transportation incidents.', icon: Shield, section: 'alerts' },
  { label: 'Risk Monitoring', navigationLabel: 'Risk monitoring', description: 'Review explainable risk signals from available evidence.', icon: Gauge, section: 'alerts' },
  { label: 'Alert History', navigationLabel: 'Alert history', description: 'Review the session-local record of simulated alerts.', icon: History, section: 'alerts' },
  { label: 'Predictive Alert Center', navigationLabel: 'Predictive alerts', description: 'Review simulated warnings and their supporting evidence.', icon: BellRing, section: 'alerts' },
  { label: 'Historical Analytics', navigationLabel: 'History & reports', description: 'Explore organization-scoped historical vehicle observations.', icon: Clock3, section: 'reports' },
  { label: 'Traffic Intelligence', navigationLabel: 'Traffic patterns', description: 'Review traffic flow and congestion patterns.', icon: Activity, section: 'reports' },
  { label: 'Driver Behaviour', navigationLabel: 'Driver behavior', description: 'Review threshold-based driving events from the demo.', icon: Truck, section: 'reports' },
  { label: 'Predictive Overview', navigationLabel: 'Fleet forecasts', description: 'Review explainable forecasts from retained demo history.', icon: TrendingUp, section: 'reports' },
  { label: 'Traffic Forecast', navigationLabel: 'Traffic forecast', description: 'Inspect statistical traffic forecasts and their supporting observations.', icon: Activity, section: 'reports' },
  { label: 'Road Risk Forecast', navigationLabel: 'Road risk forecast', description: 'Review historical and heuristic road-risk indicators.', icon: Gauge, section: 'reports' },
  { label: 'Temporal Analytics', navigationLabel: 'Time patterns', description: 'Explore historical hourly, daily and weekly mobility patterns.', icon: Clock3, section: 'reports' },
  { label: 'Route Risk Comparison', navigationLabel: 'Route comparison', description: 'Compare routes supported by matching historical observations.', icon: Route, section: 'reports' },
  { label: 'Settings', navigationLabel: 'Settings', description: 'Review workspace configuration and account settings.', icon: Settings, section: 'settings' },
  { label: 'Integrations', navigationLabel: 'Integrations', description: 'Configure approved data connections and test device-to-vehicle mappings.', icon: Cable, section: 'settings' },
]

const sectionMetadata: {
  id: NavSectionId
  label: string
  icon: LucideIcon
  defaultPage: string
}[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, defaultPage: 'Overview' },
  { id: 'operations', label: 'Operations', icon: Route, defaultPage: 'Dispatch Operations' },
  { id: 'vehicles', label: 'Vehicles', icon: Truck, defaultPage: 'Fleet Management' },
  { id: 'live-map', label: 'Live Map', icon: Map, defaultPage: 'Live Mobility Map' },
  { id: 'alerts', label: 'Alerts', icon: BellRing, defaultPage: 'Safety Alerts' },
  { id: 'reports', label: 'Reports', icon: TrendingUp, defaultPage: 'Historical Analytics' },
  { id: 'settings', label: 'Settings', icon: Settings, defaultPage: 'Settings' },
]

export const navSections = sectionMetadata.map((section) => ({
  ...section,
  items: navItems.filter((item) => item.section === section.id),
}))
