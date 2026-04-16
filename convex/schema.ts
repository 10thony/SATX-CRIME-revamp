import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * Mirrors SATX_DATA_SPEC / convex-typescript-spec persistence:
 * crimes, arrests, calls_for_service, fetch_history.
 * Natural keys: report_id (crimes, arrests), incident_number (calls).
 */
export default defineSchema({
  crimes: defineTable({
    report_id: v.string(),
    report_date: v.string(),
    crime_type: v.string(),
    crime_against: v.string(),
    service_area: v.string(),
    zip_code: v.string(),
    nibrs_group: v.string(),
    datetime_occurred: v.optional(v.string()),
    created_at: v.number(),
  })
    .index('by_report_id', ['report_id'])
    .index('by_report_date', ['report_date'])
    .index('by_crime_type', ['crime_type'])
    .index('by_service_area', ['service_area'])
    .index('by_crime_type_and_report_date', ['crime_type', 'report_date'])
    .index('by_crime_against_and_report_date', ['crime_against', 'report_date'])
    .index('by_service_area_and_report_date', ['service_area', 'report_date'])
    .index('by_zip_code_and_report_date', ['zip_code', 'report_date']),

  arrests: defineTable({
    report_id: v.string(),
    report_date: v.string(),
    person_id: v.string(),
    offense: v.string(),
    severity: v.string(),
    service_area: v.string(),
    unique_key: v.optional(v.string()),
    report_month: v.optional(v.string()),
    zip_code: v.optional(v.string()),
    datetime_occurred: v.optional(v.string()),
    created_at: v.number(),
  })
    .index('by_report_id', ['report_id'])
    .index('by_unique_key', ['unique_key'])
    .index('by_report_date', ['report_date'])
    .index('by_offense', ['offense'])
    .index('by_service_area', ['service_area'])
    .index('by_severity', ['severity'])
    .index('by_offense_and_report_date', ['offense', 'report_date'])
    .index('by_severity_and_report_date', ['severity', 'report_date'])
    .index('by_service_area_and_report_date', ['service_area', 'report_date'])
    .index('by_zip_code_and_report_date', ['zip_code', 'report_date']),

  calls_for_service: defineTable({
    incident_number: v.string(),
    response_date: v.string(),
    priority: v.string(),
    problem: v.string(),
    service_area: v.string(),
    call_type: v.string(),
    response_seconds: v.optional(v.number()),
    weekday: v.optional(v.string()),
    disposition_group: v.optional(v.string()),
    disposition_type: v.optional(v.string()),
    postal_code: v.optional(v.string()),
    created_at: v.number(),
  })
    .index('by_incident_number', ['incident_number'])
    .index('by_response_date', ['response_date'])
    .index('by_problem', ['problem'])
    .index('by_service_area', ['service_area'])
    .index('by_priority', ['priority'])
    .index('by_call_type', ['call_type'])
    .index('by_problem_and_response_date', ['problem', 'response_date'])
    .index('by_priority_and_response_date', ['priority', 'response_date'])
    .index('by_call_type_and_response_date', ['call_type', 'response_date'])
    .index('by_service_area_and_response_date', ['service_area', 'response_date'])
    .index('by_postal_code_and_response_date', ['postal_code', 'response_date']),

  fetch_history: defineTable({
    source: v.string(),
    fetch_date: v.number(),
    records_fetched: v.number(),
    date_range_start: v.string(),
    date_range_end: v.string(),
    status: v.string(),
    error: v.optional(v.string()),
  })
    .index('by_fetch_date', ['fetch_date'])
    .index('by_source_and_fetch_date', ['source', 'fetch_date']),

  stats_cache: defineTable({
    cache_key: v.string(),
    payload: v.any(),
    updated_at: v.number(),
    expires_at: v.number(),
  })
    .index('by_cache_key', ['cache_key'])
    .index('by_expires_at', ['expires_at']),

  insights_daily: defineTable({
    report_date: v.string(),
    crimes: v.number(),
    arrests: v.number(),
    calls: v.number(),
    weighted_total: v.number(),
    weighted_violent: v.number(),
    weighted_property: v.number(),
    updated_at: v.number(),
  }).index('by_report_date', ['report_date']),

  insights_area_daily: defineTable({
    report_date: v.string(),
    service_area: v.string(),
    crimes: v.number(),
    arrests: v.number(),
    calls: v.number(),
    updated_at: v.number(),
  })
    .index('by_report_date', ['report_date'])
    .index('by_report_date_and_service_area', ['report_date', 'service_area']),

  insights_zip_daily: defineTable({
    report_date: v.string(),
    zip_code: v.string(),
    crime_score: v.number(),
    arrest_score: v.number(),
    updated_at: v.number(),
  })
    .index('by_report_date', ['report_date'])
    .index('by_report_date_and_zip_code', ['report_date', 'zip_code']),

  insights_crime_type_daily: defineTable({
    report_date: v.string(),
    crime_type: v.string(),
    count: v.number(),
    updated_at: v.number(),
  })
    .index('by_report_date', ['report_date'])
    .index('by_report_date_and_crime_type', ['report_date', 'crime_type']),

  zip_boundaries: defineTable({
    zip_code: v.string(),
    properties: v.any(),
    geometry: v.any(),
    created_at: v.number(),
    updated_at: v.number(),
  }).index('by_zip_code', ['zip_code']),

  api_keys: defineTable({
    key_hash: v.string(),
    description: v.string(),
    created_at: v.number(),
    revoked_at: v.optional(v.number()),
  }).index('by_key_hash', ['key_hash']),

  rate_limits: defineTable({
    identifier: v.string(),
    window_start: v.number(),
    request_count: v.number(),
    blocked_until: v.optional(v.number()),
  }).index('by_identifier', ['identifier']),

  ingest_controls: defineTable({
    key: v.string(),
    enabled: v.boolean(),
    updated_at: v.number(),
  }).index('by_key', ['key']),

  ingest_runs: defineTable({
    run_key: v.string(),
    source: v.string(),
    status: v.string(),
    started_at: v.number(),
    updated_at: v.number(),
    finished_at: v.optional(v.number()),
    message: v.optional(v.string()),
    date_range_start: v.optional(v.string()),
    date_range_end: v.optional(v.string()),
    total_target: v.optional(v.number()),
    fetched_total: v.number(),
    inserted_total: v.number(),
    offset: v.optional(v.number()),
    batch_size: v.optional(v.number()),
  })
    .index('by_run_key', ['run_key'])
    .index('by_updated_at', ['updated_at'])
    .index('by_source_and_updated_at', ['source', 'updated_at']),
})
