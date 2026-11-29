-- =============================================================================
-- VoxLead — demo-call test numbers
-- Adds the 'demo_testers' platform setting: up to 5 staff phone numbers that may
-- receive live demo calls outside 9 am – 9 pm IST and skip the daily demo limits
-- (for testing). Visitors are never affected; the SMS code is still required.
-- =============================================================================

alter table public.platform_settings drop constraint platform_settings_key_check;
alter table public.platform_settings add constraint platform_settings_key_check
  check (key in ('integration_mode', 'public_api_url', 'demo_call', 'demo_testers'));
