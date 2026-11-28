# Rad-tech-masterclass
Interactive radiology and education and registry preparation app

## Launch Edition staging

The student page retains guest practice and uses the existing Supabase project
for student accounts and published instructor content. Set the staging origin
and authentication redirect allowlist in Supabase. Confirm student sign-up,
email confirmation, and password reset delivery with an external test account.
Production email delivery requires a working SMTP configuration.

Review the existing access policies before public enrollment. Confirm that
student accounts can read only published instructor content, cannot change
their own role, and cannot write instructor content. The launch migration adds
separate owner-only progress and entitlement tables without altering the
instructor portal or legacy data. The existing instructor reports continue to
query the legacy tables.

### Hosting

In a Cloudflare Pages project connected to this repository, use
`sh scripts/build-pages.sh` as the build command and `dist` as the output
directory. Stage from `launch-edition` first. The included headers apply at
Cloudflare Pages. The default Pages subdomain is sufficient for staging.

### Sandbox billing

Apply the launch SQL migration to a test instance first, then deploy
`launch-billing` with gateway JWT verification disabled as configured.
Checkout validates the student's token with Supabase Auth, and Stripe events
require a valid signature. Set these secrets through the provider:

- `STRIPE_SECRET_KEY` with a Stripe test key
- `STRIPE_CRASH_COURSE_PRICE` and `STRIPE_MENTORSHIP_PRICE` with one-time sandbox prices
- `STRIPE_WEBHOOK_SECRET` for the function endpoint
- `STUDENT_SITE_ORIGIN` with the exact HTTPS staging origin, without a trailing slash

Subscribe the webhook to `checkout.session.completed` and
`checkout.session.async_payment_succeeded`. Visit `/?test_billing=1` to
exercise test checkout. Test enrollment records do not provision instructor
services. Keep test entitlements out of the production database.

Before rollout, verify using two student accounts and an instructor account:
sign-up, confirmation, password reset, lesson and game progress on two
devices, isolation between student accounts, restricted instructor access,
signed sandbox webhook fulfillment, and duplicate webhook delivery. Real
payment processing and fulfillment require a separate approved release.
