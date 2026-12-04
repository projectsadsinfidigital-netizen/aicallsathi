-- Platform setting 'demo_voice': Sarvam AI voice for the landing demo call
-- (VoxLead's own key, stored encrypted in `secret`; value = {enabled, speaker}).
alter table public.platform_settings drop constraint platform_settings_key_check;
alter table public.platform_settings add constraint platform_settings_key_check
  check (key in ('integration_mode', 'public_api_url', 'demo_call', 'demo_testers', 'demo_voice'));
