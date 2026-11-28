import Stripe from 'npm:stripe@18.5.0';
import { createClient } from 'npm:@supabase/supabase-js@2.89.0';

const catalog = {
  starter_month: ['starter', 299, 'month', 0],
  starter_year: ['starter', 2999, 'year', 0],
  registry_month: ['registry', 999, 'month', 7],
  registry_year: ['registry', 9999, 'year', 7],
  vip_month: ['vip', 1499, 'month', 7],
  vip_year: ['vip', 14999, 'year', 7],
} as const;
type Selection = keyof typeof catalog;
const env = (key: string) => Deno.env.get(key) || '';

async function stripe(path: string, params?: Record<string, string>, idempotencyKey?: string) {
  const key = env('V5_STRIPE_SECRET_KEY') || env('STRIPE_SECRET_KEY');
  if (!/^(sk|rk)_test_/.test(key)) throw new Error('Stripe test mode is unavailable.');
  const headers = new Headers({ Authorization: 'Bearer ' + key });
  if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey);
  const response = await fetch('https://api.stripe.com/v1/' + path, {
    method: params ? 'POST' : 'GET', headers,
    body: params ? new URLSearchParams(params) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('Stripe test mode could not complete the request.');
  const data = await response.json();
  if (data.livemode === true) throw new Error('Live Stripe objects are disabled.');
  return data;
}

type Subscription = {
  status: string;
  livemode: boolean;
  customer: string;
  trial_end?: number;
  current_period_end?: number;
  items: {data: Array<{quantity: number; current_period_end?: number; price: {id: string}}>};
};

async function reconcile(
  db: ReturnType<typeof createClient>, userId: string, customer: string, subscriptions: {data: Subscription[]}
) {
  const active = subscriptions.data.find(entry => ['active','trialing'].includes(entry.status));
  const item = active?.items.data[0];
  const match = (Object.keys(catalog) as Selection[]).find(choice => {
    const configured = env('V5_STRIPE_PRICE_' + choice.toUpperCase());
    return configured && configured === item?.price.id;
  });
  const seconds = active?.status === 'trialing'
    ? active.trial_end
    : item?.current_period_end ?? active?.current_period_end;
  const until = seconds ? new Date(seconds * 1000).toISOString() : null;
  const plan = active?.livemode === false && active.customer === customer && active.items.data.length === 1 &&
    item?.quantity === 1 && match && until && Date.parse(until) > Date.now() ? catalog[match][0] : null;
  const {error} = await db.from('v5_test_entitlements').upsert({
    user_id:userId,plan,active_until:plan ? until : null,
  });
  if (error) throw error;
  return {plan,active_until:plan ? until : null};
}

Deno.serve(async request => {
  let site: URL;
  try {
    site = new URL(env('V5_SITE_URL'));
    if (site.protocol !== 'https:' || site.username || site.password) throw new Error();
  } catch { return new Response('Billing preview is not configured.', {status:503}); }
  const headers = {
    'Access-Control-Allow-Origin': site.origin, 'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json',
  };
  const reply = (body: object, status = 200) => Response.json(body, {headers, status});
  if (request.method === 'OPTIONS') return new Response(null, {headers});
  if (request.method !== 'POST') return reply({error:'Method not allowed.'}, 405);
  const signature = request.headers.get('stripe-signature');
  try {
    if (signature) {
      const key = env('V5_STRIPE_SECRET_KEY') || env('STRIPE_SECRET_KEY');
      const secret = env('V5_STRIPE_WEBHOOK_SECRET');
      if (!/^(sk|rk)_test_/.test(key) || !secret.startsWith('whsec_')) {
        return reply({error:'Test webhook is not configured.'}, 503);
      }
      const api = new Stripe(key, {httpClient:Stripe.createFetchHttpClient()});
      let event;
      try {
        event = await api.webhooks.constructEventAsync(
          await request.text(), signature, secret, undefined, Stripe.createSubtleCryptoProvider()
        );
      } catch { return reply({error:'Invalid Stripe signature.'}, 400); }
      if (event.livemode) return reply({error:'Live events are disabled.'}, 400);
      if (!['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted'].includes(event.type)) {
        return reply({received:true});
      }
      const object = event.data.object as Stripe.Subscription;
      if (typeof object.customer !== 'string') return reply({error:'Unexpected Stripe customer.'}, 400);
      const customer = object.customer;
      const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {auth:{persistSession:false}});
      const owner = await admin.from('v5_billing_customers').select('user_id').eq('customer_id',customer).maybeSingle();
      if (owner.error) throw owner.error;
      if (owner.data) {
        const subscriptions = await stripe('subscriptions?' + new URLSearchParams({customer,status:'all',limit:'100'}));
        if (subscriptions.has_more) throw new Error('Billing history requires review.');
        await reconcile(admin, owner.data.user_id, customer, subscriptions);
      }
      return reply({received:true});
    }
    if (request.headers.get('origin') !== site.origin) return reply({error:'Origin is not authorized.'}, 403);
    const auth = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {auth:{persistSession:false}});
    const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return reply({error:'Sign in first.'}, 401);
    const {data:{user},error:authError} = await auth.auth.getUser(token);
    if (authError || !user || user.is_anonymous) return reply({error:'Sign in first.'}, 401);
    const {action, selection} = await request.json();
    if (!['checkout','portal','refresh'].includes(action)) return reply({error:'Invalid request.'}, 400);
    const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {auth:{persistSession:false}});
    const {data: record, error: lookupError} = await db.from('v5_billing_customers')
      .select('customer_id').eq('user_id', user.id).maybeSingle();
    if (lookupError) throw lookupError;
    let customer = record?.customer_id;
    if (action === 'checkout' && !customer) {
      const saved = await stripe('customers', {'metadata[masterclass_user]':user.id}, 'v5-customer-' + user.id);
      const {error} = await db.from('v5_billing_customers').insert({user_id:user.id,customer_id:saved.id});
      if (error && error.code !== '23505') throw error;
      const current = await db.from('v5_billing_customers').select('customer_id').eq('user_id',user.id).single();
      if (current.error) throw current.error;
      customer = current.data.customer_id;
    }
    if (!customer) return reply({error:'No test billing account yet.'}, 404);
    if (action === 'portal') {
      const config = env('V5_STRIPE_PORTAL_CONFIGURATION');
      if (!config) return reply({error:'The test cancellation portal is not configured.'}, 503);
      const portal = await stripe('billing_portal/sessions', {customer,return_url:site.href,configuration:config});
      return reply({url:portal.url});
    }
    const subscriptions = await stripe('subscriptions?' + new URLSearchParams({customer,status:'all',limit:'100'}));
    if (subscriptions.has_more) throw new Error('Billing history requires review.');
    if (action === 'refresh') return reply(await reconcile(db, user.id, customer, subscriptions));
    if (typeof selection !== 'string' || !Object.hasOwn(catalog,selection)) return reply({error:'Invalid plan.'}, 400);
    if (subscriptions.data.some((entry: {status:string}) => !['canceled','incomplete_expired'].includes(entry.status))) {
      return reply({error:'Manage your existing test subscription in the billing portal.'}, 409);
    }
    const [plan, cents, interval, trialDays] = catalog[selection as Selection];
    const priceId = env('V5_STRIPE_PRICE_' + selection.toUpperCase());
    if (!/^price_[a-zA-Z0-9]+$/.test(priceId)) return reply({error:'This test price is not configured.'}, 503);
    const price = await stripe('prices/' + priceId);
    if (price.livemode !== false || !price.active || price.currency !== 'usd' || price.unit_amount !== cents ||
      price.recurring?.interval !== interval || price.recurring?.interval_count !== 1) {
      return reply({error:'Test price does not match the displayed plan.'}, 503);
    }
    const openSessions = await stripe('checkout/sessions?' + new URLSearchParams({customer,status:'open',limit:'1'}));
    if (openSessions.data.length) {
      const open = openSessions.data[0];
      if (open.metadata?.selection !== selection) return reply({error:'An unfinished test checkout already exists for another plan.'}, 409);
      return reply({url:open.url});
    }
    const success = new URL(site);
    success.searchParams.set('billing', 'test-complete');
    const fields: Record<string, string> = {
      mode:'subscription',customer,success_url:success.href,cancel_url:site.href,
      'line_items[0][price]':priceId,'line_items[0][quantity]':'1',
      'metadata[selection]':selection,'subscription_data[metadata][plan]':plan,
    };
    if (trialDays && !subscriptions.data.length) fields['subscription_data[trial_period_days]'] = String(trialDays);
    const checkout = await stripe('checkout/sessions', fields, 'v5-checkout-' + user.id + '-' + Math.floor(Date.now()/60000));
    return reply({url:checkout.url});
  } catch (error) {
    console.error('V5 billing request failed', error instanceof Error ? error.name : 'database error');
    return reply({error:'Test billing is unavailable. Try again later.'}, 503);
  }
});
