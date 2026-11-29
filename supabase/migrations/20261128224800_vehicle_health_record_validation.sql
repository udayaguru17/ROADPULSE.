alter table public.vehicle_health_assessments
  add constraint vehicle_health_readings_nonempty_check
    check (sensor_readings <> '{}'::jsonb),
  add constraint vehicle_health_measurement_summary_shape_check
    check (
      measurement_summary ?& array[
        'engineTemperatureC',
        'engineRpm',
        'fuelPercent',
        'speedKph',
        'ignition',
        'tyres',
        'coverageGroups'
      ]
      and jsonb_typeof(measurement_summary -> 'tyres') = 'array'
      and jsonb_typeof(measurement_summary -> 'coverageGroups') = 'array'
    ),
  add constraint vehicle_health_data_quality_shape_check
    check (
      sensor_data_quality ?& array[
        'status',
        'stale',
        'validMetricCount',
        'missingMetrics',
        'qualityFlags'
      ]
      and sensor_data_quality ->> 'status' in ('good', 'partial', 'stale', 'suspicious', 'simulated')
      and jsonb_typeof(sensor_data_quality -> 'stale') = 'boolean'
      and jsonb_typeof(sensor_data_quality -> 'validMetricCount') = 'number'
      and jsonb_typeof(sensor_data_quality -> 'missingMetrics') = 'array'
      and jsonb_typeof(sensor_data_quality -> 'qualityFlags') = 'array'
    ),
  add constraint vehicle_health_score_status_check
    check (
      health_status = 'unknown'
      or (
        health_score >= 90 and health_status = 'excellent'
      )
      or (
        health_score between 75 and 89 and health_status = 'good'
      )
      or (
        health_score between 50 and 74 and health_status = 'warning'
      )
      or (
        health_score between 25 and 49 and health_status = 'critical'
      )
      or (
        health_score between 0 and 24 and health_status = 'severe'
      )
    ),
  add constraint vehicle_health_null_score_unknown_check
    check (health_score is not null or health_status = 'unknown');
