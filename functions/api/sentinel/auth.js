/**
 * Cloudflare Pages Function: /api/sentinel/auth
 * Real Server-Verified Authentication + RFC 6238 TOTP MFA + HMAC-SHA256 HttpOnly Sessions.
 * Backed by Cloudflare D1 (sentinel_auth_config, sentinel_mfa_sessions, sentinel_audit_logs).
 */
import { renderSVG } from "uqr";

// SHA-256 initial bootstrap digest (never plaintext password in git)
const INITIAL_PASSWORD_HASH = "83f6d4b7804084e6423326e80c384df10297a08ccfe32caf125d9eb99f4ac954";
const SESSION_COOKIE_NAME = "_helia_mfa_session";
const SESSION_TTL_SEC = 43200; // 12 hours
const PENDING_TTL_SEC = 600;   // 10 minutes
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, private",
  "X-Robots-Tag": "noindex, nofollow"
};

export function jsonRes(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders }
  });
}

export async function computeSha256(str) {
  const bytes = new TextEncoder().encode(String(str ?? ""));
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqual(a, b) {
  const s1 = String(a ?? "");
  const s2 = String(b ?? "");
  if (s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

function randomHex(byteLen = 32) {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return Array.from(buf).map(b => b.toString(16).padStart(2, "0")).join("");
}

function generateBase32Secret(byteLen = 20) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  let bits = 0;
  let value = 0;
  let output = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

async function generateTotpAtCounter(secretBase32, counter) {
  const keyBytes = base32Decode(secretBase32);
  if (keyBytes.length === 0) return "";
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const msg = new ArrayBuffer(8);
  const view = new DataView(msg);
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, msg));
  const offset = sig[sig.length - 1] & 0x0f;
  const bin =
    ((sig[offset] & 0x7f) << 24) |
    ((sig[offset + 1] & 0xff) << 16) |
    ((sig[offset + 2] & 0xff) << 8) |
    (sig[offset + 3] & 0xff);
  return String(bin % 1000000).padStart(6, "0");
}

async function verifyTotpCode(secretBase32, codeInput, windowSteps = 1) {
  const clean = String(codeInput || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean) || !secretBase32) return false;
  const currentCounter = Math.floor(Date.now() / 1000 / 30);
  for (let w = -windowSteps; w <= windowSteps; w++) {
    const candidate = await generateTotpAtCounter(secretBase32, currentCounter + w);
    if (candidate && constantTimeEqual(candidate, clean)) {
      return true;
    }
  }
  return false;
}

function b64UrlEncode(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function b64UrlDecode(b64u) {
  const padded = String(b64u || "").replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64u.length + 3) % 4);
  return decodeURIComponent(escape(atob(padded)));
}

async function hmacSha256Hex(secretHex, dataStr) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretHex),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(dataStr)));
  return Array.from(sig).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function signToken(payloadObj, secret) {
  const payloadB64 = b64UrlEncode(JSON.stringify(payloadObj));
  const sig = await hmacSha256Hex(secret, payloadB64);
  return `${payloadB64}.${sig}`;
}

async function verifySignedToken(tokenStr, secret) {
  try {
    const parts = String(tokenStr || "").split(".");
    if (parts.length !== 2) return null;
    const [payloadB64, sigHex] = parts;
    const expected = await hmacSha256Hex(secret, payloadB64);
    if (!constantTimeEqual(sigHex, expected)) return null;
    const parsed = JSON.parse(b64UrlDecode(payloadB64));
    if (!parsed || !parsed.exp || Date.now() > parsed.exp * 1000) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const map = {};
  for (const part of String(cookieHeader || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) map[k] = v;
  }
  return map;
}

export async function ensureAuthSchema(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS sentinel_auth_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      password_hash TEXT NOT NULL,
      totp_secret TEXT DEFAULT '',
      totp_enabled INTEGER NOT NULL DEFAULT 0,
      backup_codes_json TEXT DEFAULT '[]',
      session_secret TEXT NOT NULL,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT DEFAULT '',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_by TEXT DEFAULT 'system_init'
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS sentinel_mfa_sessions (
      session_id TEXT PRIMARY KEY,
      actor_email TEXT NOT NULL,
      mfa_verified INTEGER NOT NULL DEFAULT 0,
      user_agent TEXT DEFAULT '',
      ip_masked TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0
    )
  `).run();

  let row = await db.prepare("SELECT * FROM sentinel_auth_config WHERE id = 1").first();
  if (!row) {
    const sec = randomHex(32);
    await db.prepare(`
      INSERT INTO sentinel_auth_config (id, password_hash, totp_secret, totp_enabled, backup_codes_json, session_secret, failed_attempts, locked_until, updated_at, updated_by)
      VALUES (1, ?, '', 0, '[]', ?, 0, '', datetime('now'), 'system_init')
    `).bind(INITIAL_PASSWORD_HASH, sec).run();
    row = await db.prepare("SELECT * FROM sentinel_auth_config WHERE id = 1").first();
  }
  return row;
}

export async function verifyMfaSessionCookie(cookieHeader, db) {
  if (!db || !cookieHeader) return null;
  try {
    const cookies = parseCookies(cookieHeader);
    const rawCookie = cookies[SESSION_COOKIE_NAME];
    if (!rawCookie) return null;
    const cfg = await ensureAuthSchema(db);
    const parsed = await verifySignedToken(rawCookie, cfg.session_secret);
    if (!parsed || !parsed.sid) return null;
    const row = await db.prepare(
      "SELECT * FROM sentinel_mfa_sessions WHERE session_id = ? AND revoked = 0"
    ).bind(parsed.sid).first();
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) return null;
    return {
      session_id: row.session_id,
      actor_email: row.actor_email,
      mfa_verified: Boolean(row.mfa_verified),
      totp_enabled: Boolean(cfg.totp_enabled)
    };
  } catch (_) {
    return null;
  }
}

async function createSessionAndCookie(db, cfg, req, actorEmail, mfaVerified) {
  const sid = randomHex(16);
  const nowMs = Date.now();
  const expSec = Math.floor(nowMs / 1000) + SESSION_TTL_SEC;
  const expiresIso = new Date(expSec * 1000).toISOString();
  const ip = (req.headers.get("CF-Connecting-IP") || "").replace(/(\d+)\.(\d+)\.\d+\.\d+/, "$1.$2.x.x");
  const ua = (req.headers.get("User-Agent") || "").slice(0, 120);

  await db.prepare(`
    INSERT INTO sentinel_mfa_sessions (session_id, actor_email, mfa_verified, user_agent, ip_masked, created_at, expires_at, revoked)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)
  `).bind(sid, actorEmail, mfaVerified ? 1 : 0, ua, ip, new Date(nowMs).toISOString(), expiresIso).run();

  const token = await signToken({ sid, email: actorEmail, mfa: Boolean(mfaVerified), exp: expSec }, cfg.session_secret);
  const isHttps = new URL(req.url).protocol === "https:";
  const secureFlag = isHttps ? "; Secure" : "";
  const cookie = `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secureFlag}`;
  return { sid, cookie, expiresIso };
}

function clearSessionCookiesHeader(req) {
  const isHttps = new URL(req.url).protocol === "https:";
  const secureFlag = isHttps ? "; Secure" : "";
  return [
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`,
    `_helia_sentinel_auth=; Path=/; Max-Age=0`,
    `_helia_sentinel_auth_token=; Path=/; Max-Age=0`
  ];
}

async function logAuthAudit(db, actorEmail, action, target, detailsObj, newState) {
  try {
    const ts = new Date().toISOString();
    const sig = await computeSha256(`${ts}|${actorEmail}|${action}|${target}|${newState}|${JSON.stringify(detailsObj)}`);
    await db.prepare(`
      INSERT INTO sentinel_audit_logs (timestamp, actor_email, actor_role, action, target, details_json, previous_state, new_state, signature)
      VALUES (?, ?, 'owner', ?, ?, ?, 'AUTH_GATE', ?, ?)
    `).bind(ts, actorEmail, action, target, JSON.stringify(detailsObj), newState, sig).run();
  } catch (_) {}
}

function buildBackupCodesPlain(count = 8) {
  const list = [];
  for (let i = 0; i < count; i++) {
    const raw = randomHex(5).toUpperCase();
    list.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}`);
  }
  return list;
}

function buildEnrollBundle(secretBase32, accountEmail = "owner@heliatech.online") {
  const issuer = encodeURIComponent("HeliaTech Sentinel");
  const acct = encodeURIComponent(accountEmail);
  const otpauthUri = `otpauth://totp/${issuer}:${acct}?secret=${secretBase32}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
  const qrSvg = renderSVG(otpauthUri, { ecc: "M", border: 2, pixelSize: 5 });
  return { otpauthUri, qrSvg };
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
    },
  });
}

export async function onRequestGet(context) {
  try {
    const db = context.env?.DB;
    if (!db) return jsonRes({ authenticated: false, error: "Base D1 non connectée." }, 503);

    const cfg = await ensureAuthSchema(db);
    const cfJwt = context.request.headers.get("Cf-Access-Jwt-Assertion");
    const cfEmail = context.request.headers.get("Cf-Access-Authenticated-User-Email");
    const cookieHeader = context.request.headers.get("Cookie") || "";
    const hasCfAccess = Boolean(cfJwt || cfEmail || (cookieHeader.includes("CF_Authorization") && cookieHeader.length > 50));

    const sess = await verifyMfaSessionCookie(cookieHeader, db);
    let activeSessionsCount = 0;
    try {
      const cnt = await db.prepare("SELECT COUNT(*) as c FROM sentinel_mfa_sessions WHERE revoked = 0 AND expires_at > ?")
        .bind(new Date().toISOString()).first();
      activeSessionsCount = Number(cnt?.c || 0);
    } catch (_) {}

    const authenticated = Boolean(hasCfAccess || (sess && sess.mfa_verified));
    let backupRemaining = 0;
    try {
      backupRemaining = JSON.parse(cfg.backup_codes_json || "[]").length;
    } catch (_) {}

    return jsonRes({
      authenticated,
      mfa_enabled: Boolean(cfg.totp_enabled),
      mfa_verified: Boolean(hasCfAccess || sess?.mfa_verified),
      cf_access_active: hasCfAccess,
      user: cfEmail || sess?.actor_email || (authenticated ? "owner@heliatech.online" : null),
      role: authenticated ? "owner" : null,
      active_sessions_count: authenticated ? activeSessionsCount : 0,
      backup_codes_remaining: authenticated ? backupRemaining : 0,
      locked_until: cfg.locked_until && Date.parse(cfg.locked_until) > Date.now() ? cfg.locked_until : null,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    return jsonRes({ authenticated: false, error: err.message }, 500);
  }
}

export async function onRequestPost(context) {
  try {
    const db = context.env?.DB;
    if (!db) return jsonRes({ error: "Base D1 non disponible." }, 503);

    const cfg = await ensureAuthSchema(db);
    const body = await context.request.json().catch(() => ({}));
    const action = String(body.action || "").trim().toUpperCase();
    const cookieHeader = context.request.headers.get("Cookie") || "";
    const sess = await verifyMfaSessionCookie(cookieHeader, db);
    const cfEmail = context.request.headers.get("Cf-Access-Authenticated-User-Email");
    const hasCfAccess = Boolean(cfEmail || context.request.headers.get("Cf-Access-Jwt-Assertion"));
    const actorEmail = cfEmail || sess?.actor_email || "owner@heliatech.online";

    // Lockout check helper
    const checkLockout = () => {
      if (Number(cfg.failed_attempts || 0) >= 5 && cfg.locked_until && Date.parse(cfg.locked_until) > Date.now()) {
        const minsLeft = Math.max(1, Math.ceil((Date.parse(cfg.locked_until) - Date.now()) / 60000));
        return `Trop de tentatives échouées. Compte temporairement verrouillé (${minsLeft} min).`;
      }
      return null;
    };

    const recordFailure = async (auditAction, detail) => {
      const nextFails = Number(cfg.failed_attempts || 0) + 1;
      const lockedIso = nextFails >= 5 ? new Date(Date.now() + 5 * 60000).toISOString() : "";
      await db.prepare("UPDATE sentinel_auth_config SET failed_attempts = ?, locked_until = ? WHERE id = 1")
        .bind(nextFails, lockedIso).run();
      await logAuthAudit(db, actorEmail, auditAction, "sentinel:auth", { attempts: nextFails, ...detail }, "DENIED");
    };

    if (action === "LOGOUT") {
      if (sess?.session_id) {
        await db.prepare("UPDATE sentinel_mfa_sessions SET revoked = 1 WHERE session_id = ?").bind(sess.session_id).run();
        await logAuthAudit(db, actorEmail, "AUTH_LOGOUT", `session:${sess.session_id}`, {}, "REVOKED");
      }
      const headers = new Headers(JSON_HEADERS);
      for (const c of clearSessionCookiesHeader(context.request)) headers.append("Set-Cookie", c);
      return new Response(JSON.stringify({ success: true, message: "Session déconnectée." }), { status: 200, headers });
    }

    if (action === "LOGIN_PASSWORD") {
      const lockMsg = checkLockout();
      if (lockMsg) return jsonRes({ error: lockMsg }, 429);

      const candidateDigest = body.password_digest
        ? String(body.password_digest).trim().toLowerCase()
        : await computeSha256(String(body.password || "").trim());

      if (!candidateDigest || !constantTimeEqual(candidateDigest, cfg.password_hash)) {
        await recordFailure("AUTH_PASSWORD_FAILED", { reason: "invalid_password" });
        return jsonRes({ error: "Mot de passe incorrect." }, 401);
      }

      await db.prepare("UPDATE sentinel_auth_config SET failed_attempts = 0, locked_until = '' WHERE id = 1").run();
      const pendingExp = Math.floor(Date.now() / 1000) + PENDING_TTL_SEC;
      const pendingToken = await signToken({ stage: "MFA_PENDING", email: actorEmail, exp: pendingExp }, cfg.session_secret);

      if (cfg.totp_enabled === 1 && cfg.totp_secret) {
        return jsonRes({
          success: true,
          step: "MFA_REQUIRED",
          mfa_enabled: true,
          pending_token: pendingToken,
          message: "Mot de passe validé. Saisissez votre code Authenticator à 6 chiffres (ou un code de secours)."
        });
      }

      // First-time MFA Enrollment required
      const secretBase32 = generateBase32Secret(20);
      const { otpauthUri, qrSvg } = buildEnrollBundle(secretBase32, actorEmail);
      const backupCodes = buildBackupCodesPlain(8);

      return jsonRes({
        success: true,
        step: "MFA_ENROLL_REQUIRED",
        mfa_enabled: false,
        pending_token: pendingToken,
        secret_base32: secretBase32,
        otpauth_uri: otpauthUri,
        qr_svg: qrSvg,
        backup_codes: backupCodes,
        message: "Mot de passe validé. Scannez ce QR Code avec votre application Authenticator puis entrez le code à 6 chiffres pour activer la double authentification."
      });
    }

    if (action === "ENROLL_MFA_START") {
      const pending = body.pending_token ? await verifySignedToken(body.pending_token, cfg.session_secret) : null;
      const isAuthorizedToEnroll = Boolean((pending && pending.stage === "MFA_PENDING" && cfg.totp_enabled === 0) || (sess && sess.mfa_verified) || hasCfAccess);
      if (!isAuthorizedToEnroll) {
        return jsonRes({ error: "Session MFA ou jeton de connexion requis pour générer un nouveau secret." }, 401);
      }

      const secretBase32 = generateBase32Secret(20);
      const { otpauthUri, qrSvg } = buildEnrollBundle(secretBase32, actorEmail);
      const backupCodes = buildBackupCodesPlain(8);
      const pendingExp = Math.floor(Date.now() / 1000) + PENDING_TTL_SEC;
      const pendingToken = await signToken({ stage: "MFA_PENDING", email: actorEmail, exp: pendingExp }, cfg.session_secret);

      return jsonRes({
        success: true,
        step: "MFA_ENROLL_REQUIRED",
        pending_token: pendingToken,
        secret_base32: secretBase32,
        otpauth_uri: otpauthUri,
        qr_svg: qrSvg,
        backup_codes: backupCodes
      });
    }

    if (action === "ENROLL_MFA_CONFIRM") {
      const pending = body.pending_token ? await verifySignedToken(body.pending_token, cfg.session_secret) : null;
      const isAuthorized = Boolean((pending && pending.stage === "MFA_PENDING") || (sess && sess.mfa_verified) || hasCfAccess);
      if (!isAuthorized) {
        return jsonRes({ error: "Jeton expiré. Veuillez ressaisir votre mot de passe." }, 401);
      }

      const secretBase32 = String(body.secret_base32 || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
      const code = String(body.code || "").trim();
      if (secretBase32.length < 16 || !/^\d{6}$/.test(code)) {
        return jsonRes({ error: "Clé secrète ou code TOTP à 6 chiffres invalide." }, 400);
      }

      const ok = await verifyTotpCode(secretBase32, code, 1);
      if (!ok) {
        await recordFailure("MFA_ENROLL_FAILED", { reason: "invalid_initial_totp" });
        return jsonRes({ error: "Code à 6 chiffres incorrect ou expiré. Vérifiez l'heure de votre téléphone et réessayez." }, 401);
      }

      const rawBackups = Array.isArray(body.backup_codes) && body.backup_codes.length > 0
        ? body.backup_codes.map(c => String(c).trim().toUpperCase())
        : buildBackupCodesPlain(8);
      const hashedBackups = [];
      for (const b of rawBackups) {
        hashedBackups.push(await computeSha256(b.replace(/-/g, "")));
      }

      await db.prepare(`
        UPDATE sentinel_auth_config
        SET totp_secret = ?, totp_enabled = 1, backup_codes_json = ?, failed_attempts = 0, locked_until = '', updated_at = datetime('now'), updated_by = ?
        WHERE id = 1
      `).bind(secretBase32, JSON.stringify(hashedBackups), actorEmail).run();

      const { cookie } = await createSessionAndCookie(db, cfg, context.request, actorEmail, true);
      await logAuthAudit(db, actorEmail, "MFA_TOTP_ENROLLED", "sentinel:mfa", { backup_codes: hashedBackups.length }, "MFA_ACTIVE");

      return jsonRes({
        success: true,
        authenticated: true,
        mfa_verified: true,
        mfa_enabled: true,
        message: "Authentification MFA (TOTP) activée et vérifiée !"
      }, 200, { "Set-Cookie": cookie });
    }

    if (action === "VERIFY_MFA") {
      const lockMsg = checkLockout();
      if (lockMsg) return jsonRes({ error: lockMsg }, 429);

      const pending = await verifySignedToken(body.pending_token, cfg.session_secret);
      if (!pending || pending.stage !== "MFA_PENDING") {
        return jsonRes({ error: "Session MFA expirée. Veuillez ressaisir votre mot de passe." }, 401);
      }
      if (!cfg.totp_enabled || !cfg.totp_secret) {
        return jsonRes({ error: "MFA non encore configuré sur ce compte." }, 400);
      }

      const codeRaw = String(body.code || "").trim().toUpperCase();
      let verified = false;
      let usedBackup = false;

      if (/^\d{6}$/.test(codeRaw.replace(/\s+/g, ""))) {
        verified = await verifyTotpCode(cfg.totp_secret, codeRaw, 1);
      }

      if (!verified && codeRaw.length >= 8) {
        const cleanBackupHash = await computeSha256(codeRaw.replace(/[-\s]/g, ""));
        let hashes = [];
        try { hashes = JSON.parse(cfg.backup_codes_json || "[]"); } catch (_) {}
        const idx = hashes.findIndex(h => constantTimeEqual(h, cleanBackupHash));
        if (idx !== -1) {
          hashes.splice(idx, 1);
          await db.prepare("UPDATE sentinel_auth_config SET backup_codes_json = ? WHERE id = 1")
            .bind(JSON.stringify(hashes)).run();
          verified = true;
          usedBackup = true;
        }
      }

      if (!verified) {
        await recordFailure("MFA_VERIFY_FAILED", { reason: "invalid_code" });
        return jsonRes({ error: "Code MFA (ou code de secours) invalide." }, 401);
      }

      await db.prepare("UPDATE sentinel_auth_config SET failed_attempts = 0, locked_until = '' WHERE id = 1").run();
      const { cookie } = await createSessionAndCookie(db, cfg, context.request, actorEmail, true);
      await logAuthAudit(db, actorEmail, "MFA_LOGIN_SUCCESS", "sentinel:auth", { used_backup_code: usedBackup }, "AUTHENTICATED");

      return jsonRes({
        success: true,
        authenticated: true,
        mfa_verified: true,
        used_backup_code: usedBackup,
        message: usedBackup ? "Connexion validée par code de secours (code consommé)." : "Connexion MFA validée."
      }, 200, { "Set-Cookie": cookie });
    }

    // Privileged actions require full active MFA session (or Cloudflare Access)
    if (!hasCfAccess && !(sess && sess.mfa_verified)) {
      return jsonRes({ error: "Action réservée aux sessions MFA authentifiées." }, 401);
    }

    if (action === "CHANGE_PASSWORD") {
      const curDigest = body.current_password_digest
        ? String(body.current_password_digest).trim().toLowerCase()
        : await computeSha256(String(body.current_password || "").trim());
      if (!constantTimeEqual(curDigest, cfg.password_hash)) {
        return jsonRes({ error: "Mot de passe actuel incorrect." }, 401);
      }
      if (cfg.totp_enabled === 1) {
        const totpOk = await verifyTotpCode(cfg.totp_secret, body.totp_code || "", 1);
        if (!totpOk) return jsonRes({ error: "Code Authenticator à 6 chiffres requis et valide." }, 401);
      }

      const newPass = String(body.new_password || "").trim();
      const newDigest = body.new_password_digest
        ? String(body.new_password_digest).trim().toLowerCase()
        : (newPass.length >= 12 ? await computeSha256(newPass) : "");
      if (!/^[a-f0-9]{64}$/.test(newDigest)) {
        return jsonRes({ error: "Le nouveau mot de passe doit contenir au moins 12 caractères." }, 400);
      }

      await db.prepare("UPDATE sentinel_auth_config SET password_hash = ?, updated_at = datetime('now'), updated_by = ? WHERE id = 1")
        .bind(newDigest, actorEmail).run();
      await db.prepare("UPDATE sentinel_mfa_sessions SET revoked = 1 WHERE session_id != ?").bind(sess?.session_id || "").run();
      await logAuthAudit(db, actorEmail, "AUTH_PASSWORD_CHANGED", "sentinel:auth", {}, "PASSWORD_UPDATED");

      return jsonRes({ success: true, message: "Mot de passe mis à jour dans Cloudflare D1 et autres sessions révoquées." });
    }

    if (action === "REVOKE_ALL_SESSIONS") {
      await db.prepare("UPDATE sentinel_mfa_sessions SET revoked = 1").run();
      await logAuthAudit(db, actorEmail, "REVOKE_ALL_MFA_SESSIONS", "sentinel:sessions", {}, "ALL_REVOKED");
      const headers = new Headers(JSON_HEADERS);
      for (const c of clearSessionCookiesHeader(context.request)) headers.append("Set-Cookie", c);
      return new Response(JSON.stringify({ success: true, message: "Toutes les sessions ont été révoquées." }), { status: 200, headers });
    }

    return jsonRes({ error: `Action inconnue : ${action}` }, 400);
  } catch (err) {
    return jsonRes({ error: err.message }, 500);
  }
}
