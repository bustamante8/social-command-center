// Runs on Vercel at deploy time (npm run build).
// Writes public/assets/js/config.js from your Vercel environment variables, so no
// keys are committed to your code. Only the PUBLIC publishable key goes in it.
import { writeFileSync } from 'node:fs';

const url = (process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
const key = (process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();

const fail = m => { console.error('\n✖ ' + m + '\n'); process.exit(1); };
if (!url || !key) fail('Missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY. Add both in Vercel > Settings > Environment Variables, then redeploy.');
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && !/^https:\/\//.test(url)) fail('SUPABASE_URL should look like https://xxxx.supabase.co');

// Safety net: refuse to publish a secret key to the browser.
if (/^sb_secret_/.test(key)) fail('SUPABASE_PUBLISHABLE_KEY contains a SECRET key (sb_secret_…). Use the publishable key (sb_publishable_…) here. The secret key belongs only in SUPABASE_SECRET_KEY.');
if (/^eyJ/.test(key)) {
  try {
    const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString());
    if (payload.role === 'service_role') fail('SUPABASE_PUBLISHABLE_KEY contains the service_role key. Never put that key in the browser.');
  } catch { /* not a JWT we can read; continue */ }
}

writeFileSync('public/assets/js/config.js',
  `// Generated at deploy time. The publishable key is safe to expose; data is protected by Row Level Security.\nwindow.SCC_CONFIG=${JSON.stringify({ supabaseUrl: url, supabaseKey: key })};\n`);
console.log('✓ Wrote public/assets/js/config.js for ' + url);
