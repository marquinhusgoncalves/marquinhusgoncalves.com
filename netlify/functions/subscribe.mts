import type { Config, Context } from '@netlify/functions';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_KEY!,
);

const ML_API_URL = process.env.ML_API_URL!;
const ML_API_KEY = process.env.ML_API_KEY!;
const ML_GROUP_ID = process.env.ML_GROUP_ID;

type Body = {
  email?: string;
  source?: string;
  variant?: string;
  locale?: string;
  tags?: string[];
};

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
} as const;

function ok(payload: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ ok: true, ...payload }), {
    status: 200,
    headers: JSON_HEADERS,
  });
}

function bad(statusCode = 400, message = 'bad_request') {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status: statusCode,
    headers: JSON_HEADERS,
  });
}

export const config: Config = {
  method: 'POST',
};

type SyncResult = 'ok' | 'invalid_email' | 'failed';

// A 422 can also come from a bad group id or field, which retrying or another
// email would not fix, so only an error on the email field counts as invalid.
function rejectsEmail(responseText: string): boolean {
  try {
    const parsed: unknown = JSON.parse(responseText);
    const errors = (parsed as { errors?: Record<string, unknown> })?.errors;
    return Boolean(errors && 'email' in errors);
  } catch {
    return false;
  }
}

function syncFailure(result: Exclude<SyncResult, 'ok'>): Response {
  return result === 'invalid_email'
    ? bad(400, 'invalid_email')
    : bad(502, 'mailerlite_error');
}

// MailerLite upserts by email, so calling it again for a pending subscriber is
// safe and recovers one whose first sync failed. resubscribe is only sent when
// the person left on their own (unsubscribed or reported spam) and is now
// asking to join again; a bounced address is never reactivated.
async function syncMailerLite(
  email: string,
  source: string,
  locale: string,
  resubscribe: boolean,
): Promise<SyncResult> {
  const payload: Record<string, unknown> = {
    email,
    fields: { source, locale },
    status: 'unconfirmed',
  };
  if (ML_GROUP_ID) payload.groups = [ML_GROUP_ID];
  if (resubscribe) payload.resubscribe = true;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(`${ML_API_URL}/subscribers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ML_API_KEY}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (res.ok) return 'ok';

    const text = await res.text();
    console.error('MailerLite error', res.status, text);
    return res.status === 422 && rejectsEmail(text)
      ? 'invalid_email'
      : 'failed';
  } catch (mlError) {
    const reason =
      mlError instanceof Error && mlError.name === 'AbortError'
        ? 'timeout'
        : mlError;
    console.error('MailerLite request failed:', reason);
    return 'failed';
  } finally {
    clearTimeout(timeout);
  }
}

export default async function handler(
  request: Request,
  context: Context,
): Promise<Response> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY) {
    console.error('Missing Supabase configuration');
    return bad(500, 'configuration_error');
  }

  if (!process.env.ML_API_URL || !process.env.ML_API_KEY) {
    console.error('Missing MailerLite configuration');
    return bad(500, 'configuration_error');
  }

  try {
    let body: Body;
    try {
      const text = await request.text();
      body = text ? JSON.parse(text) : {};
    } catch (parseError) {
      console.error('JSON parse error:', parseError);
      return bad(400, 'invalid_json');
    }

    const norm = String(body.email || '')
      .trim()
      .toLowerCase();
    const source = (body.source || 'blog').trim().slice(0, 64);
    const variant = (body.variant || 'main').trim().slice(0, 64);
    const locale = (body.locale || 'pt').trim().slice(0, 16);
    const tags = Array.isArray(body.tags)
      ? body.tags.filter(Boolean).slice(0, 20)
      : [];

    if (!/^\S+@\S+\.\S+$/.test(norm)) return bad(400, 'invalid_email');

    const ip = context.ip ?? null;
    const ua = request.headers.get('user-agent') ?? null;

    const { data: existing, error: selErr } = await supabase
      .from('subscribers')
      .select('email,status')
      .eq('email', norm)
      .maybeSingle();

    if (selErr) {
      console.error('select error', selErr);
      return bad(500, 'db_select_error');
    }

    if (existing?.status === 'confirmed') {
      await supabase
        .from('subscribers')
        .update({
          source,
          variant,
          locale,
          consent_ip: ip,
          consent_user_agent: ua,
        })
        .eq('email', norm);
      return ok({ already: true, status: 'confirmed' });
    }

    if (existing?.status === 'pending') {
      const resync = await syncMailerLite(norm, source, locale, false);
      if (resync !== 'ok') return syncFailure(resync);
      return ok({ already: true, status: 'pending' });
    }

    if (!existing) {
      const { error: insErr } = await supabase.from('subscribers').insert({
        email: norm,
        status: 'pending',
        source,
        variant,
        locale,
        tags,
        consent_ip: ip,
        consent_user_agent: ua,
      });
      if (insErr) {
        console.error('insert error', insErr);
        return bad(500, 'db_insert_error');
      }
    } else {
      const { error: updErr } = await supabase
        .from('subscribers')
        .update({
          status: 'pending',
          source,
          variant,
          locale,
          tags,
          consent_ip: ip,
          consent_user_agent: ua,
        })
        .eq('email', norm);
      if (updErr) {
        console.error('update error', updErr);
        return bad(500, 'db_update_error');
      }
    }

    // The row stays pending on failure, so a retry goes through the pending
    // branch above and syncs again.
    const sync = await syncMailerLite(
      norm,
      source,
      locale,
      existing?.status === 'unsubscribed' || existing?.status === 'junk',
    );
    if (sync !== 'ok') return syncFailure(sync);

    return ok({ created: !existing, status: 'pending' });
  } catch (e: unknown) {
    console.error('subscribe error', e);
    return bad(500, 'server_error');
  }
}
