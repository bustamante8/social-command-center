// Sign-in page: email + password through Supabase Auth, and "forgot password".
(function () {
  if (!window.SCC) return;
  const sb = SCC.sb, $ = s => document.getElementById(s);
  const b = SCC.brand();
  if (b.name) $('bn').textContent = b.name;
  if (b.tag) $('bt').textContent = b.tag;

  // Already signed in? Go straight to the dashboard.
  sb.auth.getSession().then(({ data }) => { if (data.session) location.replace('/app/'); });
  $('remember').checked = SCC.remembered();

  const show = id => { $('signin').hidden = id !== 'signin'; $('forgot').hidden = id !== 'forgot'; };
  $('toForgot').onclick = () => { $('femail').value = $('email').value; show('forgot'); $('femail').focus(); };
  $('toSignin').onclick = () => { show('signin'); $('email').focus(); };

  const friendly = e => {
    const m = (e && e.message) || '';
    if (/invalid login credentials/i.test(m)) return 'That email and password don’t match. Try again or reset your password.';
    if (/email not confirmed/i.test(m)) return 'This account hasn’t been confirmed yet. Check your inbox for the confirmation email.';
    if (/rate limit|too many/i.test(m)) return 'Too many attempts. Please wait a few minutes and try again.';
    if (/fetch|network/i.test(m)) return 'Can’t reach the server. Check your connection and try again.';
    return m || 'Something went wrong. Please try again.';
  };

  $('signin').addEventListener('submit', async e => {
    e.preventDefault();
    const email = $('email').value.trim(), password = $('password').value;
    if (!email || !password) { $('err').textContent = 'Enter your email and password.'; $('err').hidden = false; return; }
    $('go').disabled = true; $('go').textContent = 'Signing in…'; $('err').hidden = true;
    SCC.setRemember($('remember').checked);
    const { error } = await sb.auth.signInWithPassword({ email, password });
    $('password').value = '';
    if (error) { $('err').textContent = friendly(error); $('err').hidden = false; $('go').disabled = false; $('go').textContent = 'Sign in'; return; }
    location.replace('/app/');
  });

  $('forgot').addEventListener('submit', async e => {
    e.preventDefault();
    const email = $('femail').value.trim();
    if (!email) return;
    $('fgo').disabled = true;
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/reset-password' });
    $('fgo').disabled = false;
    $('fmsg').hidden = false;
    // Same message either way, so the form never reveals which emails have accounts.
    $('fmsg').textContent = error && /rate limit/i.test(error.message)
      ? 'Too many reset emails were requested. Please wait and try again later.'
      : 'If that email has an account, a reset link is on its way. Check your inbox (and spam folder).';
  });
})();
