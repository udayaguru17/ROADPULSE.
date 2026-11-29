import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import {
  TelemetryPersistenceAdapter,
  type RegisteredTelemetryVehicle,
  type TelemetryObservationInsert,
  type TelemetryPersistenceStore,
} from './telemetryPersistence'

class SupabaseTelemetryStore implements TelemetryPersistenceStore {
  private readonly client: SupabaseClient | null

  constructor(client: SupabaseClient | null) {
    this.client = client
  }

  async findRegisteredVehicles(
    organizationId: string,
    externalIds: readonly string[],
  ): Promise<readonly RegisteredTelemetryVehicle[]> {
    const client = this.requireClient()
    const { data, error } = await client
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

  async insertObservation(record: TelemetryObservationInsert): Promise<number> {
    const client = this.requireClient()
    const { data, error } = await client
      .from('telemetry_observations')
      .insert(record)
      .select('id')
      .single()

    if (error) throw error
    if (!data) throw new Error('The database did not return the saved telemetry observation ID.')
    return data.id
  }

  private requireClient(): SupabaseClient {
    if (!this.client) throw new Error('Supabase is not configured.')
    return this.client
  }
}

export class SupabaseTelemetryPersistenceAdapter extends TelemetryPersistenceAdapter {
  constructor(client: SupabaseClient | null = supabase) {
    super(new SupabaseTelemetryStore(client))
  }
}
