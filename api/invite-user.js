// Vercel serverless function: POST /api/invite-user
// Lets an administrator invite a new user from the Admin > Users screen.
// It runs on Vercel's servers, so the Supabase SECRET key stays server-side
// (set it in Vercel as SUPABASE_SECRET_KEY; it is never sent to the browser).
import { createClient } from '@supabase/supabase-js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const url = process.env.SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return res.status(500).json({ error: 'The server is missing SUPABASE_URL or SUPABASE_SECRET_KEY. Add them in Vercel and redeploy.' });

  // 1. Who is calling? Verify their Supabase session token.
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign in first.' });
  const sb = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: who, error: whoErr } = await sb.auth.getUser(token);
  if (whoErr || !who || !who.user) return res.status(401).json({ error: 'Your session has expired. Sign in again.' });

  // 2. Only administrators may invite.
  const { data: me } = await sb.from('profiles').select('role').eq('id', who.user.id).maybeSingle();
  if (!me || me.role !== 'admin') return res.status(403).json({ error: 'Only administrators can invite users.' });

  // 3. Validate input.
  const body = typeof req.body === 'string' ? safeJson(req.body) : (req.body || {});
  const email = String(body.email || '').trim().toLowerCase();
  const role = ['admin', 'editor', 'viewer'].includes(body.role) ? body.role : 'editor';
  const clientIds = Array.isArray(body.clientIds) ? body.clientIds.filter(id => UUID.test(id)).slice(0, 100) : [];
  if (!EMAIL.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });

  // 4. Send the invitation email. The link opens /reset-password to choose a password.
  const site = (process.env.SITE_URL || `https://${req.headers['x-forwarded-host'] || req.headers.host}`).replace(/\/$/, '');
  const { data: inv, error: invErr } = await sb.auth.admin.inviteUserByEmail(email, { redirectTo: `${site}/reset-password` });
  if (invErr) {
    const m = invErr.message || 'Invite failed';
    if (/already been registered|already exists/i.test(m)) return res.status(409).json({ error: 'That email already has an account. Change their role and businesses in the table above.' });
    if (/not authorized/i.test(m)) return res.status(400).json({ error: 'Supabase refused to email that address. Set up custom SMTP in Supabase (see the setup guide) to invite people outside your Supabase team.' });
    return res.status(400).json({ error: m });
  }

  // 5. Set their role and which businesses they can open.
  const uid = inv.user.id;
  const { error: pErr } = await sb.from('profiles').upsert({ id: uid, email, role });
  if (pErr) return res.status(500).json({ error: 'Invite sent, but setting the role failed: ' + pErr.message });
  if (role !== 'admin' && clientIds.length) {
    const { error: aErr } = await sb.from('client_access').upsert(clientIds.map(client_id => ({ client_id, user_id: uid })));
    if (aErr) return res.status(500).json({ error: 'Invite sent, but granting access failed: ' + aErr.message });
  }
  return res.status(200).json({ ok: true });
}

function safeJson(s) { try { return JSON.parse(s); } catch { return {}; } }
