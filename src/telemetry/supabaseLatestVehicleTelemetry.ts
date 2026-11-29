import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase.ts'
import {
  LatestVehicleTelemetryService,
  type LatestVehicleTelemetryFeed,
  type LatestVehicleTelemetryStore,
} from './latestVehicleTelemetry.ts'

const VEHICLE_COLUMNS = [
  'id',
  'organization_id',
  'fleet_id',
  'external_id',
  'registration_number',
  'display_name',
  'vehicle_type',
  'make',
  'model',
  'operational_status',
].join(',')

const REAL_TELEMETRY_COLUMNS = [
  'id',
  'organization_id',
  'fleet_id',
  'vehicle_id',
  'source_id',
  'provider_name',
  'source_type',
  'provider_event_id',
  'event_at',
  'ingested_at',
  'location',
  'speed_kph',
  'heading_degrees',
  'gps_accuracy_meters',
  'quality_flags',
].join(',')

const TEST_REPLAY_TELEMETRY_COLUMNS = [
  REAL_TELEMETRY_COLUMNS,
  'simulation_scenario_id',
  'simulation_seed',
  'simulation_tick',
].join(',')

class SupabaseLatestVehicleTelemetryStore implements LatestVehicleTelemetryStore {
  private readonly client: SupabaseClient | null

  constructor(client: SupabaseClient | null) {
    this.client = client
  }

  async fetchRegisteredVehicles(organizationId: string): Promise<readonly unknown[]> {
    const { data, error } = await this.requireClient()
      .from('vehicles')
      .select(VEHICLE_COLUMNS)
      .eq('organization_id', organizationId)
      .order('registration_number', { ascending: true })

    if (error) throw error
    return asUnknownArray(data)
  }

  async fetchLatestObservations(
    organizationId: string,
    feed: LatestVehicleTelemetryFeed = 'real',
  ): Promise<readonly unknown[]> {
    const view = feed === 'test-replay'
      ? 'latest_test_replay_vehicle_telemetry'
      : 'latest_real_vehicle_telemetry'
    const { data, error } = await this.requireClient()
      .from(view)
      .select(feed === 'test-replay'
        ? TEST_REPLAY_TELEMETRY_COLUMNS
        : REAL_TELEMETRY_COLUMNS)
      .eq('organization_id', organizationId)

    if (error) throw error
    return asUnknownArray(data)
  }

  private requireClient(): SupabaseClient {
    if (!this.client) throw new Error('Supabase is not configured.')
    return this.client
  }
}

export function createSupabaseLatestVehicleTelemetryService(
  client: SupabaseClient | null = supabase,
  feed: LatestVehicleTelemetryFeed = 'real',
): LatestVehicleTelemetryService {
  return new LatestVehicleTelemetryService(new SupabaseLatestVehicleTelemetryStore(client), undefined, feed)
}

function asUnknownArray(value: unknown): readonly unknown[] {
  if (value === null) return []
  if (!Array.isArray(value)) {
    throw new Error('Latest telemetry query returned an invalid record collection.')
  }
  return value
}
