-- Platform setting 'billing': AI Call Sathi's own subscription billing (Razorpay / Stripe),
-- managed in Superadmin instead of .env. value = {mode, razorpayKeyId}; the key secrets and
-- webhook secrets are stored encrypted in `secret`. Without this row, .env applies.
alter table public.platform_settings drop constraint platform_settings_key_check;
alter table public.platform_settings add constraint platform_settings_key_check
  check (key in ('integration_mode', 'public_api_url', 'demo_call', 'demo_testers', 'demo_voice', 'otp_sms', 'billing'));
