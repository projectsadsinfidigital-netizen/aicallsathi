-- Platform setting 'otp_sms': who sends the one-time SMS codes (landing demo call).
-- MSG91 (AI Call Sathi's own account): value = {enabled, templateId}; the auth key
-- is stored encrypted in `secret`. Without this row (or when off), Twilio Verify is used.
alter table public.platform_settings drop constraint platform_settings_key_check;
alter table public.platform_settings add constraint platform_settings_key_check
  check (key in ('integration_mode', 'public_api_url', 'demo_call', 'demo_testers', 'demo_voice', 'otp_sms'));
