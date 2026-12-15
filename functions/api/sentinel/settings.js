/**
 * Cloudflare Pages Function: /api/sentinel/settings
 * Gestion souveraine des paramètres système, facturation/IBAN, tarifs sponsoring,
 * cadence éditoriale et canaux de diffusion (Cloudflare D1).
 */

const DEFAULT_SETTINGS = {
  company_legal_name: "HeliaTech Media — Hamza El Fahsi",
  partnership_email: "partnership@heliatech.online",
  site_url: "https://heliatech.online",
  bank_account_holder: "Hamza El Fahsi",
  bank_iban: "",
  bank_swift: "",
  invoice_payment_terms: "Due Upon Receipt (Net 15) • Reverse Charge B2B",
  price_newsletter_solo: 250,
  price_newsletter_bundle: 750,
  price_category_spotlight: 400,
  price_technical_blueprint: 950,
  require_owner_approval: true,
  deals_cadence_hours: 48,
  max_articles_per_cycle: 1,
  thursday_newsletter_mode: "test",
  devto_auto_syndicate: true,
  linkedin_auto_broadcast: true,
  twitter_auto_broadcast: false,
  telegram_alerts_enabled: true,
  indexnow_auto_ping: true
};

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text ?? "")));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function maskBankValue(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  if (s.length <= 8) return "••••••••";
  return `${s.slice(0, 4)} •••• •••• ${s.slice(-4)}`;
}

async function ensureTable(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS sentinel_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      settings_json TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_by TEXT DEFAULT 'owner@heliatech.online'
    )
  `).run();
}

export async function onRequestGet(context) {
  try {
    const db = context.env?.DB;
    if (!db) {
      return new Response(JSON.stringify({ error: "Base D1 non connectée.", settings: DEFAULT_SETTINGS }), {
        status: 503,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    await ensureTable(db);
    const row = await db.prepare("SELECT settings_json, updated_at, updated_by FROM sentinel_settings WHERE id = 1").first();
    let stored = {};
    if (row && row.settings_json) {
      try { stored = JSON.parse(row.settings_json); } catch (_) {}
    }

    let fleetControls = { fleet_status: "RUNNING", newsletter_emergency_stop: 0 };
    try {
      const fc = await db.prepare("SELECT fleet_status, newsletter_emergency_stop FROM fleet_controls WHERE id = 1").first();
      if (fc) fleetControls = fc;
    } catch (_) {}

    let settingsHistory = [];
    try {
      const hist = await db.prepare("SELECT id, timestamp, actor_email, details_json, signature FROM sentinel_audit_logs WHERE action = 'UPDATE_SYSTEM_SETTINGS' ORDER BY id DESC LIMIT 8").all();
      if (hist?.results) settingsHistory = hist.results;
    } catch (_) {}

    const merged = { ...DEFAULT_SETTINGS, ...stored };
    const runtimeSecretsPresence = {
      DB_BINDING: Boolean(context.env?.DB),
      CLOUDFLARE_API_TOKEN: Boolean(context.env?.CLOUDFLARE_API_TOKEN),
      GEMINI_API_KEY: Boolean(context.env?.GEMINI_API_KEY),
      RESEND_API_KEY: Boolean(context.env?.RESEND_API_KEY),
      TELEGRAM_BOT_TOKEN: Boolean(context.env?.TELEGRAM_BOT_TOKEN),
      TELEGRAM_CHAT_ID: Boolean(context.env?.TELEGRAM_CHAT_ID),
      SENTINEL_ADMIN_KEY: Boolean(context.env?.SENTINEL_ADMIN_KEY)
    };

    return new Response(JSON.stringify({
      success: true,
      settings: merged,
      masked_bank_preview: {
        iban_masked: maskBankValue(merged.bank_iban),
        swift_masked: merged.bank_swift ? `${merged.bank_swift.slice(0, 4)}••••` : "",
        iban_configured: Boolean(merged.bank_iban),
        swift_configured: Boolean(merged.bank_swift)
      },
      runtime_secrets_presence: runtimeSecretsPresence,
      settings_history: settingsHistory,
      fleet_controls: fleetControls,
      updated_at: row?.updated_at || null,
      updated_by: row?.updated_by || "owner@heliatech.online"
    }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
    });
  }
}

export async function onRequestPost(context) {
  try {
    const db = context.env?.DB;
    if (!db) {
      return new Response(JSON.stringify({ error: "Base D1 non connectée." }), {
        status: 503,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    await ensureTable(db);
    const body = await context.request.json();
    const actorEmail = context.request.headers.get("Cf-Access-Authenticated-User-Email") || "owner@heliatech.online";

    const incoming = body.settings || body;
    const sanitized = {
      company_legal_name: String(incoming.company_legal_name || DEFAULT_SETTINGS.company_legal_name).trim(),
      partnership_email: String(incoming.partnership_email || DEFAULT_SETTINGS.partnership_email).trim(),
      site_url: String(incoming.site_url || DEFAULT_SETTINGS.site_url).trim(),
      bank_account_holder: String(incoming.bank_account_holder || DEFAULT_SETTINGS.bank_account_holder).trim(),
      bank_iban: String(incoming.bank_iban || "").trim().toUpperCase(),
      bank_swift: String(incoming.bank_swift || "").trim().toUpperCase(),
      invoice_payment_terms: String(incoming.invoice_payment_terms || DEFAULT_SETTINGS.invoice_payment_terms).trim(),
      price_newsletter_solo: Math.max(1, Number(incoming.price_newsletter_solo ?? DEFAULT_SETTINGS.price_newsletter_solo)),
      price_newsletter_bundle: Math.max(1, Number(incoming.price_newsletter_bundle ?? DEFAULT_SETTINGS.price_newsletter_bundle)),
      price_category_spotlight: Math.max(1, Number(incoming.price_category_spotlight ?? DEFAULT_SETTINGS.price_category_spotlight)),
      price_technical_blueprint: Math.max(1, Number(incoming.price_technical_blueprint ?? DEFAULT_SETTINGS.price_technical_blueprint)),
      require_owner_approval: Boolean(incoming.require_owner_approval),
      deals_cadence_hours: Math.max(1, Math.min(720, Number(incoming.deals_cadence_hours ?? 48))),
      max_articles_per_cycle: Math.max(1, Math.min(10, Number(incoming.max_articles_per_cycle ?? 1))),
      thursday_newsletter_mode: incoming.thursday_newsletter_mode === "broadcast" ? "broadcast" : "test",
      devto_auto_syndicate: Boolean(incoming.devto_auto_syndicate),
      linkedin_auto_broadcast: Boolean(incoming.linkedin_auto_broadcast),
      twitter_auto_broadcast: Boolean(incoming.twitter_auto_broadcast),
      telegram_alerts_enabled: Boolean(incoming.telegram_alerts_enabled),
      indexnow_auto_ping: Boolean(incoming.indexnow_auto_ping)
    };

    await db.prepare(`
      INSERT INTO sentinel_settings (id, settings_json, updated_at, updated_by)
      VALUES (1, ?, datetime('now'), ?)
      ON CONFLICT(id) DO UPDATE SET
        settings_json = excluded.settings_json,
        updated_at = datetime('now'),
        updated_by = excluded.updated_by
    `).bind(JSON.stringify(sanitized), actorEmail).run();

    try {
      const safeSummary = { ...sanitized, bank_iban: maskBankValue(sanitized.bank_iban), bank_swift: sanitized.bank_swift ? `${sanitized.bank_swift.slice(0, 4)}••••` : "" };
      const ts = new Date().toISOString();
      const sig = await sha256Hex(`${ts}|${actorEmail}|UPDATE_SYSTEM_SETTINGS|${JSON.stringify(safeSummary)}`);
      await db.prepare(`
        INSERT INTO sentinel_audit_logs (timestamp, actor_email, actor_role, action, target, details_json, previous_state, new_state, signature)
        VALUES (?, ?, 'owner', 'UPDATE_SYSTEM_SETTINGS', 'sentinel_settings', ?, 'PREVIOUS', 'UPDATED', ?)
      `).bind(ts, actorEmail, JSON.stringify(safeSummary), sig).run();
    } catch (_) {}

    return new Response(JSON.stringify({
      success: true,
      settings: sanitized,
      masked_bank_preview: {
        iban_masked: maskBankValue(sanitized.bank_iban),
        swift_masked: sanitized.bank_swift ? `${sanitized.bank_swift.slice(0, 4)}••••` : "",
        iban_configured: Boolean(sanitized.bank_iban),
        swift_configured: Boolean(sanitized.bank_swift)
      },
      message: "Paramètres système et facturation enregistrés et signés SHA-256 dans Cloudflare D1."
    }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
    });
  }
}
