import Stripe from "npm:stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const env = (name: string) => Deno.env.get(name) ?? "";
const plans = new Map([
  ["crash-course", env("STRIPE_CRASH_COURSE_PRICE")],
  ["mentorship", env("STRIPE_MENTORSHIP_PRICE")],
]);
const origin = env("STUDENT_SITE_ORIGIN");
const json = (data: object, status = 200, headers: HeadersInit = {}) =>
  Response.json(data, { status, headers });

Deno.serve(async (request) => {
  const cors = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json({ error: "Method unavailable" }, 405, cors);

  const key = env("STRIPE_SECRET_KEY");
  if (!key.startsWith("sk_test_") || !origin || !env("STRIPE_WEBHOOK_SECRET")) {
    return json({ error: "Test checkout is disabled" }, 503, cors);
  }

  const stripe = new Stripe(key, { httpClient: Stripe.createFetchHttpClient() });
  const url = env("SUPABASE_URL");
  const webhook = request.headers.get("stripe-signature");
  try {
    if (webhook) {
      let event;
      try {
        event = await stripe.webhooks.constructEventAsync(
          await request.text(), webhook, env("STRIPE_WEBHOOK_SECRET"),
          undefined, Stripe.createSubtleCryptoProvider(),
        );
      } catch {
        return json({ error: "Invalid signature" }, 400);
      }
      if (event.livemode) return json({ error: "Live events disabled" }, 400);
      if (event.type !== "checkout.session.completed" &&
          event.type !== "checkout.session.async_payment_succeeded") return json({ received: true });

      const session = event.data.object;
      const userId = session.client_reference_id;
      const tier = session.metadata?.tier ?? "";
      if (session.payment_status !== "paid" || session.mode !== "payment" ||
          !userId || !plans.get(tier) || session.metadata?.product !== "radtech-launch") {
        return json({ received: true });
      }
      const items = await stripe.checkout.sessions.listLineItems(session.id, { limit: 2 });
      if (items.data.length !== 1 || items.data[0].price?.id !== plans.get(tier) ||
          items.data[0].quantity !== 1) return json({ error: "Unexpected purchase" }, 400);

      const admin = createClient(url, env("SUPABASE_SERVICE_ROLE_KEY"));
      const { error } = await admin.from("launch_entitlements").upsert(
        { user_id: userId, tier, checkout_id: session.id },
        { onConflict: "user_id,tier", ignoreDuplicates: true },
      );
      if (error) throw error;
      return json({ received: true });
    }

    if (request.headers.get("origin") !== origin) return json({ error: "Invalid origin" }, 403, cors);
    const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return json({ error: "Sign in first" }, 401, cors);
    const client = createClient(url, env("SUPABASE_ANON_KEY"), {
      global: { headers: { Authorization: "Bearer " + token } },
    });
    const { data: { user }, error } = await client.auth.getUser(token);
    if (error || !user) return json({ error: "Sign in first" }, 401, cors);

    const { tier } = await request.json();
    const price = plans.get(tier);
    if (!price) return json({ error: "Unknown test plan" }, 400, cors);
    const { data: owned, error: lookupError } = await client.from("launch_entitlements")
      .select("tier").eq("user_id", user.id).eq("tier", tier).maybeSingle();
    if (lookupError) throw lookupError;
    if (owned) return json({ error: "This plan is already on your account" }, 409, cors);
    const checkout = await stripe.checkout.sessions.create({
      mode: "payment",
      client_reference_id: user.id,
      customer_email: user.email,
      line_items: [{ price, quantity: 1 }],
      metadata: { tier, product: "radtech-launch" },
      success_url: origin + "/?test_checkout=complete",
      cancel_url: origin + "/?test_checkout=canceled",
    });
    return json({ url: checkout.url }, 200, cors);
  } catch {
    return json({ error: "Billing request failed" }, 500, cors);
  }
});
