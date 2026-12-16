ALTER TABLE calendar_connections
  DROP CONSTRAINT calendar_connections_sync_error_details_shape,
  ADD CONSTRAINT calendar_connections_sync_error_details_shape CHECK (
    last_sync_error_details IS NULL OR (
      last_sync_error_at IS NOT NULL
      AND jsonb_typeof(last_sync_error_details) = 'object'
      AND ((
        (
          last_sync_error_details->>'reason' = 'calendar_ics_response_too_large'
          AND (last_sync_error_details - ARRAY['reason', 'observedBytes', 'declaredBytes', 'maxBytes']) = '{}'::jsonb
          AND jsonb_typeof(last_sync_error_details->'maxBytes') = 'number'
          AND (last_sync_error_details->>'maxBytes')::numeric BETWEEN 1 AND 16777216
          AND mod((last_sync_error_details->>'maxBytes')::numeric, 1) = 0
          AND (last_sync_error_details ? 'observedBytes' OR last_sync_error_details ? 'declaredBytes')
          AND (NOT (last_sync_error_details ? 'observedBytes') OR (
            jsonb_typeof(last_sync_error_details->'observedBytes') = 'number'
            AND (last_sync_error_details->>'observedBytes')::numeric BETWEEN 1 AND 9007199254740991
            AND mod((last_sync_error_details->>'observedBytes')::numeric, 1) = 0
          ))
          AND (NOT (last_sync_error_details ? 'declaredBytes') OR (
            jsonb_typeof(last_sync_error_details->'declaredBytes') = 'number'
            AND (last_sync_error_details->>'declaredBytes')::numeric BETWEEN 1 AND 9007199254740991
            AND mod((last_sync_error_details->>'declaredBytes')::numeric, 1) = 0
          ))
        ) OR (
          last_sync_error_details->>'reason' = 'calendar_ics_occurrence_limit'
          AND (last_sync_error_details - ARRAY['reason', 'maxOccurrences']) = '{}'::jsonb
          AND jsonb_typeof(last_sync_error_details->'maxOccurrences') = 'number'
          AND (last_sync_error_details->>'maxOccurrences')::numeric BETWEEN 1 AND 9007199254740991
          AND mod((last_sync_error_details->>'maxOccurrences')::numeric, 1) = 0
        ) OR (
          last_sync_error_details->>'reason' = 'calendar_ha_registry_too_large'
          AND (last_sync_error_details - ARRAY['reason', 'observedBytes', 'maxBytes']) = '{}'::jsonb
          AND jsonb_typeof(last_sync_error_details->'maxBytes') = 'number'
          AND (last_sync_error_details->>'maxBytes')::numeric = 16777216
          AND (NOT (last_sync_error_details ? 'observedBytes') OR (
            jsonb_typeof(last_sync_error_details->'observedBytes') = 'number'
            AND (last_sync_error_details->>'observedBytes')::numeric BETWEEN 1 AND 9007199254740991
            AND mod((last_sync_error_details->>'observedBytes')::numeric, 1) = 0
          ))
        )
      ) IS TRUE)
    )
  );
