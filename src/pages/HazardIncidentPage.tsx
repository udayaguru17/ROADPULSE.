import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { CircleAlert, LoaderCircle, Plus, ShieldAlert } from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { OrganizationRole } from '../organizations/organizationContext'
import './HazardIncidentPage.css'

type RecordKind = 'hazard' | 'incident'
type Severity = 'low' | 'medium' | 'high' | 'critical'
type HazardStatus = 'active' | 'resolved' | 'expired'
type IncidentStatus = 'open' | 'acknowledged' | 'resolved' | 'cancelled'

type RoadHazard = {
  id: string
  title: string
  category: string
  severity: Severity
  status: HazardStatus
  source_type: string
  observed_at: string
  latitude: number | null
  longitude: number | null
  details: string
  route_id: string | null
  dispatch_job_id: string | null
}

type TransportIncident = {
  id: string
  title: string
  category: string
  severity: Severity
  status: IncidentStatus
  source_type: string
  occurred_at: string
  latitude: number | null
  longitude: number | null
  details: string
  vehicle_id: string | null
  route_id: string | null
  dispatch_job_id: string | null
}

type OperationalReference = { id: string; label: string }
type RecordEvent = {
  id: number
  hazard_id?: string
  incident_id?: string
  event_type: string
  previous_status: string | null
  current_status: string
  previous_severity: string | null
  current_severity: string
  created_at: string
}

const severityOptions: Severity[] = ['low', 'medium', 'high', 'critical']
const hazardStatuses: HazardStatus[] = ['active', 'resolved', 'expired']
const incidentStatuses: IncidentStatus[] = ['open', 'acknowledged', 'resolved', 'cancelled']

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error &&
      typeof error.message === 'string') return error.message
  return 'The record could not be saved. Check your connection and try again.'
}

function referenceLabel(items: readonly OperationalReference[], id: string | null): string {
  return id ? items.find((item) => item.id === id)?.label ?? 'Unavailable in this organization' : 'Not linked'
}

function formatRecordEvent(event: RecordEvent): string {
  return [
    event.event_type,
    event.previous_status
      ? `${event.previous_status} → ${event.current_status}`
      : event.current_status,
    event.previous_severity && event.previous_severity !== event.current_severity
      ? `${event.previous_severity} → ${event.current_severity}`
      : undefined,
    new Date(event.created_at).toLocaleString(),
  ].filter(Boolean).join(' · ')
}

export function HazardIncidentPage({
  organizationId,
  role,
}: {
  organizationId: string
  role: OrganizationRole
}) {
  const [hazards, setHazards] = useState<RoadHazard[]>([])
  const [incidents, setIncidents] = useState<TransportIncident[]>([])
  const [vehicles, setVehicles] = useState<OperationalReference[]>([])
  const [routes, setRoutes] = useState<OperationalReference[]>([])
  const [jobs, setJobs] = useState<OperationalReference[]>([])
  const [hazardEvents, setHazardEvents] = useState<RecordEvent[]>([])
  const [incidentEvents, setIncidentEvents] = useState<RecordEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyRecord, setBusyRecord] = useState<string>()
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [title, setTitle] = useState('')
  const [details, setDetails] = useState('')
  const [latitude, setLatitude] = useState('')
  const [longitude, setLongitude] = useState('')
  const [category, setCategory] = useState('other')
  const [severity, setSeverity] = useState<Severity>('medium')
  const [kind, setKind] = useState<RecordKind>('hazard')
  const [vehicleId, setVehicleId] = useState('')
  const [routeId, setRouteId] = useState('')
  const [dispatchJobId, setDispatchJobId] = useState('')
  const canManage = role === 'owner' || role === 'admin' || role === 'dispatcher'

  const reload = useCallback(async () => {
    if (!supabase) {
      setError('Supabase is not configured.')
      setLoading(false)
      return
    }
    setLoading(true)
    setError(undefined)
    setHazards([])
    setIncidents([])
    setHazardEvents([])
    setIncidentEvents([])
    const [hazardResult, incidentResult, vehicleResult, routeResult, jobResult, hazardEventResult, incidentEventResult] =
      await Promise.all([
        supabase.from('road_hazards')
          .select('id,title,category,severity,status,source_type,observed_at,latitude,longitude,details,route_id,dispatch_job_id')
          .eq('organization_id', organizationId).order('observed_at', { ascending: false }).limit(100),
        supabase.from('transport_incidents')
          .select('id,title,category,severity,status,source_type,occurred_at,latitude,longitude,details,vehicle_id,route_id,dispatch_job_id')
          .eq('organization_id', organizationId).order('occurred_at', { ascending: false }).limit(100),
        supabase.from('vehicles')
          .select('id,external_id,registration_number,display_name').eq('organization_id', organizationId),
        supabase.from('transport_routes')
          .select('id,name').eq('organization_id', organizationId),
        supabase.from('dispatch_jobs')
          .select('id,title').eq('organization_id', organizationId),
        supabase.from('road_hazard_events')
          .select('id,hazard_id,event_type,previous_status,current_status,previous_severity,current_severity,created_at')
          .eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(500),
        supabase.from('transport_incident_events')
          .select('id,incident_id,event_type,previous_status,current_status,previous_severity,current_severity,created_at')
          .eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(500),
      ])
    const loadError = hazardResult.error ?? incidentResult.error ?? vehicleResult.error ??
      routeResult.error ?? jobResult.error ?? hazardEventResult.error ?? incidentEventResult.error
    if (loadError) {
      setError(messageOf(loadError))
    } else {
      setHazards((hazardResult.data ?? []) as RoadHazard[])
      setIncidents((incidentResult.data ?? []) as TransportIncident[])
      setVehicles((vehicleResult.data ?? []).map((vehicle) => ({
        id: vehicle.id,
        label: [vehicle.display_name, vehicle.registration_number, vehicle.external_id].filter(Boolean).join(' · '),
      })))
      setRoutes((routeResult.data ?? []).map((route) => ({ id: route.id, label: route.name })))
      setJobs((jobResult.data ?? []).map((job) => ({ id: job.id, label: job.title })))
      setHazardEvents((hazardEventResult.data ?? []) as RecordEvent[])
      setIncidentEvents((incidentEventResult.data ?? []) as RecordEvent[])
    }
    setLoading(false)
  }, [organizationId])

  useEffect(() => {
    const timer = window.setTimeout(() => { void reload() }, 0)
    return () => window.clearTimeout(timer)
  }, [reload])

  const createRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!supabase || !canManage || saving) return
    const lat = latitude.trim() ? Number(latitude) : Number.NaN
    const lng = longitude.trim() ? Number(longitude) : Number.NaN
    if (!title.trim()) {
      setError('Enter a title before recording this item.')
      return
    }
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
        !Number.isFinite(lng) || lng < -180 || lng > 180) {
      setError('Enter a valid latitude from -90 to 90 and longitude from -180 to 180.')
      return
    }
    setSaving(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const { data: authData, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!authData.user) throw new Error('Your session has expired. Sign in again before recording an item.')
      const common = {
        organization_id: organizationId,
        title: title.trim(),
        category,
        severity,
        latitude: lat,
        longitude: lng,
        source_type: 'manual',
        details: details.trim(),
        created_by: authData.user.id,
      }
      if (kind === 'hazard') {
        const { error: insertError } = await supabase.from('road_hazards').insert({
          ...common,
          status: 'active',
          observed_at: new Date().toISOString(),
          route_id: routeId || null,
          dispatch_job_id: dispatchJobId || null,
        })
        if (insertError) throw insertError
      } else {
        const { error: insertError } = await supabase.from('transport_incidents').insert({
          ...common,
          status: 'open',
          occurred_at: new Date().toISOString(),
          vehicle_id: vehicleId || null,
          route_id: routeId || null,
          dispatch_job_id: dispatchJobId || null,
        })
        if (insertError) throw insertError
      }
      setTitle('')
      setDetails('')
      setLatitude('')
      setLongitude('')
      setVehicleId('')
      setRouteId('')
      setDispatchJobId('')
      setNotice(`${kind === 'hazard' ? 'Hazard' : 'Incident'} saved to this organization.`)
      await reload()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setSaving(false)
    }
  }

  const updateRecord = async (
    recordKind: RecordKind,
    id: string,
    patch: { status?: HazardStatus | IncidentStatus; severity?: Severity },
  ) => {
    if (!supabase || !canManage || busyRecord) return
    setBusyRecord(id)
    setError(undefined)
    setNotice(undefined)
    try {
      const table = recordKind === 'hazard' ? 'road_hazards' : 'transport_incidents'
      const isResolved = patch.status === 'resolved'
      const { data, error: updateError } = await supabase.from(table)
        .update({
          ...patch,
          ...(patch.status ? { resolved_at: isResolved ? new Date().toISOString() : null } : {}),
        })
        .eq('organization_id', organizationId)
        .eq('id', id)
        .select('id')
        .maybeSingle()
      if (updateError) throw updateError
      if (!data) throw new Error('This item was not updated. Confirm that you still have access to this organization and try again.')
      setNotice(`${recordKind === 'hazard' ? 'Hazard' : 'Incident'} updated.`)
      await reload()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusyRecord(undefined)
    }
  }

  return (
    <div className="hazard-incident-page">
      <header className="hazard-incident-heading">
        <div>
          <span>ALERTS / PERSISTED RECORDS</span>
          <h2>Hazards & incidents</h2>
          <p>Organization records are persisted separately from simulated hazard analysis.</p>
        </div>
        <button className="hazard-incident-reload" disabled={loading} onClick={() => { void reload() }} type="button">
          {loading ? <LoaderCircle className="hazard-incident-spinner" size={15} /> : 'Refresh'}
        </button>
      </header>
      {error && <div className="hazard-incident-alert hazard-incident-alert--error" role="alert"><CircleAlert size={16} />{error}</div>}
      {notice && <div className="hazard-incident-alert hazard-incident-alert--success" role="status">{notice}</div>}

      {canManage && (
        <form className="hazard-incident-create" onSubmit={(event) => { void createRecord(event) }}>
          <label>Record type
            <select value={kind} onChange={(event) => {
              setKind(event.target.value as RecordKind)
              setCategory('other')
            }}>
              <option value="hazard">Road hazard</option><option value="incident">Transportation incident</option>
            </select>
          </label>
          <label>Title
            <input aria-required="true" maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)}
              placeholder="Describe the observed condition" />
          </label>
          <label>Category
            <select value={category} onChange={(event) => setCategory(event.target.value)}>
              {(kind === 'hazard'
                ? ['roadwork', 'obstruction', 'closure', 'weather', 'collision', 'other']
                : ['collision', 'breakdown', 'road_closure', 'weather', 'security', 'other'])
                .map((option) => <option key={option} value={option}>{option.replaceAll('_', ' ')}</option>)}
            </select>
          </label>
          <label>Severity
            <select value={severity} onChange={(event) => setSeverity(event.target.value as Severity)}>
              {severityOptions.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label>Latitude
            <input aria-label="Latitude" aria-required="true" step="any" type="number" value={latitude}
              onChange={(event) => setLatitude(event.target.value)} placeholder="37.7749" />
          </label>
          <label>Longitude
            <input aria-label="Longitude" aria-required="true" step="any" type="number" value={longitude}
              onChange={(event) => setLongitude(event.target.value)} placeholder="-122.4194" />
          </label>
          {kind === 'incident' && <label>Related vehicle
            <select value={vehicleId} onChange={(event) => setVehicleId(event.target.value)}>
              <option value="">No vehicle linked</option>
              {vehicles.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>}
          <label>Related route
            <select value={routeId} onChange={(event) => setRouteId(event.target.value)}>
              <option value="">No route linked</option>
              {routes.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label>Dispatch job
            <select value={dispatchJobId} onChange={(event) => setDispatchJobId(event.target.value)}>
              <option value="">No dispatch job linked</option>
              {jobs.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label className="hazard-incident-details-field">Details
            <textarea maxLength={2000} rows={2} value={details} onChange={(event) => setDetails(event.target.value)}
              placeholder="Add context and any action taken (optional)" />
          </label>
          <button disabled={saving} type="submit">
            {saving ? <><LoaderCircle className="hazard-incident-spinner" size={15} />Saving…</> : <><Plus size={15} />Record {kind === 'hazard' ? 'hazard' : 'incident'}</>}
          </button>
        </form>
      )}

      {loading ? (
        <div className="hazard-incident-state"><LoaderCircle className="hazard-incident-spinner" size={18} />Loading organization records…</div>
      ) : (
        <div className="hazard-incident-grid">
          <section>
            <div className="hazard-incident-section-heading"><ShieldAlert size={18} /><div><span>ROAD CONDITIONS</span><h3>Persisted hazards</h3></div><b>{hazards.length}</b></div>
            {hazards.length === 0 ? <div className="hazard-incident-empty">No persisted hazards. Simulated detections are not saved as operational records.</div> :
              hazards.map((record) => (
                <RecordCard
                  key={record.id}
                  record={record}
                  events={hazardEvents.filter((item) => item.hazard_id === record.id)}
                  canManage={canManage}
                  busy={busyRecord === record.id}
                  relatedVehicle={null}
                  relatedRoute={referenceLabel(routes, record.route_id)}
                  relatedJob={referenceLabel(jobs, record.dispatch_job_id)}
                  onStatusChange={(status) => { void updateRecord('hazard', record.id, { status: status as HazardStatus }) }}
                  onSeverityChange={(nextSeverity) => { void updateRecord('hazard', record.id, { severity: nextSeverity }) }}
                />
              ))}
          </section>
          <section>
            <div className="hazard-incident-section-heading"><ShieldAlert size={18} /><div><span>OPERATIONS</span><h3>Transportation incidents</h3></div><b>{incidents.length}</b></div>
            {incidents.length === 0 ? <div className="hazard-incident-empty">No persisted incidents. Session alerts are not automatically incidents.</div> :
              incidents.map((record) => (
                <RecordCard
                  key={record.id}
                  record={record}
                  events={incidentEvents.filter((item) => item.incident_id === record.id)}
                  canManage={canManage}
                  busy={busyRecord === record.id}
                  relatedVehicle={referenceLabel(vehicles, record.vehicle_id)}
                  relatedRoute={referenceLabel(routes, record.route_id)}
                  relatedJob={referenceLabel(jobs, record.dispatch_job_id)}
                  onStatusChange={(status) => { void updateRecord('incident', record.id, { status: status as IncidentStatus }) }}
                  onSeverityChange={(nextSeverity) => { void updateRecord('incident', record.id, { severity: nextSeverity }) }}
                />
              ))}
          </section>
        </div>
      )}
    </div>
  )
}

function RecordCard({
  record,
  events,
  canManage,
  busy,
  relatedVehicle,
  relatedRoute,
  relatedJob,
  onStatusChange,
  onSeverityChange,
}: {
  record: RoadHazard | TransportIncident
  events: RecordEvent[]
  canManage: boolean
  busy: boolean
  relatedVehicle: string | null
  relatedRoute: string
  relatedJob: string
  onStatusChange: (status: string) => void
  onSeverityChange: (severity: Severity) => void
}) {
  const isHazard = 'observed_at' in record
  const statuses = isHazard ? hazardStatuses : incidentStatuses
  const recordedAt = isHazard ? record.observed_at : record.occurred_at
  return (
    <article className={`hazard-incident-row hazard-incident-row--${record.severity}`}>
      <div className="hazard-incident-record-main">
        <strong>{record.title}</strong>
        <span>{record.category.replaceAll('_', ' ')} · {record.source_type} · {new Date(recordedAt).toLocaleString()}</span>
        <div className="hazard-incident-record-controls">
          {canManage ? <>
            <label>Severity
              <select aria-label={`Severity for ${record.title}`} disabled={busy} value={record.severity}
                onChange={(event) => onSeverityChange(event.target.value as Severity)}>
                {severityOptions.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
            <label>Status
              <select aria-label={`Status for ${record.title}`} disabled={busy} value={record.status}
                onChange={(event) => onStatusChange(event.target.value)}>
                {statuses.map((option) => <option key={option} value={option}>{option.replaceAll('_', ' ')}</option>)}
              </select>
            </label>
          </> : <em className={`hazard-incident-status hazard-incident-status--${record.status}`}>{record.status}</em>}
          {busy && <LoaderCircle className="hazard-incident-spinner" size={14} />}
        </div>
        <details className="hazard-incident-record-details">
          <summary>View details & history</summary>
          <p>{record.details || 'No additional details recorded.'}</p>
          <span>Location: {record.latitude?.toFixed(5) ?? '—'}, {record.longitude?.toFixed(5) ?? '—'}</span>
          {relatedVehicle !== null && <span>Vehicle: {relatedVehicle}</span>}
          <span>Route: {relatedRoute}</span><span>Dispatch: {relatedJob}</span>
          <strong>History</strong>
          {events.length ? events.map((item) => (
            <span className="hazard-incident-history-event" key={item.id}>
              {formatRecordEvent(item)}
            </span>
          )) : <span>History is not available.</span>}
        </details>
      </div>
      <em className={`hazard-incident-status hazard-incident-status--${record.status}`} aria-hidden="true">
        {record.status}
      </em>
    </article>
  )
}
