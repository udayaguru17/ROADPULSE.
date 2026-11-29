import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  TelemetryIngestionAuthorizationError,
  TelemetryIngestionRequestError,
  type ManagedTelemetryIntegration,
  type MappedTelemetryDevice,
  UniversalTelemetryIngestionService,
  type LatestStoredTelemetryEvent,
  type TelemetryOrderingFeed,
  type UniversalTelemetryStore,
} from '../../../src/telemetry/universalTelemetryIngestion.ts'
import type {
  RegisteredTelemetryVehicle,
  TelemetryObservationInsert,
} from '../../../src/telemetry/telemetryPersistence.ts'

const corsHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS',
  'content-type': 'application/json',
}
const MAX_REQUEST_BYTES = 256_000

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return jsonResponse({ error: 'Use POST for telemetry ingestion.' }, 405)

  const authorization = request.headers.get('authorization')
  const tokenMatch = authorization?.match(/^Bearer\s+(.+)$/i)
  if (!authorization || !tokenMatch) {
    return jsonResponse({ error: 'A valid ROADPULSE sign-in is required.' }, 401)
  }

  const projectUrl = Deno.env.get('SUPABASE_URL')
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY')
  if (!projectUrl || !publicKey) {
    console.error('Telemetry ingestion function is missing Supabase URL or anon-key configuration.')
    return jsonResponse({ error: 'Telemetry ingestion is not configured.' }, 500)
  }

  try {
    const text = await request.text()
    if (new TextEncoder().encode(text).byteLength > MAX_REQUEST_BYTES) {
      return jsonResponse({ error: `Request body exceeds ${MAX_REQUEST_BYTES} bytes.` }, 413)
    }

    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      return jsonResponse({ error: 'Request body must be valid JSON.' }, 400)
    }

    const client = createClient(projectUrl, publicKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { data: { user }, error: authError } = await client.auth.getUser(tokenMatch[1])
    if (authError || !user) return jsonResponse({ error: 'The supplied sign-in is invalid or expired.' }, 401)

    const service = new UniversalTelemetryIngestionService(
      new SupabaseTelemetryIngestionStore(client),
    )
    const result = await service.ingest(user.id, body)
    return jsonResponse(result, 200)
  } catch (error) {
    if (error instanceof TelemetryIngestionRequestError) {
      return jsonResponse({ error: error.message }, 400)
    }
    if (error instanceof TelemetryIngestionAuthorizationError) {
      return jsonResponse({ error: error.message }, 403)
    }
    console.error('Telemetry ingestion request failed.', error)
    return jsonResponse({ error: 'Telemetry ingestion failed. Check the request and retry.' }, 500)
  }
})

class SupabaseTelemetryIngestionStore implements UniversalTelemetryStore {
  private readonly client: SupabaseClient

  constructor(client: SupabaseClient) {
    this.client = client
  }

  async getOrganizationRole(userId: string, organizationId: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('organization_members')
      .select('role')
      .eq('organization_id', organizationId)
      .eq('user_id', userId)
      .maybeSingle()
    if (error) throw error
    return data?.role ?? null
  }

  async findIntegration(
    organizationId: string,
    integrationId: string,
  ): Promise<ManagedTelemetryIntegration | null> {
    const { data, error } = await this.client
      .from('telemetry_integrations')
      .select('id, adapter_key, status')
      .eq('organization_id', organizationId)
      .eq('id', integrationId)
      .maybeSingle()
    if (error) throw error
    if (
      !data ||
      data.adapter_key !== 'development-test' ||
      (data.status !== 'inactive' && data.status !== 'active' && data.status !== 'needs_attention')
    ) return null
    return {
      id: data.id,
      adapterKey: data.adapter_key,
      status: data.status,
    }
  }

  async findDeviceMappings(
    organizationId: string,
    integrationId: string,
    deviceIds: readonly string[],
  ): Promise<readonly MappedTelemetryDevice[]> {
    if (deviceIds.length === 0) return []
    const { data: mappings, error: mappingError } = await this.client
      .from('telemetry_device_mappings')
      .select('device_id, vehicle_id')
      .eq('organization_id', organizationId)
      .eq('integration_id', integrationId)
      .in('device_id', [...deviceIds])
    if (mappingError) throw mappingError

    const vehicleIds = [...new Set((mappings ?? []).map((mapping) => mapping.vehicle_id))]
    if (vehicleIds.length === 0) return []
    const { data: vehicles, error: vehicleError } = await this.client
      .from('vehicles')
      .select('id, fleet_id, external_id')
      .eq('organization_id', organizationId)
      .in('id', vehicleIds)
    if (vehicleError) throw vehicleError

    const vehiclesById = new Map((vehicles ?? []).map((vehicle) => [vehicle.id, vehicle]))
    return (mappings ?? []).flatMap((mapping) => {
      const vehicle = vehiclesById.get(mapping.vehicle_id)
      return typeof mapping.device_id === 'string' && vehicle
        ? [{
            deviceId: mapping.device_id,
            vehicle: {
              id: vehicle.id,
              fleetId: vehicle.fleet_id,
              externalId: vehicle.external_id,
            },
          }]
        : []
    })
  }

  async findRegisteredVehicles(
    organizationId: string,
    externalIds: readonly string[],
  ): Promise<readonly RegisteredTelemetryVehicle[]> {
    const { data, error } = await this.client
      .from('vehicles')
      .select('id, fleet_id, external_id')
      .eq('organization_id', organizationId)
      .in('external_id', [...externalIds])
    if (error) throw error
    return (data ?? []).map((vehicle) => ({
      id: vehicle.id,
      fleetId: vehicle.fleet_id,
      externalId: vehicle.external_id,
    }))
  }

  async findLatestEvents(
    organizationId: string,
    vehicleDatabaseIds: readonly string[],
    feed: TelemetryOrderingFeed,
  ): Promise<readonly LatestStoredTelemetryEvent[]> {
    const view = feed === 'test-replay'
      ? 'latest_test_replay_vehicle_telemetry'
      : 'latest_real_vehicle_telemetry'
    const { data, error } = await this.client
      .from(view)
      .select('vehicle_id, event_at')
      .eq('organization_id', organizationId)
      .in('vehicle_id', [...vehicleDatabaseIds])
    if (error) throw error
    return (data ?? []).flatMap((record) => {
      const eventTimestampMs = Date.parse(record.event_at)
      return typeof record.vehicle_id === 'string' && Number.isFinite(eventTimestampMs)
        ? [{ vehicleDatabaseId: record.vehicle_id, eventTimestampMs }]
        : []
    })
  }

  async insertObservation(record: TelemetryObservationInsert): Promise<number> {
    const { data, error } = await this.client
      .from('telemetry_observations')
      .insert(record)
      .select('id')
      .single()
    if (error) {
      throw {
        code: error.code,
        message: error.code === '23505'
          ? 'The provider event already exists.'
          : 'The telemetry observation could not be stored.',
      }
    }
    if (!data || typeof data.id !== 'number') {
      throw new Error('The database did not return the saved observation ID.')
    }
    return data.id
  }

  async recordIntegrationReceipt(
    integrationId: string,
    observationCount: number,
  ): Promise<void> {
    const { error } = await this.client.rpc('record_telemetry_integration_receipt', {
      p_integration_id: integrationId,
      p_observation_count: observationCount,
    })
    if (error) throw error
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders })
}
