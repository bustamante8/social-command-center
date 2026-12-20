// Shared Supabase connection used by every page.
// The publishable key below comes from config.js, which is generated at deploy time
// from Vercel environment variables. It is designed to be public: all data is
// protected by Row Level Security in the database. No secret key is ever sent to the browser.
(function () {
  const cfg = window.SCC_CONFIG || {};
  if (!cfg.supabaseUrl || !cfg.supabaseKey || !window.supabase) {
    document.addEventListener('DOMContentLoaded', () => {
      document.body.innerHTML = '<div class="boot"><h3>Setup needed</h3><p>The site is missing its Supabase settings. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in Vercel, then redeploy.</p></div>';
    });
    return;
  }

  // "Keep me signed in": when off, the session lives only until the browser is closed.
  // Only Supabase's session tokens are stored. Passwords are never stored anywhere in the browser.
  const REM = 'scc-remember';
  const keep = () => { try { return localStorage.getItem(REM) !== '0'; } catch (e) { return true; } };
  const storage = {
    getItem(k) { try { return (keep() ? localStorage : sessionStorage).getItem(k); } catch (e) { return null; } },
    setItem(k, v) { try { (keep() ? localStorage : sessionStorage).setItem(k, v); } catch (e) {} },
    removeItem(k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (e) {} }
  };

  window.SCC = {
    sb: window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
      auth: { storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' }
    }),
    setRemember(on) { try { localStorage.setItem(REM, on ? '1' : '0'); } catch (e) {} },
    remembered: keep,
    // Last-used branding, cached so the sign-in page can match your theme. Not sensitive.
    brand() { try { return JSON.parse(localStorage.getItem('scc-brand') || '{}'); } catch (e) { return {}; } },
    saveBrand(b) { try { localStorage.setItem('scc-brand', JSON.stringify(b)); } catch (e) {} },
    applyBrandTheme() {
      const b = this.brand(), d = document.documentElement;
      if (b.p) d.dataset.pal = b.p;
      if (b.m) d.dataset.theme = b.m;
    }
  };
  window.SCC.applyBrandTheme();
})();
