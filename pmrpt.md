## FINAL BUSINESS MODEL — PAID SUBSCRIPTION SAAS

VoxLead is a paid subscription SaaS platform. It is NOT free software and must not be designed as a free forever platform.

Customers must subscribe to VoxLead to access the software.

### VoxLead subscription revenue

Create configurable monthly and annual subscription plans.

Initial proposed plans:

- Starter: ₹2,499/month.
- Growth: ₹6,999/month.
- Business: ₹14,999/month.
- Enterprise: custom pricing.

All prices must be configurable through the superadmin dashboard.

Implement:
- Monthly and annual billing.
- Subscription checkout.
- Trial configuration, if enabled.
- Subscription activation.
- Payment verification.
- Subscription renewal.
- Payment failure handling.
- Grace period.
- Cancellation.
- Upgrade and downgrade.
- Invoice generation.
- Subscription history.
- Feature entitlements.
- Plan-based access control.

Use Razorpay for eligible Indian customers and Stripe for eligible international customers, subject to account eligibility.

Verify payment status using signed provider webhooks. Never activate a subscription solely because the frontend reports payment success.

### External integrations — customer-owned and customer-paid

Customers must connect their own third-party provider accounts during onboarding.

VoxLead must NOT bundle or pay for customers' external AI, telephony, messaging or advertising usage.

Supported integration categories:

- AI voice: Sarvam and future providers.
- Indian telephony: Exotel and other approved providers.
- International telephony: Twilio, Plivo and other supported providers.
- WhatsApp: Meta WhatsApp Cloud API.
- Facebook and Instagram leads: Meta integrations.
- Google Ads leads: Google integrations.
- Email and SMS providers.
- Other integrations through the adapter framework.

For every connected integration:
- The customer owns the provider account.
- The customer enters into the provider's agreement.
- The customer pays the provider directly.
- The customer manages provider billing and payment methods.
- VoxLead securely stores authorized credentials or tokens.
- VoxLead displays provider connection status and available usage information.
- VoxLead never charges the customer for provider usage unless a separately authorized billing product is introduced in the future.

### Mandatory onboarding flow

1. Customer registers.
2. Customer selects a VoxLead subscription.
3. Customer completes VoxLead subscription payment.
4. Customer creates an organization.
5. Customer selects integrations.
6. Customer connects their own provider accounts.
7. Customer completes provider credential verification.
8. Customer tests integrations using mock or sandbox mode.
9. Customer configures compliance, permissions and consent.
10. Customer explicitly activates live mode.

Do not require every integration to be connected before accessing basic CRM features. Mark integrations as optional or required according to the selected functionality.

### Subscription and integration separation

Implement separate database models for:
- VoxLead plans.
- VoxLead subscriptions.
- Subscription payments.
- Subscription invoices.
- Feature entitlements.
- Customer provider accounts.
- Provider credentials.
- Provider usage records.
- Integration connection status.

Never mix VoxLead subscription payments with third-party provider usage charges.

Plan entitlements control software access. Provider accounts control external service access.

Do not include free AI minutes or free telephony credits in subscription plans by default.

### Superadmin controls

Allow the VoxLead superadmin to:
- Create and edit subscription plans.
- Configure prices.
- Configure monthly and annual options.
- Configure feature entitlements.
- Configure trial duration.
- Configure subscription limits.
- View customers and subscription status.
- View payment events and invoices.
- Suspend or reactivate subscriptions.
- View integration connection status.
- View customer-reported provider usage.
- Configure optional premium features.

### Required business principle

VoxLead earns recurring revenue from software subscriptions.

Customers separately pay external integration providers directly.

VoxLead provides the software platform, CRM, AI orchestration, automation, customization, analytics and integration management.

Do not use a free forever business model.
