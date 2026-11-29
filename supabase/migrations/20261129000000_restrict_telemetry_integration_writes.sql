revoke insert, update, delete on public.telemetry_integrations from authenticated;
grant insert (organization_id, name, adapter_key) on public.telemetry_integrations to authenticated;
grant update (name, status) on public.telemetry_integrations to authenticated;
grant delete on public.telemetry_integrations to authenticated;

revoke insert, update, delete on public.telemetry_device_mappings from authenticated;
grant insert (organization_id, integration_id, device_id, vehicle_id)
  on public.telemetry_device_mappings to authenticated;
grant update (device_id, vehicle_id) on public.telemetry_device_mappings to authenticated;
grant delete on public.telemetry_device_mappings to authenticated;
