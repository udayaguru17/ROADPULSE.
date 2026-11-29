import { useEffect, useState, type FormEvent } from 'react'
import {
  Activity,
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleCheck,
  Clock3,
  Link2,
  LoaderCircle,
  Plus,
  Radio,
  RefreshCw,
  Trash2,
  Truck,
  Unplug,
  Upload,
  X,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { OrganizationRole } from '../organizations/organizationContext'
import {
  MAX_TELEMETRY_IMPORT_FILE_BYTES,
  parseTelemetryFileContents,
} from '../telemetry/telemetryFileImport.ts'
import {
  MAX_UNIVERSAL_TELEMETRY_RECORDS,
  type UniversalTelemetryIngestionResult,
} from '../telemetry/universalTelemetryIngestion.ts'
import './IntegrationsPage.css'

const MAX_TEST_RECORDS = 100
const integrationColumns = 'id, organization_id, name, adapter_key, status, last_tested_at, last_test_status, last_received_at, received_observation_count, created_at'
const vehicleColumns = 'id, external_id, registration_number, display_name, operational_status'

type IntegrationRecord = {
  id: string
  organization_id: string
  name: string
  adapter_key: 'development-test'
  status: 'inactive' | 'active' | 'needs_attention'
  last_tested_at: string | null
  last_test_status: 'not_tested' | 'passed' | 'needs_mapping' | 'failed'
  last_received_at: string | null
  received_observation_count: number
  created_at: string
}

type VehicleRecord = {
  id: string
  external_id: string
  registration_number: string
  display_name: string | null
  operational_status: 'active' | 'maintenance' | 'inactive'
}

type DeviceMappingRecord = {
  id: string
  integration_id: string
  device_id: string
  vehicle_id: string
}

type IntegrationEventRecord = {
  id: number
  integration_id: string | null
  event_type: string
  message: string
  created_at: string
}

type IntegrationWorkspace = {
  integrations: IntegrationRecord[]
  vehicles: VehicleRecord[]
  mappings: DeviceMappingRecord[]
  events: IntegrationEventRecord[]
}

type SetupTestResult = {
  status: 'passed' | 'needs_mapping'
  mappedDeviceCount: number
  message: string
}

type IntegrationIngestResult = Pick<UniversalTelemetryIngestionResult, 'ingestion' | 'persistence'>

type IntegrationIngestSummary = {
  received: number
  saved: number
  duplicates: number
  rejected: number
  failed: number
  messages: readonly string[]
}

const emptyWorkspace: IntegrationWorkspace = {
  integrations: [],
  vehicles: [],
  mappings: [],
  events: [],
}

function canManage(role: OrganizationRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'dispatcher'
}

function canRemove(role: OrganizationRole): boolean {
  return role === 'owner' || role === 'admin'
}

function messageFrom(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return 'The integration request could not be completed.'
}

async function ingestionErrorMessage(error: unknown): Promise<string> {
  if (typeof error === 'object' && error !== null && 'context' in error && error.context instanceof Response) {
    try {
      const body: unknown = await error.context.clone().json()
      if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
        return ingestionRecoveryMessage(body.error)
      }
    } catch {
      return ingestionRecoveryMessage(messageFrom(error))
    }
  }

  return ingestionRecoveryMessage(messageFrom(error))
}

function ingestionRecoveryMessage(message: string): string {
  if (/not mapped to a registered vehicle/i.test(message)) {
    return `${message} Add this device ID to the mapping above, run the setup check, then retry.`
  }
  if (/integration is not active/i.test(message)) {
    return `${message} Activate the test adapter before sending this file.`
  }
  if (/csv file|json file|file must contain|required columns|unterminated quoted field/i.test(message)) {
    return `${message} Choose a non-empty CSV or JSON file with all required test fields.`
  }
  return `${message} Check the connection and file, then retry. Existing observations are not overwritten.`
}

function ingestionResultMessages(result: IntegrationIngestResult): readonly string[] {
  const decisions = result.ingestion.decisions.filter((decision) => decision.status !== 'accepted')
  const decisionMessages = result.ingestion.decisions.flatMap((decision) =>
    decision.status === 'accepted'
      ? []
      : decision.issues.map((item) => ingestionIssueMessage(item.code, item.message)),
  )
  const decisionIssueMessages = new Set(
    decisions.flatMap((decision) => decision.issues.map((item) => item.message)),
  )
  const persistenceMessages = result.persistence.outcomes.flatMap((outcome) =>
    outcome.status === 'persisted' || !outcome.message || decisionIssueMessages.has(outcome.message)
      ? []
      : [outcome.message],
  )
  return [...new Set([...decisionMessages, ...persistenceMessages])].slice(0, 4)
}

function ingestionIssueMessage(code: string, message: string): string {
  if (code === 'INVALID_LATITUDE' || code === 'INVALID_LONGITUDE' ||
      code === 'INVALID_SPEED' || code === 'INVALID_HEADING' ||
      code === 'INVALID_TIMESTAMP' || code === 'FUTURE_TIMESTAMP' ||
      code === 'STALE_OBSERVATION' || code === 'INVALID_GPS_ACCURACY') {
    return `${message} Correct the value in the file and upload it again.`
  }
  if (code === 'DUPLICATE_PROVIDER_EVENT') {
    return `${message} Existing observations are kept; submit only genuinely new provider event IDs.`
  }
  if (code === 'OUT_OF_ORDER') {
    return `${message} This observation is kept for history and will not replace the vehicle's latest map position.`
  }
  return message
}

async function loadWorkspace(organizationId: string): Promise<IntegrationWorkspace> {
  if (!supabase) throw new Error('Supabase is not configured. Integration settings are unavailable.')

  const [integrationResult, vehicleResult, eventResult] = await Promise.all([
    supabase
      .from('telemetry_integrations')
      .select(integrationColumns)
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false }),
    supabase
      .from('vehicles')
      .select(vehicleColumns)
      .eq('organization_id', organizationId)
      .order('registration_number', { ascending: true }),
    supabase
      .from('telemetry_integration_events')
      .select('id, integration_id, event_type, message, created_at')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(40),
  ])
  if (integrationResult.error) throw integrationResult.error
  if (vehicleResult.error) throw vehicleResult.error
  if (eventResult.error) throw eventResult.error

  const integrations = (integrationResult.data ?? []) as IntegrationRecord[]
  const integrationIds = integrations.map((integration) => integration.id)
  let mappings: DeviceMappingRecord[] = []
  if (integrationIds.length > 0) {
    const mappingResult = await supabase
      .from('telemetry_device_mappings')
      .select('id, integration_id, device_id, vehicle_id')
      .eq('organization_id', organizationId)
      .in('integration_id', integrationIds)
    if (mappingResult.error) throw mappingResult.error
    mappings = (mappingResult.data ?? []) as DeviceMappingRecord[]
  }

  return {
    integrations,
    vehicles: (vehicleResult.data ?? []) as VehicleRecord[],
    mappings,
    events: (eventResult.data ?? []) as IntegrationEventRecord[],
  }
}

export function IntegrationsPage({
  organizationId,
  role,
  onNavigate,
  onShowTestReplay,
}: {
  organizationId: string
  role: OrganizationRole
  onNavigate: (page: string) => void
  onShowTestReplay: () => void
}) {
  const [workspace, setWorkspace] = useState<IntegrationWorkspace>(emptyWorkspace)
  const [loadedOrganizationId, setLoadedOrganizationId] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [refreshToken, setRefreshToken] = useState(0)
  const [name, setName] = useState('Development test adapter')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string>()
  const [createSuccess, setCreateSuccess] = useState<string>()

  useEffect(() => {
    let active = true
    void loadWorkspace(organizationId)
      .then((data) => {
        if (active) {
          setWorkspace(data)
          setLoadedOrganizationId(organizationId)
          setLoadError(undefined)
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadedOrganizationId(organizationId)
          setLoadError(messageFrom(error))
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
          setRefreshing(false)
        }
      })
    return () => { active = false }
  }, [organizationId, refreshToken])

  const refresh = () => {
    setRefreshing(true)
    setLoadError(undefined)
    setRefreshToken((current) => current + 1)
  }
  const workspaceLoading = loading || loadedOrganizationId !== organizationId

  const createTestAdapter = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!supabase) {
      setCreateError('Supabase is not configured.')
      return
    }
    if (!canManage(role)) {
      setCreateError('Your organization role does not allow integration management.')
      return
    }
    const trimmedName = name.trim()
    if (!trimmedName || trimmedName.length > 100) {
      setCreateError('Enter an integration name between 1 and 100 characters.')
      return
    }

    setCreating(true)
    setCreateError(undefined)
    setCreateSuccess(undefined)
    try {
      const { error } = await supabase.from('telemetry_integrations').insert({
        organization_id: organizationId,
        name: trimmedName,
        adapter_key: 'development-test',
      })
      if (error) throw error
      setName('')
      setCreateSuccess('Test adapter added. Map a device, run the setup check, then activate it.')
      refresh()
    } catch (error) {
      setCreateError(messageFrom(error))
    } finally {
      setCreating(false)
    }
  }

  const canWrite = canManage(role)

  return (
    <div className="integrations-page">
      <header className="integrations-heading">
        <div>
          <span className="integrations-eyebrow">WORKSPACE / CONNECTIONS</span>
          <h2>Integrations</h2>
          <p>Connect an approved data source and map its device IDs to your registered vehicles.</p>
        </div>
        <span className="integrations-mode-badge"><Radio size={14} /> DEVELOPMENT ADAPTER ONLY</span>
      </header>

      <div className="integrations-truth-note" role="note">
        <CircleAlert size={18} />
        <p>
          No GPS or telematics provider is connected. The development adapter accepts only
          user-supplied test files and stores them as simulated test replay data—not live vehicle signals.
        </p>
      </div>

      {workspace.vehicles.length === 0 && !workspaceLoading && (
        <div className="integrations-empty-vehicles" role="status">
          <Truck size={20} />
          <div>
            <strong>Register a vehicle before mapping a device</strong>
            <p>Device mappings must point to a vehicle already registered in this organization.</p>
          </div>
          <button type="button" onClick={() => onNavigate('Fleet Management')}>
            Open fleet management <ArrowUpRight size={15} />
          </button>
        </div>
      )}

      <section className="integration-catalog" aria-labelledby="integration-catalog-title">
        <div className="integration-section-heading">
          <div>
            <span>AVAILABLE</span>
            <h3 id="integration-catalog-title">Development test adapter</h3>
          </div>
          <span className="integration-pill integration-pill--test">TEST DATA ONLY</span>
        </div>
        <p className="integration-catalog-copy">
          Use a device-ID CSV or JSON file to validate organization mapping, ingestion, persistence,
          and map retrieval. This setup check does not contact an external service or validate credentials.
        </p>
        {canWrite ? (
          <form className="integration-create-form" onSubmit={(event) => void createTestAdapter(event)}>
            <label>
              Integration name
              <input
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Warehouse test feed"
                value={name}
              />
            </label>
            <button disabled={creating || !name.trim()} type="submit">
              {creating ? <LoaderCircle className="integration-spinner" size={16} /> : <Plus size={16} />}
              Add test adapter
            </button>
          </form>
        ) : (
          <p className="integration-access-note" role="status">
            Only organization owners, admins, and dispatchers can add or manage integrations.
          </p>
        )}
        {createError && <p className="integration-error" role="alert">{createError}</p>}
        {createSuccess && <p className="integration-success" role="status"><Check size={15} />{createSuccess}</p>}
      </section>

      <section className="integration-list-section" aria-labelledby="integration-list-title">
        <div className="integration-section-heading">
          <div>
            <span>ORGANIZATION CONFIGURATION</span>
            <h3 id="integration-list-title">Your integrations</h3>
          </div>
          <button
            aria-label="Refresh integration status"
            className="integration-icon-button"
            disabled={refreshing}
            onClick={refresh}
            type="button"
          >
            <RefreshCw className={refreshing ? 'integration-spinner' : undefined} size={15} />
          </button>
        </div>

        {workspaceLoading ? (
          <div className="integration-state"><LoaderCircle className="integration-spinner" size={18} />Loading integrations…</div>
        ) : loadError ? (
          <div className="integration-state integration-state--error" role="alert">
            <CircleAlert size={18} />
            <div><strong>Integration settings could not be loaded</strong><p>{loadError}</p></div>
            <button type="button" onClick={refresh}>Retry</button>
          </div>
        ) : workspace.integrations.length === 0 ? (
          <div className="integration-state integration-state--empty">
            <Unplug size={19} />
            <div><strong>No integrations configured</strong><p>Add the test adapter above to validate the setup workflow.</p></div>
          </div>
        ) : (
          <div className="integration-cards">
            {workspace.integrations.map((integration) => (
              <IntegrationCard
                key={integration.id}
                integration={integration}
                organizationId={organizationId}
                role={role}
                vehicles={workspace.vehicles}
                mappings={workspace.mappings.filter((mapping) => mapping.integration_id === integration.id)}
                events={workspace.events.filter((item) => item.integration_id === integration.id).slice(0, 6)}
                onRefresh={refresh}
                onShowTestReplay={onShowTestReplay}
              />
            ))}
          </div>
        )}
      </section>

      <section className="integration-provider-note" aria-label="Future provider integrations">
        <Activity size={17} />
        <p>
          Commercial providers are not listed until one is selected and its authentication,
          webhook verification, and credential-storage requirements are reviewed.
        </p>
      </section>
    </div>
  )
}

function IntegrationCard({
  integration,
  organizationId,
  role,
  vehicles,
  mappings,
  events,
  onRefresh,
  onShowTestReplay,
}: {
  integration: IntegrationRecord
  organizationId: string
  role: OrganizationRole
  vehicles: readonly VehicleRecord[]
  mappings: readonly DeviceMappingRecord[]
  events: readonly IntegrationEventRecord[]
  onRefresh: () => void
  onShowTestReplay: () => void
}) {
  const [deviceId, setDeviceId] = useState('')
  const [vehicleId, setVehicleId] = useState('')
  const [mappingBusy, setMappingBusy] = useState(false)
  const [setupBusy, setSetupBusy] = useState(false)
  const [statusBusy, setStatusBusy] = useState(false)
  const [fileBusy, setFileBusy] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [ingestResult, setIngestResult] = useState<IntegrationIngestSummary>()
  const [confirmRemove, setConfirmRemove] = useState(false)

  const manage = canManage(role)
  const mayRemove = canRemove(role)
  const vehicleById = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]))
  const hasReceived = Boolean(integration.last_received_at)
  const ready = integration.last_test_status === 'passed' && mappings.length > 0

  const addMapping = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!supabase || !manage) return
    const normalizedDeviceId = deviceId.trim()
    if (!normalizedDeviceId || normalizedDeviceId.length > 200 || !vehicleId) {
      setError('Enter a device ID (up to 200 characters) and choose a registered vehicle.')
      return
    }
    setMappingBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const { error: insertError } = await supabase.from('telemetry_device_mappings').insert({
        organization_id: organizationId,
        integration_id: integration.id,
        device_id: normalizedDeviceId,
        vehicle_id: vehicleId,
      })
      if (insertError) throw insertError
      setDeviceId('')
      setVehicleId('')
      setNotice('Device mapped. Run the setup check again before activating.')
      onRefresh()
    } catch (caught) {
      setError(messageFrom(caught))
    } finally {
      setMappingBusy(false)
    }
  }

  const removeMapping = async (mapping: DeviceMappingRecord) => {
    if (!supabase || !manage) return
    setError(undefined)
    try {
      const { error: deleteError } = await supabase
        .from('telemetry_device_mappings')
        .delete()
        .eq('organization_id', organizationId)
        .eq('integration_id', integration.id)
        .eq('id', mapping.id)
      if (deleteError) throw deleteError
      setNotice('Mapping removed. The adapter was deactivated and must be tested again.')
      onRefresh()
    } catch (caught) {
      setError(messageFrom(caught))
    }
  }

  const testSetup = async () => {
    if (!supabase || !manage) return
    setSetupBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const { data, error: testError } = await supabase.rpc('test_telemetry_integration', {
        p_integration_id: integration.id,
      })
      if (testError) throw testError
      if (!isSetupTestResult(data)) throw new Error('The setup check returned an unexpected response.')
      setNotice(data.message)
      onRefresh()
    } catch (caught) {
      setError(messageFrom(caught))
    } finally {
      setSetupBusy(false)
    }
  }

  const changeActivation = async () => {
    if (!supabase || !manage) return
    const nextStatus = integration.status === 'active' ? 'inactive' : 'active'
    setStatusBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const { data, error: updateError } = await supabase
        .from('telemetry_integrations')
        .update({ status: nextStatus })
        .eq('organization_id', organizationId)
        .eq('id', integration.id)
        .select('id')
        .maybeSingle()
      if (updateError) throw updateError
      if (!data) throw new Error('The integration was not changed. Check your organization permissions and retry.')
      setNotice(nextStatus === 'active' ? 'Test adapter activated.' : 'Test adapter deactivated.')
      onRefresh()
    } catch (caught) {
      setError(messageFrom(caught))
    } finally {
      setStatusBusy(false)
    }
  }

  const submitTestFile = async () => {
    if (!supabase || !manage || !file) return
    setFileBusy(true)
    setError(undefined)
    setNotice(undefined)
    setIngestResult(undefined)
    const totals = { received: 0, saved: 0, duplicates: 0, rejected: 0, failed: 0 }
    const messages = new Set<string>()
    try {
      if (integration.status !== 'active') {
        throw new Error('Activate the test adapter before submitting observations.')
      }
      if (file.size > MAX_TELEMETRY_IMPORT_FILE_BYTES) {
        throw new RangeError(`Choose a file no larger than ${MAX_TELEMETRY_IMPORT_FILE_BYTES / 1024 / 1024} MB.`)
      }
      const records = parseTelemetryFileContents(await file.text(), file.name, 'deviceId')
      if (records.length > MAX_TEST_RECORDS) {
        throw new RangeError(`A controlled test file may contain at most ${MAX_TEST_RECORDS} observations.`)
      }

      for (let offset = 0; offset < records.length; offset += MAX_UNIVERSAL_TELEMETRY_RECORDS) {
        const batch = records.slice(offset, offset + MAX_UNIVERSAL_TELEMETRY_RECORDS)
        const { data, error: invokeError } = await supabase.functions.invoke<IntegrationIngestResult>(
          'telemetry-ingest',
          {
            body: {
              organizationId,
              integrationId: integration.id,
              mode: 'integration-test',
              records: batch,
            },
          },
        )
        if (invokeError) throw invokeError
        if (!data) throw new Error('The ingestion service returned no result.')
        totals.received += data.persistence.requestedCount
        totals.saved += data.persistence.persistedCount
        totals.duplicates += data.persistence.duplicateCount
        totals.rejected += data.persistence.rejectedCount + data.persistence.unregisteredCount
        totals.failed += data.persistence.failedCount
        for (const message of ingestionResultMessages(data)) messages.add(message)
        setIngestResult({ ...totals, messages: [...messages] })
      }
      onRefresh()
      setNotice(
        totals.saved > 0
          ? `${totals.saved} controlled test observation${totals.saved === 1 ? '' : 's'} saved. They are simulated test data, not live telemetry.`
          : 'No observations were saved. Review the counts and file contents, then retry.',
      )
    } catch (caught) {
      setError(await ingestionErrorMessage(caught))
      setIngestResult({ ...totals, messages: [...messages] })
    } finally {
      setFileBusy(false)
    }
  }

  const deleteIntegration = async () => {
    if (!supabase || !mayRemove) return
    setStatusBusy(true)
    setError(undefined)
    try {
      const { error: deleteError } = await supabase
        .from('telemetry_integrations')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', integration.id)
      if (deleteError) throw deleteError
      onRefresh()
    } catch (caught) {
      setError(messageFrom(caught))
    } finally {
      setStatusBusy(false)
      setConfirmRemove(false)
    }
  }

  return (
    <article className="integration-card">
      <header className="integration-card-header">
        <span className="integration-card-icon"><Radio size={19} /></span>
        <div className="integration-card-name">
          <strong>{integration.name}</strong>
          <span>ROADPULSE development test adapter · no external credentials</span>
        </div>
        <span className={`integration-status integration-status--${integration.status}`}>
          <span />{integration.status === 'active' ? 'Active · test only' : integration.status.replace('_', ' ')}
        </span>
      </header>

      <div className="integration-facts">
        <div><span>SETUP CHECK</span><strong>{integration.last_test_status.replace('_', ' ')}</strong></div>
        <div><span>LAST CHECKED</span><strong>{formatTimestamp(integration.last_tested_at)}</strong></div>
        <div><span>LAST RECEIVED</span><strong>{formatTimestamp(integration.last_received_at)}</strong></div>
        <div><span>OBSERVATIONS</span><strong>{integration.received_observation_count.toLocaleString()}</strong></div>
      </div>

      <section className="integration-card-section">
        <div className="integration-section-heading">
          <div><span>DEVICE SETUP</span><h4>Device-to-vehicle mappings</h4></div>
          <span className="integration-count">{mappings.length}</span>
        </div>
        {mappings.length === 0 ? (
          <div className="integration-inline-empty">
            <Link2 size={16} />
            <span>No device IDs are mapped yet.</span>
          </div>
        ) : (
          <ul className="integration-mapping-list">
            {mappings.map((mapping) => {
              const vehicle = vehicleById.get(mapping.vehicle_id)
              return (
                <li key={mapping.id}>
                  <span><strong>{mapping.device_id}</strong><small>Device ID</small></span>
                  <span><strong>{vehicle?.display_name || vehicle?.registration_number || vehicle?.external_id || 'Vehicle unavailable'}</strong><small>{vehicle?.external_id ?? ''}</small></span>
                  {manage && (
                    <button
                      aria-label={`Remove mapping for ${mapping.device_id}`}
                      className="integration-icon-button integration-icon-button--danger"
                      onClick={() => void removeMapping(mapping)}
                      type="button"
                    ><X size={15} /></button>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        {manage && vehicles.length > 0 && (
          <form className="integration-mapping-form" onSubmit={(event) => void addMapping(event)}>
            <label>
              Provider device ID
              <input
                autoComplete="off"
                maxLength={200}
                onChange={(event) => setDeviceId(event.target.value)}
                placeholder="Enter the ID from your test file"
                value={deviceId}
              />
            </label>
            <label>
              Registered vehicle
              <select onChange={(event) => setVehicleId(event.target.value)} value={vehicleId}>
                <option value="">Choose a vehicle</option>
                {vehicles.map((vehicle) => (
                  <option key={vehicle.id} value={vehicle.id}>
                    {vehicle.display_name || vehicle.registration_number} · {vehicle.external_id}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={mappingBusy || !deviceId.trim() || !vehicleId} type="submit">
              {mappingBusy ? <LoaderCircle className="integration-spinner" size={15} /> : <Plus size={15} />}
              Add mapping
            </button>
          </form>
        )}
        {manage && vehicles.length === 0 && (
          <p className="integration-access-note">Register a vehicle before creating a device mapping.</p>
        )}
      </section>

      <div className="integration-card-actions">
        {manage && (
          <button disabled={setupBusy} onClick={() => void testSetup()} type="button">
            {setupBusy ? <LoaderCircle className="integration-spinner" size={15} /> : <Activity size={15} />}
            Test setup
          </button>
        )}
        {manage && (
          <button
            className={integration.status === 'active' ? 'integration-button--secondary' : 'integration-button--primary'}
            disabled={statusBusy || (integration.status !== 'active' && !ready)}
            onClick={() => void changeActivation()}
            type="button"
          >
            {statusBusy ? <LoaderCircle className="integration-spinner" size={15} /> : integration.status === 'active' ? <Unplug size={15} /> : <Check size={15} />}
            {integration.status === 'active' ? 'Deactivate' : 'Activate'}
          </button>
        )}
        {mayRemove && !confirmRemove && (
          <button
            aria-label={`Remove ${integration.name}`}
            className="integration-button--quiet"
            disabled={statusBusy}
            onClick={() => setConfirmRemove(true)}
            type="button"
          ><Trash2 size={15} />Remove</button>
        )}
        {confirmRemove && (
          <span className="integration-confirm-remove">
            Remove this adapter? Stored telemetry history remains.
            <button disabled={statusBusy} onClick={() => void deleteIntegration()} type="button">Confirm</button>
            <button onClick={() => setConfirmRemove(false)} type="button">Cancel</button>
          </span>
        )}
      </div>

      {notice && <p className="integration-success" role="status"><CircleCheck size={15} />{notice}</p>}
      {error && <p className="integration-error" role="alert"><CircleAlert size={15} />{error}</p>}

      {integration.status === 'active' && (
        <section className="integration-test-input">
          <div className="integration-section-heading">
            <div><span>CONTROLLED INPUT</span><h4>Send test observations</h4></div>
            <span className="integration-pill integration-pill--test">SIMULATED</span>
          </div>
          <p>
            Upload a CSV or JSON file containing mapped <code>deviceId</code> values.
            Coordinates and readings must be supplied by you; ROADPULSE does not generate them.
          </p>
          <label className="integration-file-input">
            <Upload size={15} />
            <span>{file?.name ?? 'Choose a CSV or JSON file'}</span>
            <input
              accept=".csv,.json,application/json,text/csv"
              disabled={fileBusy}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null)
                setIngestResult(undefined)
                setError(undefined)
                setNotice(undefined)
              }}
              type="file"
            />
          </label>
          <p className="integration-format-hint">
            Required test fields: deviceId, eventTimestamp, latitude, longitude, speedKph, providerEventId.
            CSV/JSON timestamps may be ISO strings or epoch milliseconds. Up to {MAX_TEST_RECORDS} records, 2 MB.
          </p>
          <div className="integration-test-actions">
            <button disabled={!file || fileBusy} onClick={() => void submitTestFile()} type="button">
              {fileBusy ? <LoaderCircle className="integration-spinner" size={15} /> : <Upload size={15} />}
              {fileBusy ? 'Sending test data…' : 'Send test data'}
            </button>
            {hasReceived && (
              <button className="integration-button--secondary" onClick={onShowTestReplay} type="button">
                View test data on map <ArrowUpRight size={15} />
              </button>
            )}
          </div>
          {ingestResult && (
            <div className="integration-ingest-result" role="status">
              <strong>{ingestResult.saved} of {ingestResult.received} observations saved</strong>
              <span>{ingestResult.duplicates} duplicates · {ingestResult.rejected} rejected · {ingestResult.failed} write failures</span>
              {ingestResult.messages.length > 0 && (
                <ul className="integration-ingest-messages">
                  {ingestResult.messages.map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {events.length > 0 && (
        <details className="integration-event-log">
          <summary><Clock3 size={15} /> Recent activity <span>{events.length}</span></summary>
          <ul>
            {events.map((event) => (
              <li key={event.id}>
                <span><strong>{formatEventType(event.event_type)}</strong><small>{event.message}</small></span>
                <time dateTime={event.created_at}>{formatTimestamp(event.created_at)}</time>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  )
}

function isSetupTestResult(value: unknown): value is SetupTestResult {
  if (typeof value !== 'object' || value === null) return false
  const result = value as Record<string, unknown>
  return (result.status === 'passed' || result.status === 'needs_mapping') &&
    typeof result.mappedDeviceCount === 'number' &&
    Number.isInteger(result.mappedDeviceCount) &&
    typeof result.message === 'string'
}

function formatTimestamp(value: string | null): string {
  if (!value) return 'Not yet'
  const timestamp = new Date(value)
  return Number.isNaN(timestamp.getTime()) ? 'Unknown' : timestamp.toLocaleString()
}

function formatEventType(value: string): string {
  return value.split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}
