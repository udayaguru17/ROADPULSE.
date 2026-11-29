import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Building2, CircleAlert, LoaderCircle, Pencil, Plus, Trash2, Truck, X } from 'lucide-react'
import { SimulationTelemetryAdapter } from '../engine/simulationTelemetryAdapter'
import { TelemetryPipeline } from '../engine/telemetryPipeline'
import { supabase } from '../lib/supabase'
import type { OrganizationRole } from '../organizations/organizationContext'
import type { SimulationSnapshot } from '../types/mobility'
import {
  operationalStatuses,
  toVehicleInsert,
  type VehicleDraft,
  type VehicleInsert,
} from '../fleets/vehicleValues'
import { SupabaseTelemetryPersistenceAdapter } from '../telemetry/supabaseTelemetryPersistence'
import './FleetManagementPage.css'

type FleetRecord = {
  id: string
  organization_id: string
  name: string
  description: string | null
  updated_at: string
}

type VehicleRecord = VehicleInsert & {
  id: string
  created_at: string
  updated_at: string
}

type FleetManagementPageProps = {
  organizationId: string
  role: OrganizationRole
  simulationSnapshot: SimulationSnapshot
}

const fleetColumns = 'id, organization_id, name, description, updated_at'
const vehicleColumns = 'id, organization_id, fleet_id, external_id, registration_number, display_name, vehicle_type, make, model, operational_status, created_at, updated_at'

const emptyVehicleDraft: VehicleDraft = {
  fleetId: '',
  registrationNumber: '',
  make: '',
  model: '',
  vehicleType: '',
  operationalStatus: 'active',
}

function errorDetails(error: unknown): { code: string | null; message: string } {
  if (typeof error === 'object' && error !== null) {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : null
    const message = 'message' in error && typeof error.message === 'string'
      ? error.message
      : 'An unexpected database error occurred.'

    return { code, message }
  }

  return { code: null, message: 'An unexpected database error occurred.' }
}

function actionErrorMessage(error: unknown): string {
  const { code, message } = errorDetails(error)
  if (code === '23505') return 'That registration number is already in use in this organization.'
  if (code === '23503') return 'The selected fleet is no longer available. Refresh and try again.'
  if (code === '42501') return 'Your organization role does not allow this change.'
  return message
}

function canManage(role: OrganizationRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'dispatcher'
}

function canDelete(role: OrganizationRole): boolean {
  return role === 'owner' || role === 'admin'
}

async function fetchOrganizationRecords(organizationId: string): Promise<{
  fleets: FleetRecord[]
  vehicles: VehicleRecord[]
}> {
  if (!supabase) {
    throw new Error('Supabase is not configured. Set the frontend Supabase environment variables to load organization records.')
  }

  const [fleetResult, vehicleResult] = await Promise.all([
    supabase
      .from('fleets')
      .select(fleetColumns)
      .eq('organization_id', organizationId)
      .order('name', { ascending: true }),
    supabase
      .from('vehicles')
      .select(vehicleColumns)
      .eq('organization_id', organizationId)
      .order('registration_number', { ascending: true }),
  ])

  if (fleetResult.error) throw fleetResult.error
  if (vehicleResult.error) throw vehicleResult.error

  return { fleets: fleetResult.data, vehicles: vehicleResult.data }
}

export function FleetManagementPage({
  organizationId,
  role,
  simulationSnapshot,
}: FleetManagementPageProps) {
  const [fleets, setFleets] = useState<FleetRecord[]>([])
  const [vehicles, setVehicles] = useState<VehicleRecord[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [fleetError, setFleetError] = useState<string | null>(null)
  const [vehicleError, setVehicleError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [fleetName, setFleetName] = useState('')
  const [fleetDescription, setFleetDescription] = useState('')
  const [editingFleetId, setEditingFleetId] = useState<string | null>(null)
  const [vehicleDraft, setVehicleDraft] = useState<VehicleDraft>(emptyVehicleDraft)
  const [editingVehicleId, setEditingVehicleId] = useState<string | null>(null)
  const [isSavingFleet, setIsSavingFleet] = useState(false)
  const [isSavingVehicle, setIsSavingVehicle] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [demoPersistenceOptIn, setDemoPersistenceOptIn] = useState(false)
  const [demoVehicleId, setDemoVehicleId] = useState('')
  const [isPersistingDemo, setIsPersistingDemo] = useState(false)
  const [demoPersistenceMessage, setDemoPersistenceMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const hasManageAccess = canManage(role)
  const hasDeleteAccess = canDelete(role)
  const fleetNames = useMemo(() => new Map(fleets.map((fleet) => [fleet.id, fleet.name])), [fleets])
  const simulatedVehicleIds = useMemo(
    () => new Set(simulationSnapshot.vehicles.map((vehicle) => vehicle.id)),
    [simulationSnapshot.vehicles],
  )
  const demoEligibleVehicles = vehicles.filter((vehicle) => simulatedVehicleIds.has(vehicle.external_id))
  const selectedDemoVehicle = demoEligibleVehicles.find((vehicle) => vehicle.id === demoVehicleId)
  const activeVehicleCount = vehicles.filter((vehicle) => vehicle.operational_status === 'active').length

  useEffect(() => {
    let active = true
    void fetchOrganizationRecords(organizationId)
      .then((records) => {
        if (!active) return
        setFleets(records.fleets)
        setVehicles(records.vehicles)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (active) setLoadError(errorDetails(error).message)
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => { active = false }
  }, [organizationId])

  const reloadRecords = async () => {
    setIsLoading(true)
    setLoadError(null)
    try {
      const records = await fetchOrganizationRecords(organizationId)
      setFleets(records.fleets)
      setVehicles(records.vehicles)
    } catch (error) {
      setLoadError(errorDetails(error).message)
    } finally {
      setIsLoading(false)
    }
  }

  const resetFleetForm = () => {
    setEditingFleetId(null)
    setFleetName('')
    setFleetDescription('')
    setFleetError(null)
  }

  const resetVehicleForm = () => {
    setEditingVehicleId(null)
    setVehicleDraft(emptyVehicleDraft)
    setVehicleError(null)
  }

  const saveFleet = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setFleetError(null)
    setNotice(null)

    const name = fleetName.trim()
    if (!name) {
      setFleetError('Enter a fleet name.')
      return
    }
    if (!hasManageAccess) {
      setFleetError('Your organization role does not allow fleet changes.')
      return
    }
    if (!supabase) {
      setFleetError('Supabase is not configured.')
      return
    }

    setIsSavingFleet(true)
    try {
      const result = editingFleetId
        ? await supabase
            .from('fleets')
            .update({
              name,
              description: fleetDescription.trim() || null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', editingFleetId)
            .eq('organization_id', organizationId)
            .select(fleetColumns)
            .single()
        : await supabase
            .from('fleets')
            .insert({
              organization_id: organizationId,
              name,
              description: fleetDescription.trim() || null,
            })
            .select(fleetColumns)
            .single()

      if (result.error) throw result.error
      const savedFleet = result.data
      setFleets((current) => editingFleetId
        ? current.map((fleet) => fleet.id === savedFleet.id ? savedFleet : fleet)
        : [...current, savedFleet].sort((left, right) => left.name.localeCompare(right.name)))
      setNotice(editingFleetId ? 'Fleet details updated.' : 'Fleet created.')
      resetFleetForm()
    } catch (error) {
      setFleetError(actionErrorMessage(error))
    } finally {
      setIsSavingFleet(false)
    }
  }

  const editFleet = (fleet: FleetRecord) => {
    setEditingFleetId(fleet.id)
    setFleetName(fleet.name)
    setFleetDescription(fleet.description ?? '')
    setFleetError(null)
    setNotice(null)
  }

  const deleteFleet = async (fleet: FleetRecord) => {
    const assignedCount = vehicles.filter((vehicle) => vehicle.fleet_id === fleet.id).length
    if (assignedCount > 0) {
      setFleetError('Reassign or delete this fleet’s vehicles before deleting the fleet.')
      return
    }
    if (!hasDeleteAccess || !supabase) {
      setFleetError('Your organization role does not allow deleting fleets.')
      return
    }
    if (!window.confirm(`Delete the empty fleet “${fleet.name}”?`)) return

    setDeletingId(fleet.id)
    setFleetError(null)
    setNotice(null)
    try {
      const { data, error } = await supabase
        .from('fleets')
        .delete()
        .eq('id', fleet.id)
        .eq('organization_id', organizationId)
        .select('id')
        .maybeSingle()

      if (error) throw error
      if (!data) throw new Error('Fleet was not deleted. Check your organization access and try again.')
      setFleets((current) => current.filter((item) => item.id !== fleet.id))
      if (editingFleetId === fleet.id) resetFleetForm()
      setNotice('Fleet deleted.')
    } catch (error) {
      setFleetError(actionErrorMessage(error))
    } finally {
      setDeletingId(null)
    }
  }

  const saveVehicle = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setVehicleError(null)
    setNotice(null)

    const registrationNumber = vehicleDraft.registrationNumber.trim()
    const vehicleType = vehicleDraft.vehicleType.trim()
    if (!registrationNumber) {
      setVehicleError('Enter a registration number.')
      return
    }
    if (!vehicleType) {
      setVehicleError('Enter a vehicle type.')
      return
    }
    if (!vehicleDraft.fleetId || !fleets.some((fleet) => fleet.id === vehicleDraft.fleetId)) {
      setVehicleError('Select a fleet in this organization.')
      return
    }
    if (!hasManageAccess) {
      setVehicleError('Your organization role does not allow vehicle changes.')
      return
    }
    if (!supabase) {
      setVehicleError('Supabase is not configured.')
      return
    }

    setIsSavingVehicle(true)
    try {
      const payload: VehicleInsert = toVehicleInsert(organizationId, vehicleDraft)
      const result = editingVehicleId
        ? await supabase
            .from('vehicles')
            .update({ ...payload, updated_at: new Date().toISOString() })
            .eq('id', editingVehicleId)
            .eq('organization_id', organizationId)
            .select(vehicleColumns)
            .single()
        : await supabase
            .from('vehicles')
            .insert(payload)
            .select(vehicleColumns)
            .single()

      if (result.error) throw result.error
      const savedVehicle = result.data
      setVehicles((current) => editingVehicleId
        ? current.map((vehicle) => vehicle.id === savedVehicle.id ? savedVehicle : vehicle)
        : [...current, savedVehicle].sort((left, right) =>
            left.registration_number.localeCompare(right.registration_number))
      )
      setNotice(editingVehicleId ? 'Vehicle details updated.' : 'Vehicle created and assigned to its fleet.')
      resetVehicleForm()
    } catch (error) {
      setVehicleError(actionErrorMessage(error))
    } finally {
      setIsSavingVehicle(false)
    }
  }

  const editVehicle = (vehicle: VehicleRecord) => {
    setEditingVehicleId(vehicle.id)
    setVehicleDraft({
      fleetId: vehicle.fleet_id,
      registrationNumber: vehicle.registration_number,
      make: vehicle.make ?? '',
      model: vehicle.model ?? '',
      vehicleType: vehicle.vehicle_type,
      operationalStatus: vehicle.operational_status,
    })
    setVehicleError(null)
    setNotice(null)
  }

  const deleteVehicle = async (vehicle: VehicleRecord) => {
    if (!hasDeleteAccess || !supabase) {
      setVehicleError('Your organization role does not allow deleting vehicles.')
      return
    }
    if (!window.confirm(`Delete vehicle “${vehicle.registration_number}”?`)) return

    setDeletingId(vehicle.id)
    setVehicleError(null)
    setNotice(null)
    try {
      const { data, error } = await supabase
        .from('vehicles')
        .delete()
        .eq('id', vehicle.id)
        .eq('organization_id', organizationId)
        .select('id')
        .maybeSingle()

      if (error) throw error
      if (!data) throw new Error('Vehicle was not deleted. Check your organization access and try again.')
      setVehicles((current) => current.filter((item) => item.id !== vehicle.id))
      if (editingVehicleId === vehicle.id) resetVehicleForm()
      setNotice('Vehicle deleted.')
    } catch (error) {
      setVehicleError(actionErrorMessage(error))
    } finally {
      setDeletingId(null)
    }
  }

  const updateVehicleDraft = <K extends keyof VehicleDraft>(key: K, value: VehicleDraft[K]) => {
    setVehicleDraft((current) => ({ ...current, [key]: value }))
  }

  const persistOneDemoSample = async () => {
    setDemoPersistenceMessage(null)
    if (!demoPersistenceOptIn) {
      setDemoPersistenceMessage({ kind: 'error', text: 'Enable the demo-persistence opt-in before writing simulated telemetry.' })
      return
    }
    if (!selectedDemoVehicle) {
      setDemoPersistenceMessage({ kind: 'error', text: 'Select a registered vehicle that matches a simulated vehicle ID.' })
      return
    }

    const simulatedVehicle = simulationSnapshot.vehicles.find(
      (vehicle) => vehicle.id === selectedDemoVehicle.external_id,
    )
    const simulationProvenance = simulatedVehicle?.provenance?.simulation
    if (
      !simulatedVehicle ||
      simulatedVehicle.provenance?.sourceType !== 'simulation' ||
      !simulationProvenance
    ) {
      setDemoPersistenceMessage({ kind: 'error', text: 'The selected vehicle has no valid simulated provenance.' })
      return
    }

    setIsPersistingDemo(true)
    try {
      const simulationAdapter = new SimulationTelemetryAdapter({
        sourceId: simulatedVehicle.provenance.sourceId,
        scenarioId: simulationProvenance.scenarioId,
        seed: simulationProvenance.seed,
      })
      const observation = simulationAdapter.normalize(simulatedVehicle, {
        ingestionTimestampMs: Date.now(),
        simulationTick: simulationSnapshot.tick,
      })
      const pipelineReport = new TelemetryPipeline({
        maximumObservationAgeMs: 24 * 60 * 60_000,
      }).ingestBatch([observation])
      const persistenceReport = await new SupabaseTelemetryPersistenceAdapter().persistAccepted(
        organizationId,
        pipelineReport,
        { allowSimulation: true },
      )
      const outcome = persistenceReport.outcomes[0]
      if (persistenceReport.persistedCount > 0) {
        setDemoPersistenceMessage({
          kind: 'success',
          text: `One SIMULATED observation was saved for ${selectedDemoVehicle.registration_number}.`,
        })
      } else {
        setDemoPersistenceMessage({
          kind: 'error',
          text: outcome?.message ?? 'The simulated observation was not persisted.',
        })
      }
    } catch (error) {
      setDemoPersistenceMessage({ kind: 'error', text: errorDetails(error).message })
    } finally {
      setIsPersistingDemo(false)
    }
  }

  return (
    <div className="fleet-management-page">
      <header className="fleet-page-heading">
        <div>
          <span>ORGANIZATION / ASSETS</span>
          <h2>Fleet management</h2>
          <p>Manage this organization’s database fleets and vehicles. These records are separate from simulated vehicles.</p>
        </div>
        <strong className={`fleet-role-badge${hasManageAccess ? '' : ' fleet-role-badge--readonly'}`}>
          {role} · {hasManageAccess ? 'manage access' : 'read only'}
        </strong>
      </header>

      {notice && <p className="fleet-notice" role="status">{notice}</p>}

      <section className="fleet-summary" aria-label="Organization asset summary">
        <article><span>Fleets</span><strong>{isLoading ? '—' : fleets.length}</strong></article>
        <article><span>Database vehicles</span><strong>{isLoading ? '—' : vehicles.length}</strong></article>
        <article><span>Operational</span><strong>{isLoading ? '—' : activeVehicleCount}</strong></article>
      </section>

      {loadError ? (
        <section className="fleet-load-error" role="alert">
          <CircleAlert size={18} />
          <div><strong>Organization records could not be loaded</strong><p>{loadError}</p></div>
          <button
            className="fleet-button fleet-button--secondary"
            onClick={() => {
              setIsLoading(true)
              setLoadError(null)
              void reloadRecords()
            }}
            type="button"
          >Retry</button>
        </section>
      ) : isLoading ? (
        <div className="fleet-loading" role="status"><LoaderCircle size={17} /> Loading organization fleets and vehicles…</div>
      ) : (
        <div className="fleet-sections">
          <section className="fleet-section" aria-labelledby="fleets-heading">
            <div className="fleet-section-heading">
              <div><span>ORGANIZATION ASSETS</span><h3 id="fleets-heading">Fleets</h3></div>
              <small>{fleets.length} {fleets.length === 1 ? 'fleet' : 'fleets'}</small>
            </div>

            {hasManageAccess ? (
              <form className="fleet-form" onSubmit={(event) => { void saveFleet(event) }}>
                <h4>{editingFleetId ? 'Edit fleet' : 'Create fleet'}</h4>
                <label htmlFor="fleet-name">Fleet name</label>
                <input
                  autoComplete="organization"
                  id="fleet-name"
                  maxLength={120}
                  onChange={(event) => setFleetName(event.target.value)}
                  placeholder="e.g. North Region"
                  required
                  value={fleetName}
                />
                <label htmlFor="fleet-description">Description <span>(optional)</span></label>
                <textarea
                  id="fleet-description"
                  maxLength={500}
                  onChange={(event) => setFleetDescription(event.target.value)}
                  placeholder="Operational group or service area"
                  rows={2}
                  value={fleetDescription}
                />
                {fleetError && <p className="fleet-error" role="alert">{fleetError}</p>}
                <div className="fleet-form-actions">
                  <button className="fleet-button fleet-button--primary" disabled={isSavingFleet} type="submit">
                    {isSavingFleet ? <LoaderCircle size={14} className="fleet-spinner" /> : <Plus size={14} />}
                    {isSavingFleet ? 'Saving…' : editingFleetId ? 'Save fleet' : 'Create fleet'}
                  </button>
                  {editingFleetId && (
                    <button className="fleet-button fleet-button--secondary" onClick={resetFleetForm} type="button">
                      <X size={14} /> Cancel
                    </button>
                  )}
                </div>
              </form>
            ) : (
              <p className="fleet-access-note">Your organization role can view fleets but cannot create or edit them.</p>
            )}

            {fleets.length === 0 ? (
              <div className="fleet-empty"><Building2 size={20} /><strong>No fleets yet</strong><span>Create a fleet before registering vehicles.</span></div>
            ) : (
              <div className="fleet-list">
                {fleets.map((fleet) => {
                  const assignedCount = vehicles.filter((vehicle) => vehicle.fleet_id === fleet.id).length
                  return (
                    <article className="fleet-row" key={fleet.id}>
                      <div className="fleet-row-icon"><Building2 size={16} /></div>
                      <div className="fleet-row-copy">
                        <strong>{fleet.name}</strong>
                        <span>{fleet.description || 'No description'}</span>
                        <small>{assignedCount} assigned {assignedCount === 1 ? 'vehicle' : 'vehicles'}</small>
                      </div>
                      {hasManageAccess && (
                        <div className="fleet-row-actions">
                          <button aria-label={`Edit fleet ${fleet.name}`} className="fleet-icon-button" onClick={() => editFleet(fleet)} type="button"><Pencil size={14} /></button>
                          {hasDeleteAccess && (
                            <button
                              aria-label={`Delete fleet ${fleet.name}`}
                              className="fleet-icon-button fleet-icon-button--danger"
                              disabled={assignedCount > 0 || deletingId === fleet.id}
                              onClick={() => { void deleteFleet(fleet) }}
                              title={assignedCount > 0 ? 'Reassign or delete assigned vehicles first' : 'Delete fleet'}
                              type="button"
                            ><Trash2 size={14} /></button>
                          )}
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>
            )}
          </section>

          <section className="fleet-section fleet-vehicle-section" aria-labelledby="vehicles-heading">
            <div className="fleet-section-heading">
              <div><span>ORGANIZATION ASSETS</span><h3 id="vehicles-heading">Vehicles</h3></div>
              <small>{vehicles.length} {vehicles.length === 1 ? 'vehicle' : 'vehicles'}</small>
            </div>

            {hasManageAccess ? (
              fleets.length > 0 ? (
                <form className="fleet-form" onSubmit={(event) => { void saveVehicle(event) }}>
                  <h4>{editingVehicleId ? 'Edit vehicle' : 'Register vehicle'}</h4>
                  <div className="fleet-form-grid">
                    <label htmlFor="vehicle-registration">Registration number
                      <input
                        autoComplete="off"
                        id="vehicle-registration"
                        maxLength={64}
                        onChange={(event) => updateVehicleDraft('registrationNumber', event.target.value)}
                        placeholder="e.g. RP-2048"
                        required
                        value={vehicleDraft.registrationNumber}
                      />
                    </label>
                    <label htmlFor="vehicle-type">Vehicle type
                      <input
                        id="vehicle-type"
                        maxLength={80}
                        onChange={(event) => updateVehicleDraft('vehicleType', event.target.value)}
                        placeholder="Truck, van, bus…"
                        required
                        value={vehicleDraft.vehicleType}
                      />
                    </label>
                    <label htmlFor="vehicle-make">Make <span>(optional)</span>
                      <input id="vehicle-make" maxLength={80} onChange={(event) => updateVehicleDraft('make', event.target.value)} value={vehicleDraft.make} />
                    </label>
                    <label htmlFor="vehicle-model">Model <span>(optional)</span>
                      <input id="vehicle-model" maxLength={80} onChange={(event) => updateVehicleDraft('model', event.target.value)} value={vehicleDraft.model} />
                    </label>
                    <label htmlFor="vehicle-fleet">Fleet assignment
                      <select id="vehicle-fleet" onChange={(event) => updateVehicleDraft('fleetId', event.target.value)} required value={vehicleDraft.fleetId}>
                        <option value="">Select a fleet</option>
                        {fleets.map((fleet) => <option key={fleet.id} value={fleet.id}>{fleet.name}</option>)}
                      </select>
                    </label>
                    <label htmlFor="vehicle-status">Operational status
                      <select
                        id="vehicle-status"
                        onChange={(event) => {
                          const status = operationalStatuses.find((candidate) => candidate === event.target.value)
                          if (status) updateVehicleDraft('operationalStatus', status)
                        }}
                        value={vehicleDraft.operationalStatus}
                      >
                        {operationalStatuses.map((status) => <option key={status} value={status}>{status[0].toUpperCase() + status.slice(1)}</option>)}
                      </select>
                    </label>
                  </div>
                  {vehicleError && <p className="fleet-error" role="alert">{vehicleError}</p>}
                  <div className="fleet-form-actions">
                    <button className="fleet-button fleet-button--primary" disabled={isSavingVehicle} type="submit">
                      {isSavingVehicle ? <LoaderCircle size={14} className="fleet-spinner" /> : <Plus size={14} />}
                      {isSavingVehicle ? 'Saving…' : editingVehicleId ? 'Save vehicle' : 'Create vehicle'}
                    </button>
                    {editingVehicleId && (
                      <button className="fleet-button fleet-button--secondary" onClick={resetVehicleForm} type="button">
                        <X size={14} /> Cancel
                      </button>
                    )}
                  </div>
                </form>
              ) : (
                <div className="fleet-empty fleet-empty--compact"><Truck size={18} /><span>Create a fleet before registering a vehicle.</span></div>
              )
            ) : (
              <p className="fleet-access-note">Your organization role can view vehicles but cannot create or edit them.</p>
            )}

            {vehicles.length === 0 ? (
              <div className="fleet-empty"><Truck size={20} /><strong>No database vehicles yet</strong><span>Registered vehicles appear here, separate from the mobility simulation.</span></div>
            ) : (
              <div className="fleet-vehicle-list">
                <div className="fleet-vehicle-header" aria-hidden="true">
                  <span>VEHICLE</span><span>FLEET</span><span>STATUS</span><span>ACTIONS</span>
                </div>
                {vehicles.map((vehicle) => (
                  <article className="fleet-vehicle-row" key={vehicle.id}>
                    <div className="fleet-vehicle-identity">
                      <span className="fleet-vehicle-icon"><Truck size={15} /></span>
                      <span><strong>{vehicle.registration_number}</strong><small>{[vehicle.make, vehicle.model].filter(Boolean).join(' ') || vehicle.vehicle_type}</small></span>
                    </div>
                    <span className="fleet-vehicle-type">{fleetNames.get(vehicle.fleet_id) ?? 'Unavailable fleet'}</span>
                    <span className={`fleet-status fleet-status--${vehicle.operational_status}`}>{vehicle.operational_status}</span>
                    <span className="fleet-vehicle-actions">
                      {hasManageAccess && <button aria-label={`Edit vehicle ${vehicle.registration_number}`} className="fleet-icon-button" onClick={() => editVehicle(vehicle)} type="button"><Pencil size={14} /></button>}
                      {hasDeleteAccess && (
                        <button
                          aria-label={`Delete vehicle ${vehicle.registration_number}`}
                          className="fleet-icon-button fleet-icon-button--danger"
                          disabled={deletingId === vehicle.id}
                          onClick={() => { void deleteVehicle(vehicle) }}
                          type="button"
                        ><Trash2 size={14} /></button>
                      )}
                    </span>
                  </article>
                ))}
              </div>
            )}

            <section className="telemetry-demo-opt-in" aria-labelledby="telemetry-demo-heading">
              <div>
                <span>OPTIONAL · SIMULATION ONLY</span>
                <h4 id="telemetry-demo-heading">Demo telemetry persistence</h4>
                <p>Off by default. Opt in, select one registered vehicle matching a simulator ID, then save one snapshot. This never saves every vehicle or simulation tick.</p>
              </div>
              {hasManageAccess ? (
                <>
                  <label className="telemetry-demo-consent" htmlFor="demo-persistence-opt-in">
                    <input
                      checked={demoPersistenceOptIn}
                      id="demo-persistence-opt-in"
                      onChange={(event) => {
                        setDemoPersistenceOptIn(event.target.checked)
                        setDemoPersistenceMessage(null)
                      }}
                      type="checkbox"
                    />
                    <span>I explicitly allow the selected simulated sample to be stored as SIMULATION data in this organization.</span>
                  </label>
                  <label className="telemetry-demo-select" htmlFor="demo-vehicle">
                    Registered simulator-matched vehicle
                    <select
                      disabled={!demoPersistenceOptIn || isPersistingDemo || demoEligibleVehicles.length === 0}
                      id="demo-vehicle"
                      onChange={(event) => setDemoVehicleId(event.target.value)}
                      value={demoVehicleId}
                    >
                      <option value="">Select a registered vehicle</option>
                      {demoEligibleVehicles.map((vehicle) => (
                        <option key={vehicle.id} value={vehicle.id}>
                          {vehicle.registration_number} · {vehicle.external_id}
                        </option>
                      ))}
                    </select>
                  </label>
                  {demoEligibleVehicles.length === 0 && (
                    <p className="telemetry-demo-help">No registered vehicle currently matches a simulator vehicle ID. Register a vehicle whose external ID matches an ID such as RP-0001.</p>
                  )}
                  <button
                    className="fleet-button fleet-button--primary"
                    disabled={!demoPersistenceOptIn || !selectedDemoVehicle || isPersistingDemo}
                    onClick={() => { void persistOneDemoSample() }}
                    type="button"
                  >
                    {isPersistingDemo ? <LoaderCircle size={14} className="fleet-spinner" /> : <Plus size={14} />}
                    {isPersistingDemo ? 'Saving one simulated sample…' : 'Persist one SIMULATED sample'}
                  </button>
                </>
              ) : (
                <p className="telemetry-demo-help">Your organization role is read-only. Demo telemetry cannot be persisted from this account.</p>
              )}
              {demoPersistenceMessage && (
                <p className={`telemetry-demo-result telemetry-demo-result--${demoPersistenceMessage.kind}`} role={demoPersistenceMessage.kind === 'error' ? 'alert' : 'status'}>
                  {demoPersistenceMessage.text}
                </p>
              )}
            </section>
          </section>
        </div>
      )}
    </div>
  )
}
