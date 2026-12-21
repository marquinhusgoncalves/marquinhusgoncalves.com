import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Config, Context } from '@netlify/functions';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_KEY!,
);

export const config: Config = {
  method: 'POST',
};

type MailerLiteSubscriber = {
  email?: string;
  forget_at?: string | null;
};

// A plain webhook sends one subscriber with `event` at the top level. A
// batchable webhook (required for subscriber.deleted) sends `type` with the
// subscriber nested, alone or inside an `events` array.
type WebhookPayload = MailerLiteSubscriber & {
  event?: string;
  type?: string;
  subscriber?: MailerLiteSubscriber;
  events?: WebhookPayload[];
};

type SubscriberEvent = {
  type: string;
  email: string;
  forgotten: boolean;
};

function verifySignature(
  rawBody: string,
  signature: string,
  secret: string,
): boolean {
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  if (signature.length !== expected.length) return false;
  try {
    return timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expected, 'hex'),
    );
  } catch {
    return false;
  }
}

function toEvents(payload: WebhookPayload): SubscriberEvent[] {
  const items = Array.isArray(payload.events) ? payload.events : [payload];

  return items.flatMap((item) => {
    const type = item.type ?? item.event;
    const subscriber = item.subscriber ?? item;
    if (!type || !subscriber.email) return [];
    return [
      {
        type,
        email: subscriber.email.toLowerCase(),
        forgotten: Boolean(subscriber.forget_at),
      },
    ];
  });
}

// Resolves to false when the database write failed, so the caller can answer
// with a non 2xx status and MailerLite retries the delivery.
async function applyEvent({
  type,
  email,
  forgotten,
}: SubscriberEvent): Promise<boolean> {
  const now = new Date().toISOString();
  const subscribers = supabase.from('subscribers');

  let result;
  switch (type) {
    case 'subscriber.active':
      result = await subscribers
        .update({ status: 'confirmed', confirmed_at: now })
        .eq('email', email);
      break;
    case 'subscriber.unsubscribed':
      result = await subscribers
        .update({ status: 'unsubscribed', unsubscribed_at: now })
        .eq('email', email);
      break;
    case 'subscriber.bounced':
      result = await subscribers
        .update({ status: 'bounced' })
        .eq('email', email);
      break;
    case 'subscriber.spam_reported':
      result = await subscribers.update({ status: 'junk' }).eq('email', email);
      break;
    case 'subscriber.deleted':
      // A forgotten subscriber asked for their data to be erased (GDPR), so
      // the row goes too instead of only changing status.
      result = forgotten
        ? await subscribers.delete().eq('email', email)
        : await subscribers.update({ status: 'deleted' }).eq('email', email);
      break;
    default:
      return true;
  }

  if (result.error) {
    console.error('webhook_db_error', type, result.error);
    return false;
  }
  return true;
}

export default async function handler(
  request: Request,
  _context: Context,
): Promise<Response> {
  const secrets = [
    process.env.ML_WEBHOOK_SECRET,
    process.env.ML_WEBHOOK_BATCH_SECRET,
  ].filter((value): value is string => Boolean(value));

  if (secrets.length === 0) {
    console.error('webhook_missing_secret');
    return new Response('Configuration error', { status: 500 });
  }

  const rawBody = await request.text();
  const signature =
    request.headers.get('Signature') ??
    request.headers.get('X-MailerLite-Signature') ??
    '';

  if (!secrets.some((secret) => verifySignature(rawBody, signature, secret))) {
    return new Response('Forbidden', { status: 403 });
  }

  let payload: WebhookPayload;
  try {
    payload = JSON.parse(rawBody || '{}') as WebhookPayload;
  } catch (e: unknown) {
    // A retry would carry the same body, so acknowledge it instead.
    console.error('webhook_invalid_json', e);
    return new Response('ignored', { status: 200 });
  }

  const events = toEvents(payload);
  if (events.length === 0) {
    return new Response('ignored', { status: 200 });
  }

  try {
    const results = await Promise.all(events.map(applyEvent));
    if (results.includes(false)) {
      return new Response('db_error', { status: 500 });
    }
    return new Response('ok', { status: 200 });
  } catch (e: unknown) {
    console.error('webhook_error', e);
    return new Response('error', { status: 500 });
  }
}
