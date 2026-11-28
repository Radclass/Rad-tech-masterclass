# Rad Tech Masterclass 5.0 staging

The production baseline is Git commit `5c3d312`. The student app retains the original practice tools. The existing instructor content studio and one-time test checkout function remain in use.

## Configure and verify staging

1. Serve this branch from an isolated HTTPS preview. Keep production on its current revision. Add the exact preview callback URL to Supabase Auth before testing new accounts.
2. Enable the six test-mode USD Stripe prices from the Memberships page and a test Customer Portal configuration that supports cancellation. Set `V5_SITE_URL`, `V5_STRIPE_SECRET_KEY`, `V5_STRIPE_WEBHOOK_SECRET`, `V5_STRIPE_PORTAL_CONFIGURATION` and `V5_STRIPE_PRICE_{STARTER,REGISTRY,VIP}_{MONTH,YEAR}` as Edge Function secrets. Use the `v5-billing` endpoint for `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`.
3. Run two test student accounts and one instructor account. Verify student profile edits, photo privacy and removal, optional demographics, lesson completion, private competency logs, and practice progress on two devices. Verify the instructor can access student names, bios, recent sign-ins and study records while student accounts cannot use the instructor report.
4. Use Stripe test cards for a monthly and annual plan. Confirm the Starter plan bills immediately in test mode, the two premium options show a seven-day trial for first-time subscribers, and the portal cancels correctly. Confirm the sandbox entitlement disappears after immediate cancellation or scheduled expiration. Test both existing one-time packages through their current function.
5. Test expired membership, delayed and out-of-order webhooks, payment failures and tax treatment before production approval. Verify lesson/game behavior and mobile layout against the working site.

The schema and Edge Function are additive. The membership resource table is designed for new server-gated content. Existing educational content stays available under its current access rules. The forthcoming email, referral-credit and institutional licensing workflows require implementation and verification before launch.
