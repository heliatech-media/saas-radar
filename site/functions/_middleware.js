import { verifyMfaSessionCookie } from "./api/sentinel/auth.js";

function renderMfaLoginHtml() {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex,nofollow" />
  <title>HeliaTech Sentinel // Authentification MFA</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      padding: 1.25rem; background: radial-gradient(circle at top, #0c1729, #04070d 65%);
      color: #e2e8f0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    }
    .card {
      width: 100%; max-width: 460px; background: rgba(9, 14, 24, 0.96);
      border: 1px solid rgba(56, 189, 248, 0.28); border-radius: 1.25rem;
      padding: 1.75rem; box-shadow: 0 25px 60px rgba(0,0,0,0.65);
    }
    .pill {
      display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.3rem 0.75rem;
      border-radius: 999px; background: rgba(14, 165, 233, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.3); color: #38bdf8;
      font-family: ui-monospace, monospace; font-size: 0.7rem; font-weight: 700; letter-spacing: 0.05em;
    }
    h1 { margin: 0.9rem 0 0.35rem; font-size: 1.25rem; font-weight: 800; color: #fff; }
    p.sub { margin: 0 0 1.25rem; font-size: 0.8rem; color: #94a3b8; line-height: 1.5; }
    label { display: block; font-size: 0.7rem; font-family: ui-monospace, monospace; text-transform: uppercase; color: #94a3b8; margin-bottom: 0.4rem; }
    input {
      width: 100%; padding: 0.75rem 0.9rem; border-radius: 0.75rem; background: #040811;
      border: 1px solid #1e293b; color: #fff; font-family: ui-monospace, monospace; font-size: 0.9rem;
      outline: none; transition: border-color 0.15s;
    }
    input:focus { border-color: #38bdf8; }
    button {
      width: 100%; margin-top: 0.9rem; padding: 0.8rem 1rem; border: none; border-radius: 0.75rem;
      background: linear-gradient(135deg, #06b6d4, #6366f1); color: #fff; font-weight: 800;
      font-size: 0.82rem; letter-spacing: 0.03em; cursor: pointer;
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    button.sec {
      background: #0f172a; border: 1px solid #334155; color: #cbd5e1; margin-top: 0.5rem; font-weight: 600;
    }
    .err {
      margin-top: 0.8rem; padding: 0.65rem 0.85rem; border-radius: 0.65rem;
      background: rgba(244, 63, 94, 0.12); border: 1px solid rgba(244, 63, 94, 0.35);
      color: #fda4af; font-size: 0.75rem; font-family: ui-monospace, monospace;
    }
    .qr-wrap {
      background: #ffffff; padding: 0.75rem; border-radius: 0.75rem; display: inline-block; margin: 0.6rem 0;
    }
    .qr-wrap svg { display: block; width: 170px; height: 170px; }
    .code-box {
      padding: 0.6rem; border-radius: 0.6rem; background: #03060c; border: 1px solid #1e293b;
      font-family: ui-monospace, monospace; font-size: 0.72rem; color: #67e8f9; word-break: break-all;
    }
    .backups {
      display: grid; grid-template-columns: repeat(2, 1fr); gap: 0.35rem; margin-top: 0.5rem;
      font-family: ui-monospace, monospace; font-size: 0.72rem;
    }
    .backups span { background: #03060c; border: 1px solid #1e293b; padding: 0.3rem 0.5rem; border-radius: 0.4rem; text-align: center; color: #fde68a; }
    .hidden { display: none !important; }
    .foot { margin-top: 1.25rem; padding-top: 0.85rem; border-top: 1px solid #1e293b; font-size: 0.68rem; color: #64748b; font-family: ui-monospace, monospace; display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <div class="card">
    <span class="pill">PROTECTION EDGE + MFA TOTP (RFC 6238)</span>
    <h1>HeliaTech Sentinel // Accès Souverain</h1>
    <p class="sub">Authentification obligatoire par mot de passe et code Authenticator (Google Authenticator / Authy / Apple Passwords).</p>

    <form id="step-pw">
      <label for="inp-pw">Mot de passe Patron</label>
      <input id="inp-pw" type="password" autocomplete="current-password" placeholder="Entrez votre mot de passe..." required />
      <button id="btn-pw" type="submit">Continuer → Vérification MFA</button>
    </form>

    <form id="step-mfa" class="hidden">
      <label for="inp-code">Code Authenticator (6 chiffres) ou Code de Secours</label>
      <input id="inp-code" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" required />
      <button id="btn-mfa" type="submit">Valider &amp; Ouvrir la Console</button>
      <button type="button" class="sec" onclick="resetFlow()">← Changer de mot de passe</button>
    </form>

    <form id="step-enroll" class="hidden">
      <p class="sub" style="margin-bottom:0.6rem;color:#cbd5e1;">
        <strong>Configuration MFA requise (1ère connexion) :</strong> Scannez ce QR Code dans votre application Authenticator puis saisissez le code à 6 chiffres généré.
      </p>
      <div style="text-align:center;">
        <div id="enroll-qr" class="qr-wrap"></div>
      </div>
      <label>Clé manuelle Base32 (si scan impossible)</label>
      <div id="enroll-secret" class="code-box"></div>
      <label style="margin-top:0.75rem;">8 Codes de Secours (usage unique — à conserver !)</label>
      <div id="enroll-backups" class="backups"></div>
      <label for="inp-enroll-code" style="margin-top:0.85rem;">Confirmer le premier code à 6 chiffres *</label>
      <input id="inp-enroll-code" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" required />
      <button id="btn-enroll" type="submit">Activer MFA &amp; Entrer</button>
    </form>

    <div id="err-box" class="err hidden"></div>
    <div class="foot">
      <span>D1 HMAC-SHA256 HttpOnly</span>
      <span>Zero Static Secret Leak</span>
    </div>
  </div>
  <script>
    let pendingToken = '';
    let enrollSecret = '';
    let enrollBackups = [];

    function showErr(msg) {
      const el = document.getElementById('err-box');
      el.textContent = msg;
      el.classList.remove('hidden');
    }
    function hideErr() { document.getElementById('err-box').classList.add('hidden'); }
    function resetFlow() {
      hideErr();
      document.getElementById('step-pw').classList.remove('hidden');
      document.getElementById('step-mfa').classList.add('hidden');
      document.getElementById('step-enroll').classList.add('hidden');
      document.getElementById('inp-pw').value = '';
      document.getElementById('inp-pw').focus();
    }

    async function sha256Hex(str) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    document.getElementById('step-pw').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideErr();
      const btn = document.getElementById('btn-pw');
      const pw = document.getElementById('inp-pw').value.trim();
      if (!pw) return;
      btn.disabled = true;
      try {
        const digest = await sha256Hex(pw);
        const res = await fetch('/api/sentinel/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ action: 'LOGIN_PASSWORD', password_digest: digest })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        pendingToken = data.pending_token;
        document.getElementById('step-pw').classList.add('hidden');
        if (data.step === 'MFA_ENROLL_REQUIRED') {
          enrollSecret = data.secret_base32;
          enrollBackups = data.backup_codes || [];
          document.getElementById('enroll-qr').innerHTML = data.qr_svg || '';
          document.getElementById('enroll-secret').textContent = enrollSecret;
          document.getElementById('enroll-backups').innerHTML = enrollBackups.map(c => '<span>' + c + '</span>').join('');
          document.getElementById('step-enroll').classList.remove('hidden');
          document.getElementById('inp-enroll-code').focus();
        } else {
          document.getElementById('step-mfa').classList.remove('hidden');
          document.getElementById('inp-code').focus();
        }
      } catch (err) {
        showErr(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('step-mfa').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideErr();
      const btn = document.getElementById('btn-mfa');
      const code = document.getElementById('inp-code').value.trim();
      btn.disabled = true;
      try {
        const res = await fetch('/api/sentinel/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ action: 'VERIFY_MFA', pending_token: pendingToken, code })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        window.location.reload();
      } catch (err) {
        showErr(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('step-enroll').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideErr();
      const btn = document.getElementById('btn-enroll');
      const code = document.getElementById('inp-enroll-code').value.trim();
      btn.disabled = true;
      try {
        const res = await fetch('/api/sentinel/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            action: 'ENROLL_MFA_CONFIRM',
            pending_token: pendingToken,
            secret_base32: enrollSecret,
            backup_codes: enrollBackups,
            code
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        window.location.reload();
      } catch (err) {
        showErr(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);

  // 1. Strict 301 Redirect www.heliatech.online -> heliatech.online
  if (url.hostname === 'www.heliatech.online') {
    url.hostname = 'heliatech.online';
    return Response.redirect(url.toString(), 301);
  }

  // 2. Strict 301 Confinement for Marketplace & Templates
  if (
    url.pathname === '/marketplace' ||
    url.pathname.startsWith('/marketplace/') ||
    url.pathname === '/templates' ||
    url.pathname.startsWith('/templates/')
  ) {
    return Response.redirect('https://heliatech.online/', 301);
  }

  // 3. Static duplicate blog redirects & canonical /reviews/ -> /radar/ 301
  const duplicateRedirects = {
    '/reviews': '/radar/',
    '/reviews/': '/radar/',
    '/blog/riverside': '/blog/riverside-evolution-guide-2026/',
    '/blog/riverside/': '/blog/riverside-evolution-guide-2026/',
    '/blog/riverside-fm-evolution-guide-2026': '/blog/riverside-evolution-guide-2026/',
    '/blog/riverside-fm-evolution-guide-2026/': '/blog/riverside-evolution-guide-2026/',
    '/blog/tally': '/blog/tally-evolution-guide-2026/',
    '/blog/tally/': '/blog/tally-evolution-guide-2026/',
    '/blog/descript': '/blog/descript-evolution-guide-2026/',
    '/blog/descript/': '/blog/descript-evolution-guide-2026/',
    '/blog/resend': '/blog/resend-evolution-guide-2026/',
    '/blog/resend/': '/blog/resend-evolution-guide-2026/',
    '/blog/screenstudio-evolution-guide-2026': '/blog/screen-studio-evolution-guide-2026/',
    '/blog/screenstudio-evolution-guide-2026/': '/blog/screen-studio-evolution-guide-2026/',
    '/reviews/papaya-global': '/blog/papaya-global-2026-pricing-rate-card-leaks/',
    '/reviews/papaya-global/': '/blog/papaya-global-2026-pricing-rate-card-leaks/'
  };

  const cleanPath = url.pathname.replace(/\/+$/, '') || '/';
  if (duplicateRedirects[url.pathname] || duplicateRedirects[cleanPath]) {
    const target = duplicateRedirects[url.pathname] || duplicateRedirects[cleanPath];
    return Response.redirect(new URL(target, 'https://heliatech.online').toString(), 301);
  }

  // 4. Edge Authentication Gate for Sentinel Administration & Governance APIs
  const isAuthEndpoint = (
    url.pathname === '/api/sentinel/auth' ||
    url.pathname === '/api/sentinel/auth/'
  );

  const isProtectedAdminRoute = (
    url.pathname === '/sentinel/admin' ||
    url.pathname.startsWith('/sentinel/admin/') ||
    url.pathname === '/sentinel/suivicontrol' ||
    url.pathname.startsWith('/sentinel/suivicontrol/') ||
    url.pathname === '/api/sentinel' ||
    url.pathname.startsWith('/api/sentinel/')
  );

  if (isProtectedAdminRoute && !isAuthEndpoint) {
    if (context.request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Cf-Access-Jwt-Assertion',
          'Access-Control-Max-Age': '86400'
        }
      });
    }

    const cfJwt = context.request.headers.get('Cf-Access-Jwt-Assertion');
    const cfEmail = context.request.headers.get('Cf-Access-Authenticated-User-Email');
    const authHeader = context.request.headers.get('Authorization') || '';
    const cookieHeader = context.request.headers.get('Cookie') || '';

    const hasCfAccess = !!(cfJwt || cfEmail || (cookieHeader.includes('CF_Authorization') && cookieHeader.length > 50));

    // Only accept Bearer token if SENTINEL_ADMIN_KEY is configured as a private Cloudflare Worker Secret (never hardcoded in public Git)
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
    const envSecret = context.env?.SENTINEL_ADMIN_KEY;
    const hasEnvBearer = Boolean(envSecret && bearerToken && bearerToken === envSecret);

    // Cryptographically signed HttpOnly MFA session verified against D1
    const mfaSession = await verifyMfaSessionCookie(cookieHeader, context.env?.DB);
    const hasMfaSession = Boolean(mfaSession && mfaSession.mfa_verified);

    const isAuthorized = hasCfAccess || hasMfaSession || hasEnvBearer;

    if (isAuthorized) {
      const response = await context.next();
      const secured = new Response(response.body, response);
      secured.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
      secured.headers.set('Cache-Control', 'private, no-cache, no-store, must-revalidate');
      return secured;
    }

    if (url.pathname.startsWith('/api/sentinel')) {
      return new Response(JSON.stringify({ error: "Unauthorized access to Sentinel Admin API (MFA required)", status: 401 }), {
        status: 401,
        headers: {
          'Content-Type': 'application/json',
          'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
          'Cache-Control': 'no-store, private'
        }
      });
    }

    return new Response(renderMfaLoginHtml(), {
      status: 401,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
        'Cache-Control': 'private, no-cache, no-store, must-revalidate'
      }
    });
  }

  // Proceed to origin
  const response = await context.next();

  // 5. Smart Fallback for legacy /images/blog/<full-slug>.png 404s
  if (response.status === 404 && url.pathname.startsWith('/images/blog/') && url.pathname.endsWith('.png')) {
    const filename = url.pathname.slice('/images/blog/'.length, -4);
    let candidate = filename
      .replace(/-evolution-guide-2026$/, '')
      .replace(/-2026.*$/, '');

    if (candidate.includes('-vs-')) {
      candidate = candidate.split('-vs-')[0];
    } else if (candidate.startsWith('clickup-')) {
      candidate = 'clickup';
    } else if (candidate.startsWith('elevenlabs-')) {
      candidate = 'elevenlabs';
    } else if (candidate.startsWith('screenstudio')) {
      candidate = 'screenstudio';
    } else if (candidate.startsWith('riverside-fm')) {
      candidate = 'riverside-fm';
    }

    const candidateUrl = new URL(`/images/blog/${candidate}.png`, url.origin);
    if (context.env?.ASSETS) {
      try {
        const assetCheck = await context.env.ASSETS.fetch(new Request(candidateUrl.toString()));
        if (assetCheck.status === 200) {
          return Response.redirect(candidateUrl.toString(), 301);
        }
      } catch (_) {}
    }
    return Response.redirect(new URL('/images/blog/cursor.png', url.origin).toString(), 302);
  }

  return response;
}
