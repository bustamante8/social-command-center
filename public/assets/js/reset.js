// Handles password-reset links and invitation links (both land here),
// then lets the person set a new password.
(function () {
  if (!window.SCC) return;
  const sb = SCC.sb, $ = s => document.getElementById(s);
  const b = SCC.brand(); if (b.name) $('bn').textContent = b.name;

  // Supabase puts any link error in the address (e.g. an expired link).
  const h = new URLSearchParams(location.hash.slice(1) || location.search.slice(1));
  const linkErr = h.get('error_description');

  let shown = false;
  const ready = session => {
    if (shown || !session) return; shown = true;
    $('who').textContent = session.user.email;
    $('wait').hidden = true; $('setpw').hidden = false; $('p1').focus();
  };
  const fail = msg => { if (shown) return; $('wait').hidden = true; $('bad').hidden = false; if (msg) $('badmsg').textContent = msg + ' Request a new link from the sign-in page.'; };

  if (linkErr) { fail(linkErr.replace(/\+/g, ' ') + '.'); return; }
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN' || event === 'INITIAL_SESSION') ready(session);
  });
  sb.auth.getSession().then(({ data }) => ready(data.session));
  setTimeout(() => { if (!shown) fail(); }, 6000);

  $('setpw').addEventListener('submit', async e => {
    e.preventDefault();
    const p1 = $('p1').value, p2 = $('p2').value, err = $('err');
    err.hidden = true;
    if (p1.length < 10) { err.textContent = 'Use at least 10 characters.'; err.hidden = false; return; }
    if (p1 !== p2) { err.textContent = 'The two passwords don’t match.'; err.hidden = false; return; }
    $('go').disabled = true;
    const { error } = await sb.auth.updateUser({ password: p1 });
    $('p1').value = $('p2').value = '';
    if (error) { err.textContent = error.message; err.hidden = false; $('go').disabled = false; return; }
    $('msg').textContent = 'Password saved. Opening your dashboard…'; $('msg').hidden = false;
    history.replaceState(null, '', location.pathname);
    setTimeout(() => location.replace('/app/'), 900);
  });
})();
