import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  Archive,
  CircleAlert,
  CirclePlus,
  Clock3,
  LoaderCircle,
  MapPin,
  Pencil,
  Search,
  Shield,
} from 'lucide-react'
import { IntelligenceMap } from '../components/IntelligenceMap'
import { geometryToGeoJSON, parseGeofenceGeometry, validateGeofenceGeometry } from '../geofencing/geofenceGeometry'
import { supabase } from '../lib/supabase'
import type { OrganizationRole } from '../organizations/organizationContext'
import type { Coordinate, GeofenceGeometry, GeofenceZone, ZoneCategory, ZoneSeverity } from '../types/mobility'
import './PhaseThreePages.css'

type GeofenceRecord = {
  id: string
  organization_id: string
  name: string
  description: string
  category: ZoneCategory
  severity: ZoneSeverity
  color: string
  enabled: boolean
  entry_enabled: boolean
  exit_enabled: boolean
  is_restricted: boolean
  speed_limit_kph: number | null
  radius_meters: number | null
  valid_from: string | null
  valid_until: string | null
  active_days: number[] | null
  daily_start_time: string | null
  daily_end_time: string | null
  time_zone: string
  applies_to_fleet_id: string | null
  applies_to_vehicle_id: string | null
  archived_at: string | null
  created_at: string
  updated_at: string
  shape_geojson: unknown
}

type GeofenceEventRecord = {
  id: string
  geofence_id: string
  vehicle_id: string
  dispatch_job_id: string | null
  driver_id: string | null
  event_type: string
  confidence: 'confirmed' | 'uncertain'
  event_at: string
  speed_kph: number
  speed_limit_kph: number | null
  source_type: string
  source_id: string
  provider_name: string
  quality_flags: string[]
  detail: string
}

type AuditRecord = {
  id: number
  geofence_id: string
  event_type: string
  actor_id: string | null
  created_at: string
}

type Reference = { id: string; label: string }
type AlertReference = { id: string; geofence_event_id: string; status: string }
type Weekday = { value: number; label: string }

const categories: ZoneCategory[] = [
  'restricted-area',
  'depot',
  'customer-location',
  'hazard-zone',
  'speed-restricted',
  'dangerous-road',
  'school-zone',
  'emergency-zone',
  'custom-operational-boundary',
  'custom',
]
const severities: ZoneSeverity[] = ['low', 'medium', 'high', 'critical']
const weekdays: Weekday[] = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 7, label: 'Sun' },
]

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error &&
      typeof error.message === 'string') return error.message
  return 'The geofencing operation could not be completed. Check your connection and try again.'
}

function titleCase(value: string): string {
  return value.replace(/[-_]/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function localDateTimeValue(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

function validTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format()
    return true
  } catch {
    return false
  }
}

function toOperationalZone(record: GeofenceRecord): GeofenceZone {
  return {
    id: record.id,
    name: record.name,
    category: record.category,
    severity: record.severity,
    color: record.color,
    isRestricted: record.is_restricted,
    enabled: record.enabled && record.archived_at === null,
    speedLimitKph: record.speed_limit_kph ?? undefined,
    geometry: parseGeofenceGeometry(record.shape_geojson, record.radius_meters),
  }
}

function sourceLabel(event: GeofenceEventRecord): string {
  if (event.source_type === 'simulation') return 'SIMULATED / REPLAYED'
  if (event.quality_flags.includes('imported')) return 'IMPORTED TELEMETRY'
  return `${event.source_type.toUpperCase()} · ${event.provider_name}`
}

export function GeofencingPage({
  organizationId,
  role,
}: {
  organizationId: string
  role: OrganizationRole
}) {
  const [workspaceId, setWorkspaceId] = useState(organizationId)
  const [zones, setZones] = useState<GeofenceRecord[]>([])
  const [events, setEvents] = useState<GeofenceEventRecord[]>([])
  const [alerts, setAlerts] = useState<AlertReference[]>([])
  const [audit, setAudit] = useState<AuditRecord[]>([])
  const [vehicles, setVehicles] = useState<Reference[]>([])
  const [drivers, setDrivers] = useState<Reference[]>([])
  const [fleets, setFleets] = useState<Reference[]>([])
  const [dispatchJobs, setDispatchJobs] = useState<Reference[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyAction, setBusyAction] = useState<string>()
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'active' | 'paused' | 'archived'>('all')
  const [selectedId, setSelectedId] = useState<string>()
  const [editingId, setEditingId] = useState<string>()
  const [geometryType, setGeometryType] = useState<'circle' | 'polygon'>('circle')
  const [center, setCenter] = useState<Coordinate>()
  const [vertices, setVertices] = useState<Coordinate[]>([])
  const [drawing, setDrawing] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState<ZoneCategory>('custom-operational-boundary')
  const [severity, setSeverity] = useState<ZoneSeverity>('medium')
  const [color, setColor] = useState('#E89A57')
  const [radius, setRadius] = useState('150')
  const [speedLimit, setSpeedLimit] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [entryEnabled, setEntryEnabled] = useState(true)
  const [exitEnabled, setExitEnabled] = useState(true)
  const [restricted, setRestricted] = useState(false)
  const [validFrom, setValidFrom] = useState('')
  const [validUntil, setValidUntil] = useState('')
  const [activeDays, setActiveDays] = useState<number[]>([])
  const [dailyStartTime, setDailyStartTime] = useState('')
  const [dailyEndTime, setDailyEndTime] = useState('')
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  const [scope, setScope] = useState<'all' | 'fleet' | 'vehicle'>('all')
  const [scopeId, setScopeId] = useState('')

  const canManage = role === 'owner' || role === 'admin' || role === 'dispatcher'
  const canInspectAudit = role === 'owner' || role === 'admin'
  const currentZones = useMemo(
    () => workspaceId === organizationId ? zones : [],
    [organizationId, workspaceId, zones],
  )
  const currentEvents = useMemo(
    () => workspaceId === organizationId ? events : [],
    [organizationId, events, workspaceId],
  )
  const visibleZones = useMemo(() => currentZones.filter((zone) => {
    const matchesText = `${zone.name} ${zone.category} ${zone.description}`.toLowerCase()
      .includes(query.trim().toLowerCase())
    const matchesFilter = filter === 'all' ||
      (filter === 'active' && zone.enabled && !zone.archived_at) ||
      (filter === 'paused' && !zone.enabled && !zone.archived_at) ||
      (filter === 'archived' && Boolean(zone.archived_at))
    return matchesText && matchesFilter
  }), [currentZones, filter, query])
  const activeMapZones = useMemo(
    () => currentZones.flatMap((zone) => {
      if (!zone.enabled || zone.archived_at) return []
      try {
        return [toOperationalZone(zone)]
      } catch {
        return []
      }
    }),
    [currentZones],
  )
  const selectedZone = currentZones.find((zone) => zone.id === selectedId)
  const eventAlerts = useMemo(() => new Map(alerts.map((alert) => [alert.geofence_event_id, alert])), [alerts])
  const vehicleNames = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle.label])), [vehicles])
  const jobNames = useMemo(() => new Map(dispatchJobs.map((job) => [job.id, job.label])), [dispatchJobs])
  const driverNames = useMemo(() => new Map(drivers.map((driver) => [driver.id, driver.label])), [drivers])

  const reload = useCallback(async () => {
    if (!supabase) {
      setWorkspaceId(organizationId)
      setZones([])
      setEvents([])
      setError('Supabase is not configured. Persistent geofencing is unavailable.')
      setLoading(false)
      return
    }
    setWorkspaceId(organizationId)
    setZones([])
    setEvents([])
    setAlerts([])
    setAudit([])
    setVehicles([])
    setDrivers([])
    setFleets([])
    setDispatchJobs([])
    setLoading(true)
    setError(undefined)
    const [
      zoneResult,
      eventResult,
      alertResult,
      auditResult,
      vehicleResult,
      driverResult,
      fleetResult,
      jobResult,
    ] = await Promise.all([
      supabase.from('geofences_with_geojson')
        .select('id,organization_id,name,description,category,severity,color,enabled,entry_enabled,exit_enabled,is_restricted,speed_limit_kph,radius_meters,valid_from,valid_until,active_days,daily_start_time,daily_end_time,time_zone,applies_to_fleet_id,applies_to_vehicle_id,archived_at,created_at,updated_at,shape_geojson')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false }),
      supabase.from('geofence_events')
        .select('id,geofence_id,vehicle_id,dispatch_job_id,driver_id,event_type,confidence,event_at,speed_kph,speed_limit_kph,source_type,source_id,provider_name,quality_flags,detail')
        .eq('organization_id', organizationId)
        .order('event_at', { ascending: false })
        .limit(100),
      supabase.from('operational_alerts')
        .select('id,geofence_event_id,status')
        .eq('organization_id', organizationId)
        .not('geofence_event_id', 'is', null)
        .order('occurred_at', { ascending: false })
        .limit(100),
      supabase.from('geofence_audit_events')
        .select('id,geofence_id,event_type,actor_id,created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase.from('vehicles')
        .select('id,external_id,display_name,registration_number')
        .eq('organization_id', organizationId)
        .order('registration_number'),
      supabase.from('drivers')
        .select('id,name')
        .eq('organization_id', organizationId)
        .order('name'),
      supabase.from('fleets')
        .select('id,name')
        .eq('organization_id', organizationId)
        .order('name'),
      supabase.from('dispatch_jobs')
        .select('id,title')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(100),
    ])
    const loadError = zoneResult.error ?? eventResult.error ?? alertResult.error ??
      auditResult.error ?? vehicleResult.error ?? fleetResult.error ?? jobResult.error
    const workspaceLoadError = loadError ?? driverResult.error
    if (workspaceLoadError) {
      setError(messageOf(workspaceLoadError))
    } else {
      setZones((zoneResult.data ?? []) as GeofenceRecord[])
      setEvents((eventResult.data ?? []) as GeofenceEventRecord[])
      setAlerts((alertResult.data ?? []).filter((row) => row.geofence_event_id !== null) as AlertReference[])
      setAudit((auditResult.data ?? []) as AuditRecord[])
      setVehicles((vehicleResult.data ?? []).map((vehicle) => ({
        id: vehicle.id,
        label: [vehicle.display_name, vehicle.registration_number, vehicle.external_id].filter(Boolean).join(' · '),
      })))
      setDrivers((driverResult.data ?? []).map((driver) => ({ id: driver.id, label: driver.name })))
      setFleets((fleetResult.data ?? []).map((fleet) => ({ id: fleet.id, label: fleet.name })))
      setDispatchJobs((jobResult.data ?? []).map((job) => ({ id: job.id, label: job.title })))
    }
    setLoading(false)
  }, [organizationId])

  useEffect(() => {
    const timer = window.setTimeout(() => { void reload() }, 0)
    return () => window.clearTimeout(timer)
  }, [reload])

  const clearForm = () => {
    setEditingId(undefined)
    setSelectedId(undefined)
    setGeometryType('circle')
    setCenter(undefined)
    setVertices([])
    setName('')
    setDescription('')
    setCategory('custom-operational-boundary')
    setSeverity('medium')
    setColor('#E89A57')
    setRadius('150')
    setSpeedLimit('')
    setEnabled(true)
    setEntryEnabled(true)
    setExitEnabled(true)
    setRestricted(false)
    setValidFrom('')
    setValidUntil('')
    setActiveDays([])
    setDailyStartTime('')
    setDailyEndTime('')
    setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
    setScope('all')
    setScopeId('')
    setDrawing(false)
    setError(undefined)
    setNotice(undefined)
  }

  const selectZone = (zone: GeofenceRecord) => {
    let zoneGeometry: GeofenceGeometry
    try {
      zoneGeometry = parseGeofenceGeometry(zone.shape_geojson, zone.radius_meters)
    } catch (caught) {
      setError(messageOf(caught))
      return
    }
    setSelectedId(zone.id)
    setEditingId(zone.id)
    setName(zone.name)
    setDescription(zone.description)
    setCategory(zone.category)
    setSeverity(zone.severity)
    setColor(zone.color)
    setSpeedLimit(zone.speed_limit_kph === null ? '' : String(zone.speed_limit_kph))
    setEnabled(zone.enabled)
    setEntryEnabled(zone.entry_enabled)
    setExitEnabled(zone.exit_enabled)
    setRestricted(zone.is_restricted)
    setValidFrom(localDateTimeValue(zone.valid_from))
    setValidUntil(localDateTimeValue(zone.valid_until))
    setActiveDays(zone.active_days ?? [])
    setDailyStartTime(zone.daily_start_time?.slice(0, 5) ?? '')
    setDailyEndTime(zone.daily_end_time?.slice(0, 5) ?? '')
    setTimeZone(zone.time_zone)
    setGeometryType(zoneGeometry.type)
    setCenter(zoneGeometry.type === 'circle' ? zoneGeometry.center : undefined)
    setRadius(zoneGeometry.type === 'circle' ? String(zoneGeometry.radiusMeters) : '150')
    setVertices(zoneGeometry.type === 'polygon' ? [...zoneGeometry.coordinates] : [])
    setScope(zone.applies_to_vehicle_id ? 'vehicle' : zone.applies_to_fleet_id ? 'fleet' : 'all')
    setScopeId(zone.applies_to_vehicle_id ?? zone.applies_to_fleet_id ?? '')
    setDrawing(false)
    setError(undefined)
    setNotice(undefined)
  }

  const handleMapClick = (point: Coordinate) => {
    if (geometryType === 'circle') setCenter(point)
    else setVertices((current) => [...current, point])
  }

  const saveZone = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!supabase || !canManage || saving) return
    setError(undefined)
    setNotice(undefined)
    const geometry: GeofenceGeometry = geometryType === 'circle'
      ? {
          type: 'circle',
          center: center ?? { latitude: Number.NaN, longitude: Number.NaN },
          radiusMeters: Number(radius),
        }
      : { type: 'polygon', coordinates: vertices }
    setSaving(true)
    try {
      validateGeofenceGeometry(geometry)
      if (!name.trim()) throw new Error('Enter a name for this geofence.')
      if (speedLimit.trim() && (!Number.isFinite(Number(speedLimit)) || Number(speedLimit) < 0 || Number(speedLimit) > 300)) {
        throw new Error('Speed limit must be between 0 and 300 km/h.')
      }
      if (validFrom && validUntil && new Date(validFrom).getTime() >= new Date(validUntil).getTime()) {
        throw new Error('The end of the validity period must be after its start.')
      }
      if (Boolean(dailyStartTime) !== Boolean(dailyEndTime) ||
          (dailyStartTime && dailyEndTime && dailyStartTime >= dailyEndTime)) {
        throw new Error('Choose a daily start and end time; the end must be later than the start.')
      }
      if (!timeZone.trim() || !validTimeZone(timeZone.trim())) {
        throw new Error('Enter a valid IANA time zone for this restriction.')
      }
      if (scope !== 'all' && !scopeId) throw new Error(`Choose a ${scope} for this geofence.`)
      const { error: saveError } = await supabase.rpc('save_geofence', {
        p_organization_id: organizationId,
        p_geofence_id: editingId ?? null,
        p_name: name.trim(),
        p_description: description.trim(),
        p_category: category,
        p_severity: severity,
        p_geometry: geometryToGeoJSON(geometry),
        p_radius_meters: geometry.type === 'circle' ? geometry.radiusMeters : null,
        p_color: color,
        p_speed_limit_kph: speedLimit.trim() ? Number(speedLimit) : null,
        p_enabled: enabled,
        p_entry_enabled: entryEnabled,
        p_exit_enabled: exitEnabled,
        p_is_restricted: restricted,
        p_valid_from: validFrom ? new Date(validFrom).toISOString() : null,
        p_valid_until: validUntil ? new Date(validUntil).toISOString() : null,
        p_active_days: activeDays.length ? activeDays : null,
        p_daily_start_time: dailyStartTime ? `${dailyStartTime}:00` : null,
        p_daily_end_time: dailyEndTime ? `${dailyEndTime}:00` : null,
        p_time_zone: timeZone.trim(),
        p_applies_to_fleet_id: scope === 'fleet' ? scopeId : null,
        p_applies_to_vehicle_id: scope === 'vehicle' ? scopeId : null,
      })
      if (saveError) throw saveError
      setNotice(editingId ? 'Geofence changes saved and audited.' : 'Geofence saved to this organization.')
      setDrawing(false)
      await reload()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setSaving(false)
    }
  }

  const setZoneEnabled = async (zone: GeofenceRecord, nextEnabled: boolean) => {
    if (!supabase || !canManage || busyAction) return
    setBusyAction(zone.id)
    setError(undefined)
    setNotice(undefined)
    try {
      const { error: updateError } = await supabase.from('geofences')
        .update({ enabled: nextEnabled, updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('id', zone.id)
      if (updateError) throw updateError
      setNotice(nextEnabled ? 'Geofence activated.' : 'Geofence deactivated.')
      await reload()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusyAction(undefined)
    }
  }

  const archiveZone = async (zone: GeofenceRecord) => {
    if (!supabase || !canManage || busyAction) return
    if (!window.confirm(`Archive "${zone.name}"? Its event history will be preserved and it will no longer be monitored.`)) return
    setBusyAction(zone.id)
    setError(undefined)
    setNotice(undefined)
    try {
      const { error: updateError } = await supabase.from('geofences')
        .update({ enabled: false, archived_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('id', zone.id)
      if (updateError) throw updateError
      setNotice('Geofence archived. Its event and audit history remains available.')
      if (selectedId === zone.id) clearForm()
      await reload()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusyAction(undefined)
    }
  }

  const updateAlertStatus = async (alert: AlertReference, status: 'acknowledged' | 'resolved') => {
    if (!supabase || !canManage || busyAction) return
    setBusyAction(alert.id)
    setError(undefined)
    setNotice(undefined)
    try {
      const { error: updateError } = await supabase.from('operational_alerts')
        .update({ status })
        .eq('organization_id', organizationId)
        .eq('id', alert.id)
      if (updateError) throw updateError
      setNotice(`Geofence alert ${status}.`)
      await reload()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusyAction(undefined)
    }
  }

  const toggleDay = (day: number) => {
    setActiveDays((current) => current.includes(day)
      ? current.filter((value) => value !== day)
      : [...current, day].sort((left, right) => left - right))
  }

  const eventList = workspaceId === organizationId ? currentEvents : []
  const visibleAudit = workspaceId === organizationId && canInspectAudit ? audit : []

  return (
    <section className="phase-three-page geofencing-page">
      <header className="phase-three-heading">
        <div>
          <span>PERSISTED ORGANIZATION DATA · TELEMETRY-DRIVEN EVENTS</span>
          <h2>Geofencing &amp; restrictions</h2>
          <p>Manage organization-scoped boundaries and review events derived from persisted telemetry. No physical GPS provider is currently confirmed.</p>
        </div>
        <strong><Shield size={14} /> {currentZones.filter((zone) => zone.enabled && !zone.archived_at).length} active zones · {eventList.length} events</strong>
      </header>
      <p className="geofence-provider-note">
        {canManage
          ? 'Owners, admins and dispatchers can manage geofences. Other organization roles can review event history only.'
          : 'View-only access: geofence edits, archive actions and alert status changes are restricted to owners, admins and dispatchers.'}
      </p>

      {error && <div className="phase-three-error geofence-page-message" role="alert"><CircleAlert size={15} />{error}</div>}
      {notice && <div className="geofence-page-notice" role="status">{notice}</div>}

      <div className="geofence-toolbar">
        <label><Search size={14} /><input aria-label="Search geofences" onChange={(event) => setQuery(event.target.value)} placeholder="Search zones" value={query} /></label>
        <select aria-label="Filter geofences" onChange={(event) => setFilter(event.target.value as typeof filter)} value={filter}>
          <option value="all">All zones</option><option value="active">Active</option><option value="paused">Deactivated</option><option value="archived">Archived</option>
        </select>
        <button className="phase-three-button phase-three-button--primary" disabled={!canManage} onClick={clearForm} type="button"><CirclePlus size={14} /> New geofence</button>
      </div>

      {loading ? (
        <div className="phase-three-empty"><LoaderCircle className="dispatch-spinner" size={18} /><strong>Loading organization geofences…</strong></div>
      ) : (
        <div className="geofence-workspace">
          <div className="geofence-map-column">
            <IntelligenceMap
              zones={activeMapZones}
              hazards={[]}
              clickMode={drawing}
              selectedZoneId={selectedId}
              onMapClick={handleMapClick}
              onSelectZone={(id) => {
                const zone = currentZones.find((item) => item.id === id)
                if (zone) selectZone(zone)
              }}
            />
            <div className="phase-three-map-note">
              <MapPin size={14} /> {drawing
                ? geometryType === 'circle' ? 'Click the map to place the circle center.' : `Click the map to add polygon vertices (${vertices.length} placed).`
                : 'Map boundaries are persisted operational records. Telemetry events are labeled by source and confidence.'}
            </div>
            {activeMapZones.length < currentZones.filter((zone) => zone.enabled && !zone.archived_at).length && (
              <p className="phase-three-error" role="status">One or more active boundaries use geometry this editor cannot display. Select the affected record to view the validation message.</p>
            )}

            <section className="geofence-history-panel">
              <div className="phase-three-list-heading"><h3>Persisted event history</h3><span>Latest {eventList.length}</span></div>
              <div className="geofence-event-list">
                {eventList.length ? eventList.map((item) => {
                  const zone = currentZones.find((candidate) => candidate.id === item.geofence_id)
                  const linkedAlert = eventAlerts.get(item.id)
                  return (
                    <article className="geofence-event-row geofence-event-row--persisted" key={item.id}>
                      <span className={`event-table-severity event-table-severity--${zone?.severity ?? 'medium'}`}>{titleCase(item.event_type)}</span>
                      <span>
                        <strong>{zone?.name ?? 'Archived geofence'} · {vehicleNames.get(item.vehicle_id) ?? 'Vehicle unavailable'}</strong>
                        <small>{item.detail} · {item.confidence.toUpperCase()} · {sourceLabel(item)}{item.driver_id ? ` · ${driverNames.get(item.driver_id) ?? 'Driver unavailable'}` : ''}{item.dispatch_job_id ? ` · ${jobNames.get(item.dispatch_job_id) ?? 'Dispatch'}` : ''}</small>
                      </span>
                      <div className="geofence-event-actions">
                        <time dateTime={item.event_at}>{new Date(item.event_at).toLocaleString()}</time>
                        {linkedAlert && (
                          <span className={`geofence-alert-status geofence-alert-status--${linkedAlert.status}`}>{linkedAlert.status}</span>
                        )}
                        {canManage && linkedAlert?.status === 'open' && <button disabled={busyAction === linkedAlert.id} onClick={() => void updateAlertStatus(linkedAlert, 'acknowledged')} type="button">Acknowledge</button>}
                        {canManage && linkedAlert && linkedAlert.status !== 'resolved' && <button disabled={busyAction === linkedAlert.id} onClick={() => void updateAlertStatus(linkedAlert, 'resolved')} type="button">Resolve</button>}
                      </div>
                    </article>
                  )
                }) : <div className="phase-three-empty"><Clock3 size={18} /><strong>No persisted geofence events</strong><span>Events appear after fresh, accepted telemetry observations cross an active boundary or exceed a zone speed limit. The first point inside a zone does not produce a false entry.</span></div>}
              </div>
              <p className="geofence-provider-note">Events create in-app operational alerts. No external notification provider is configured; simulated, imported and provider telemetry remain separately labeled.</p>
            </section>
          </div>

          <aside className="geofence-editor-panel">
            <div className="phase-three-list-heading"><h3>Organization geofences</h3><span>{visibleZones.length} shown</span></div>
            <div className="zone-list">
              {visibleZones.length ? visibleZones.map((zone) => (
                <article className={`zone-card${zone.id === selectedId ? ' zone-card--selected' : ''}${zone.archived_at ? ' zone-card--archived' : ''}`} key={zone.id}>
                  <button className="zone-card-main" onClick={() => selectZone(zone)} type="button">
                    <span className="zone-card-icon" style={{ color: zone.color }}><Shield size={15} /></span>
                    <span><strong>{zone.name}</strong><small>{titleCase(zone.category)} · {zone.archived_at ? 'Archived' : zone.enabled ? 'Active' : 'Deactivated'}</small></span>
                  </button>
                  {!zone.archived_at && canManage && (
                    <label className="zone-enabled-control">
                      <input aria-label={`${zone.enabled ? 'Deactivate' : 'Activate'} ${zone.name}`} checked={zone.enabled} disabled={busyAction === zone.id} onChange={(event) => void setZoneEnabled(zone, event.target.checked)} type="checkbox" />
                      <span>{zone.enabled ? 'Active' : 'Paused'}</span>
                    </label>
                  )}
                </article>
              )) : <div className="phase-three-empty"><Shield size={18} /><strong>No geofences found</strong><span>{filter === 'all' ? 'Create a circle or polygon boundary. Nothing is pre-seeded.' : 'No zones match this filter.'}</span></div>}
            </div>

            <form className="zone-form geofence-persistent-form" onSubmit={(event) => void saveZone(event)}>
              <div className="phase-three-list-heading">
                <h3>{editingId ? 'Geofence details' : 'Create geofence'}</h3>
                {selectedZone && !selectedZone.archived_at && canManage && (
                  <button className="phase-three-icon-button" aria-label="Archive selected geofence" disabled={busyAction === selectedZone.id} onClick={() => void archiveZone(selectedZone)} type="button"><Archive size={14} /></button>
                )}
              </div>
              <label>Name<input disabled={!canManage} maxLength={100} onChange={(event) => setName(event.target.value)} placeholder="e.g. North depot" value={name} /></label>
              <label>Description<textarea disabled={!canManage} maxLength={1000} onChange={(event) => setDescription(event.target.value)} placeholder="Operational context" value={description} /></label>
              <div className="phase-three-form-row">
                <label>Category<select disabled={!canManage} onChange={(event) => {
                  const nextCategory = event.target.value as ZoneCategory
                  setCategory(nextCategory)
                  setRestricted(nextCategory === 'restricted-area' || nextCategory === 'speed-restricted')
                }} value={category}>{categories.map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}</select></label>
                <label>Severity<select disabled={!canManage} onChange={(event) => setSeverity(event.target.value as ZoneSeverity)} value={severity}>{severities.map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}</select></label>
              </div>
              <div className="phase-three-form-row">
                <label>Boundary<select disabled={!canManage} onChange={(event) => {
                  setGeometryType(event.target.value as 'circle' | 'polygon')
                  setCenter(undefined)
                  setVertices([])
                  setDrawing(false)
                }} value={geometryType}><option value="circle">Circle</option><option value="polygon">Polygon</option></select></label>
                <label>Color<input aria-label="Geofence color" disabled={!canManage} onChange={(event) => setColor(event.target.value)} type="color" value={color} /></label>
              </div>
              {geometryType === 'circle'
                ? <label>Radius (meters)<input disabled={!canManage} max="100000" min="1" onChange={(event) => setRadius(event.target.value)} type="number" value={radius} /></label>
                : <div className="polygon-point-count">{vertices.length} polygon vertices <span>{vertices.length < 3 ? '· at least 3 required' : '· ready to save'}</span></div>}
              <label>Speed limit (km/h) <span className="optional-label">optional</span><input disabled={!canManage} max="300" min="0" onChange={(event) => setSpeedLimit(event.target.value)} placeholder="No limit" type="number" value={speedLimit} /></label>

              <div className="geofence-checkbox-group">
                <label><input checked={enabled} disabled={!canManage || Boolean(selectedZone?.archived_at)} onChange={(event) => setEnabled(event.target.checked)} type="checkbox" /> Active for telemetry evaluation</label>
                <label><input checked={restricted} disabled={!canManage} onChange={(event) => setRestricted(event.target.checked)} type="checkbox" /> Treat intersections as route restrictions</label>
                <label><input checked={entryEnabled} disabled={!canManage} onChange={(event) => setEntryEnabled(event.target.checked)} type="checkbox" /> Record entry events</label>
                <label><input checked={exitEnabled} disabled={!canManage} onChange={(event) => setExitEnabled(event.target.checked)} type="checkbox" /> Record exit events</label>
              </div>

              <div className="phase-three-form-row">
                <label>Valid from<input disabled={!canManage} onChange={(event) => setValidFrom(event.target.value)} type="datetime-local" value={validFrom} /></label>
                <label>Valid until<input disabled={!canManage} onChange={(event) => setValidUntil(event.target.value)} type="datetime-local" value={validUntil} /></label>
              </div>
              <fieldset className="geofence-weekdays"><legend>Active weekdays <span className="optional-label">optional</span></legend>
                <div>{weekdays.map((day) => <label key={day.value}><input checked={activeDays.includes(day.value)} disabled={!canManage} onChange={() => toggleDay(day.value)} type="checkbox" />{day.label}</label>)}</div>
              </fieldset>
              <div className="phase-three-form-row">
                <label>Daily start<input disabled={!canManage} onChange={(event) => setDailyStartTime(event.target.value)} type="time" value={dailyStartTime} /></label>
                <label>Daily end<input disabled={!canManage} onChange={(event) => setDailyEndTime(event.target.value)} type="time" value={dailyEndTime} /></label>
              </div>
              <label>Time zone<input disabled={!canManage} onChange={(event) => setTimeZone(event.target.value)} placeholder="America/Los_Angeles" value={timeZone} /></label>
              <div className="phase-three-form-row">
                <label>Applies to<select disabled={!canManage} onChange={(event) => {
                  setScope(event.target.value as typeof scope)
                  setScopeId('')
                }} value={scope}><option value="all">All organization vehicles</option><option value="fleet">One fleet</option><option value="vehicle">One vehicle</option></select></label>
                {scope !== 'all' && <label>{scope === 'fleet' ? 'Fleet' : 'Vehicle'}<select disabled={!canManage} onChange={(event) => setScopeId(event.target.value)} value={scopeId}><option value="">Choose {scope}</option>{(scope === 'fleet' ? fleets : vehicles).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
              </div>
              <div className="zone-form-actions">
                <button className="phase-three-button phase-three-button--quiet" disabled={!canManage} onClick={() => {
                  if (geometryType === 'polygon' && !drawing) setVertices([])
                  setDrawing((current) => !current)
                }} type="button"><MapPin size={14} />{drawing ? 'Stop drawing' : geometryType === 'circle' ? 'Place on map' : 'Draw polygon'}</button>
                {geometryType === 'polygon' && drawing && <button className="phase-three-button phase-three-button--quiet" onClick={() => setDrawing(false)} type="button">Finish</button>}
                <button className="phase-three-button phase-three-button--primary" disabled={!canManage || saving} type="submit">{saving ? <LoaderCircle className="dispatch-spinner" size={14} /> : <Pencil size={14} />}{editingId ? 'Save changes' : 'Create geofence'}</button>
                {editingId && <button className="phase-three-button phase-three-button--quiet" onClick={clearForm} type="button">Cancel edit</button>}
              </div>
            </form>

            {canInspectAudit && (
              <section className="geofence-audit-panel">
                <div className="phase-three-list-heading"><h3>Administrative audit history</h3><span>Owners and admins</span></div>
                {visibleAudit.length ? visibleAudit.slice(0, 25).map((item) => (
                  <div className="geofence-audit-row" key={item.id}>
                    <span>{titleCase(item.event_type)} · {currentZones.find((zone) => zone.id === item.geofence_id)?.name ?? 'Archived geofence'}</span>
                    <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
                  </div>
                )) : <p className="geofence-provider-note">No administrative changes have been recorded.</p>}
              </section>
            )}
          </aside>
        </div>
      )}
    </section>
  )
}
