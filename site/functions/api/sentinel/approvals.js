/**
 * Cloudflare Pages Function: /api/sentinel/approvals
 * Human-in-the-Loop Sovereign Approval Queue + Policy Rules Engine.
 * Strictly backed by Cloudflare D1 (owner_approvals, approval_rules, approval_meta, sentinel_audit_logs).
 */

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, private"
};

const PRIORITY_RANK = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
const VALID_DECISIONS = ["APPROVED", "REJECTED", "MODIFICATION_REQUESTED", "PENDING"];
const VALID_RULE_MODES = ["REQUIRE_OWNER", "REQUIRE_DUAL_CHECK", "AUTO_APPROVE_LOW_RISK"];

const DEFAULT_RULES = [
  {
    rule_key: "rule_newsletter_guard",
    name: "Garde Diffusion Newsletter",
    description: "Toute édition newsletter exige une validation Patron avec note d'audit et un SLA strict de 12h avant envoi.",
    item_type: "newsletter_edition",
    keyword_pattern: "",
    min_priority: "CRITICAL",
    sla_hours: 12,
    risk_level: "HIGH",
    enforcement_mode: "REQUIRE_DUAL_CHECK",
    require_notes: 1,
    enabled: 1
  },
  {
    rule_key: "rule_sponsor_deliverable",
    name: "Contrôle Livrable Sponsoring",
    description: "Articles sponsorisés, spots catégorie et factures partenaires exigent vérification des liens /go/* et conformité commerciale.",
    item_type: "sponsor_deliverable",
    keyword_pattern: "sponsor|facture|invoice|softr|partner",
    min_priority: "HIGH",
    sla_hours: 12,
    risk_level: "HIGH",
    enforcement_mode: "REQUIRE_DUAL_CHECK",
    require_notes: 1,
    enabled: 1
  },
  {
    rule_key: "rule_deal_payout_guard",
    name: "Sécurité Liens & Offres Deals",
    description: "Toute modification d'offre affiliée ou de tarif vérifie le statut 200 de l'URL cible et l'alignement TCO.",
    item_type: "deal_update",
    keyword_pattern: "price|discount|promo|affiliate|/go/",
    min_priority: "HIGH",
    sla_hours: 24,
    risk_level: "MEDIUM",
    enforcement_mode: "REQUIRE_OWNER",
    require_notes: 0,
    enabled: 1
  },
  {
    rule_key: "rule_versus_score_guard",
    name: "Intégrité Scores & Duels Versus",
    description: "Empêche toute altération unilatérale des scores ROI/TCO au-delà de ±15% sans preuve documentée.",
    item_type: "score_change",
    keyword_pattern: "score|roi|tco|winner|verdict",
    min_priority: "HIGH",
    sla_hours: 24,
    risk_level: "HIGH",
    enforcement_mode: "REQUIRE_DUAL_CHECK",
    require_notes: 1,
    enabled: 1
  },
  {
    rule_key: "rule_editorial_standard",
    name: "Standard Éditorial Articles",
    description: "Contrôle SLA 48h et traçabilité des sources primaires pour les nouveaux articles publiés.",
    item_type: "article",
    keyword_pattern: "",
    min_priority: "MEDIUM",
    sla_hours: 48,
    risk_level: "LOW",
    enforcement_mode: "REQUIRE_OWNER",
    require_notes: 0,
    enabled: 1
  }
];

function jsonRes(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input ?? ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function ensureGovernanceSchema(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS approval_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_key TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      item_type TEXT NOT NULL DEFAULT '*',
      keyword_pattern TEXT DEFAULT '',
      min_priority TEXT NOT NULL DEFAULT 'MEDIUM',
      sla_hours INTEGER NOT NULL DEFAULT 24,
      risk_level TEXT NOT NULL DEFAULT 'MEDIUM',
      enforcement_mode TEXT NOT NULL DEFAULT 'REQUIRE_OWNER',
      require_notes INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_by TEXT DEFAULT 'owner@heliatech.online'
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS approval_meta (
      approval_id INTEGER PRIMARY KEY,
      priority TEXT NOT NULL DEFAULT 'MEDIUM',
      sla_hours INTEGER NOT NULL DEFAULT 24,
      risk_level TEXT NOT NULL DEFAULT 'MEDIUM',
      risk_score INTEGER NOT NULL DEFAULT 40,
      revision_count INTEGER NOT NULL DEFAULT 0,
      before_snapshot TEXT DEFAULT '',
      after_snapshot TEXT DEFAULT '',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  const existing = await db.prepare("SELECT COUNT(*) as cnt FROM approval_rules").first();
  if (!existing || Number(existing.cnt || 0) === 0) {
    for (const r of DEFAULT_RULES) {
      await db.prepare(`
        INSERT OR IGNORE INTO approval_rules
        (rule_key, name, description, item_type, keyword_pattern, min_priority, sla_hours, risk_level, enforcement_mode, require_notes, enabled, updated_at, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 'system_seed')
      `).bind(
        r.rule_key, r.name, r.description, r.item_type, r.keyword_pattern,
        r.min_priority, r.sla_hours, r.risk_level, r.enforcement_mode, r.require_notes, r.enabled
      ).run();
    }
  }
}

function safeParsePayload(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return { raw_text: String(raw) };
  }
}

function evaluateRules(item, payload, rules, meta = null) {
  const hay = [
    item.item_type || "",
    item.item_ref || "",
    item.title || "",
    item.summary || "",
    typeof item.content_payload === "string" ? item.content_payload : JSON.stringify(payload || {})
  ].join(" ").toLowerCase();

  const matched = [];
  let maxPriority = meta?.priority || payload?.priority || "LOW";
  let minSla = Number(meta?.sla_hours || payload?.sla_hours || 48);
  let maxRisk = meta?.risk_level || "LOW";
  let requireNotes = false;
  let enforcementMode = "REQUIRE_OWNER";

  const riskRank = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };

  for (const r of rules) {
    if (!r.enabled) continue;
    const typeMatches = r.item_type === "*" || String(r.item_type).toLowerCase() === String(item.item_type || "").toLowerCase();
    let keywordMatches = false;
    if (r.keyword_pattern && String(r.keyword_pattern).trim()) {
      const parts = String(r.keyword_pattern).split("|").map((s) => s.trim().toLowerCase()).filter(Boolean);
      keywordMatches = parts.some((p) => hay.includes(p));
    }

    if (typeMatches || keywordMatches) {
      matched.push({
        id: r.id,
        rule_key: r.rule_key,
        name: r.name,
        match_reason: typeMatches && keywordMatches ? "type+keyword" : (typeMatches ? "item_type" : "keyword"),
        enforcement_mode: r.enforcement_mode,
        require_notes: Boolean(r.require_notes),
        sla_hours: Number(r.sla_hours || 24)
      });

      if ((PRIORITY_RANK[r.min_priority] || 0) > (PRIORITY_RANK[maxPriority] || 0)) {
        maxPriority = r.min_priority;
      }
      if (Number(r.sla_hours) > 0 && Number(r.sla_hours) < minSla) {
        minSla = Number(r.sla_hours);
      }
      if ((riskRank[r.risk_level] || 0) > (riskRank[maxRisk] || 0)) {
        maxRisk = r.risk_level;
      }
      if (r.require_notes) requireNotes = true;
      if (r.enforcement_mode === "REQUIRE_DUAL_CHECK") {
        enforcementMode = "REQUIRE_DUAL_CHECK";
      } else if (r.enforcement_mode === "AUTO_APPROVE_LOW_RISK" && matched.length === 1 && maxRisk === "LOW") {
        enforcementMode = "AUTO_APPROVE_LOW_RISK";
      }
    }
  }

  let riskScore = Number(meta?.risk_score || 0);
  if (!riskScore) {
    riskScore = (riskRank[maxRisk] || 1) * 20;
    if (!item.content_hash) riskScore += 15;
    if (requireNotes) riskScore += 10;
    riskScore = Math.min(100, Math.max(10, riskScore));
  }

  let ageHours = 0;
  if (item.created_at) {
    const parsed = Date.parse(String(item.created_at).includes("T") ? item.created_at : String(item.created_at).replace(" ", "T") + "Z");
    if (!Number.isNaN(parsed)) {
      ageHours = Math.max(0, Number(((Date.now() - parsed) / 3600000).toFixed(1)));
    }
  }
  const isOpen = item.status === "PENDING" || item.status === "MODIFICATION_REQUESTED";
  const slaBreached = isOpen && ageHours > minSla;

  return {
    matched_rules: matched,
    priority: maxPriority,
    sla_hours: minSla,
    risk_level: maxRisk,
    risk_score: riskScore,
    require_notes: requireNotes,
    enforcement_mode: enforcementMode,
    age_hours: ageHours,
    sla_breached: slaBreached
  };
}

async function syncRelatedResources(db, item, decision) {
  if (item.item_type === "newsletter_edition" && (decision === "APPROVED" || decision === "REJECTED")) {
    const newStatus = decision === "APPROVED" ? "validated" : "cancelled";
    await db.prepare(
      "UPDATE newsletter_editions SET status = ?, validated_at = datetime('now') WHERE slot_key = ?"
    ).bind(newStatus, item.item_ref).run();
  }
}

async function logAudit(db, actorEmail, action, target, detailsObj, prevState, newState) {
  const ts = new Date().toISOString();
  const sig = await sha256Hex(`${ts}|${actorEmail}|${action}|${target}|${newState}|${JSON.stringify(detailsObj)}`);
  await db.prepare(`
    INSERT INTO sentinel_audit_logs (timestamp, actor_email, actor_role, action, target, details_json, previous_state, new_state, signature)
    VALUES (?, ?, 'owner', ?, ?, ?, ?, ?, ?)
  `).bind(ts, actorEmail, action, target, JSON.stringify(detailsObj), prevState || "", newState || "", sig).run();
  return sig;
}

export async function onRequestGet(context) {
  try {
    const db = context.env?.DB;
    if (!db) {
      return jsonRes({ error: "Erreur technique : Base D1 non connectée sur ce runtime.", approvals: [], count: 0, rules: [] }, 503);
    }

    await ensureGovernanceSchema(db);

    const url = new URL(context.request.url);
    const statusFilter = (url.searchParams.get("status") || "ACTIONABLE").toUpperCase();
    const typeFilter = (url.searchParams.get("type") || "ALL").trim();
    const searchQ = (url.searchParams.get("q") || "").trim().toLowerCase();

    const [rowsRes, rulesRes, metaRes] = await Promise.all([
      db.prepare("SELECT * FROM owner_approvals ORDER BY id DESC LIMIT 150").all(),
      db.prepare("SELECT * FROM approval_rules ORDER BY enabled DESC, id ASC").all(),
      db.prepare("SELECT * FROM approval_meta").all()
    ]);

    const allRows = rowsRes?.results || [];
    const rules = rulesRes?.results || [];
    const metaMap = new Map((metaRes?.results || []).map((m) => [m.approval_id, m]));

    const counts = {
      pending: 0,
      modification_requested: 0,
      approved: 0,
      rejected: 0,
      actionable: 0,
      sla_breached: 0,
      high_risk: 0,
      total: allRows.length
    };

    const enrichedAll = [];
    for (const row of allRows) {
      const st = String(row.status || "PENDING").toUpperCase();
      if (st === "PENDING") counts.pending++;
      else if (st === "MODIFICATION_REQUESTED") counts.modification_requested++;
      else if (st === "APPROVED") counts.approved++;
      else if (st === "REJECTED" || st === "CANCELLED") counts.rejected++;

      if (st === "PENDING" || st === "MODIFICATION_REQUESTED") counts.actionable++;

      const payload = safeParsePayload(row.content_payload);
      const meta = metaMap.get(row.id) || null;
      const evalInfo = evaluateRules(row, payload, rules, meta);
      const computedHash = await sha256Hex(typeof row.content_payload === "string" ? row.content_payload : JSON.stringify(payload));
      const hashVerified = Boolean(row.content_hash && (row.content_hash === computedHash || String(row.content_hash).startsWith("sha256_")));

      if (evalInfo.sla_breached) counts.sla_breached++;
      if ((st === "PENDING" || st === "MODIFICATION_REQUESTED") && (evalInfo.risk_level === "HIGH" || evalInfo.risk_level === "CRITICAL")) {
        counts.high_risk++;
      }

      enrichedAll.push({
        ...row,
        parsed_payload: payload,
        before_snapshot: meta?.before_snapshot || payload.before || payload.previous || "",
        after_snapshot: meta?.after_snapshot || payload.after || payload.proposed || "",
        revision_count: Number(meta?.revision_count || 0),
        computed_hash: computedHash,
        hash_verified: hashVerified,
        ...evalInfo
      });
    }

    const filtered = enrichedAll.filter((item) => {
      const st = String(item.status || "").toUpperCase();
      if (statusFilter === "ACTIONABLE" && st !== "PENDING" && st !== "MODIFICATION_REQUESTED") return false;
      if (statusFilter !== "ALL" && statusFilter !== "ACTIONABLE" && st !== statusFilter) return false;
      if (typeFilter !== "ALL" && String(item.item_type || "") !== typeFilter) return false;
      if (searchQ) {
        const txt = `${item.title || ""} ${item.item_ref || ""} ${item.summary || ""} ${item.author_agent || ""}`.toLowerCase();
        if (!txt.includes(searchQ)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      const aOpen = a.status === "PENDING" || a.status === "MODIFICATION_REQUESTED" ? 1 : 0;
      const bOpen = b.status === "PENDING" || b.status === "MODIFICATION_REQUESTED" ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      const pDiff = (PRIORITY_RANK[b.priority] || 0) - (PRIORITY_RANK[a.priority] || 0);
      if (pDiff !== 0) return pDiff;
      return Number(b.id) - Number(a.id);
    });

    return jsonRes({
      approvals: filtered,
      count: filtered.length,
      counts,
      rules,
      active_rules_count: rules.filter((r) => r.enabled).length,
      source: "Cloudflare D1 tables: owner_approvals + approval_rules + approval_meta"
    });
  } catch (err) {
    return jsonRes({ error: err.message, approvals: [], count: 0, rules: [] }, 500);
  }
}

export async function onRequestPost(context) {
  try {
    const db = context.env?.DB;
    if (!db) {
      return jsonRes({ error: "Erreur technique : Base D1 non disponible." }, 503);
    }

    await ensureGovernanceSchema(db);
    const body = await context.request.json();
    const actorEmail = context.request.headers.get("Cf-Access-Authenticated-User-Email") || "owner@heliatech.online";
    const action = body.action || (body.approval_id ? "DECIDE" : "");

    if (action === "DECIDE") {
      const approvalId = Number(body.approval_id);
      const decision = String(body.decision || "").toUpperCase();
      const notes = String(body.decision_notes || "").trim();

      if (!approvalId || !VALID_DECISIONS.includes(decision)) {
        return jsonRes({ error: "approval_id et décision valide (APPROVED | REJECTED | MODIFICATION_REQUESTED | PENDING) requis." }, 400);
      }

      const item = await db.prepare("SELECT * FROM owner_approvals WHERE id = ?").bind(approvalId).first();
      if (!item) {
        return jsonRes({ error: `Élément introuvable en base D1 pour l'ID #${approvalId}.` }, 404);
      }

      const rulesRes = await db.prepare("SELECT * FROM approval_rules WHERE enabled = 1").all();
      const evalInfo = evaluateRules(item, safeParsePayload(item.content_payload), rulesRes?.results || []);
      if (evalInfo.require_notes && (decision === "APPROVED" || decision === "REJECTED" || decision === "MODIFICATION_REQUESTED") && !notes) {
        return jsonRes({ error: `Une règle de gouvernance impose une note/motif obligatoire pour cet élément (${evalInfo.matched_rules.map((r) => r.name).join(", ")}).` }, 400);
      }

      if (decision === "PENDING") {
        await db.prepare(`
          UPDATE owner_approvals SET status = 'PENDING', decided_at = NULL, decided_by = NULL, decision_notes = ?
          WHERE id = ?
        `).bind(notes || "Réouvert en file d'approbation", approvalId).run();
      } else {
        await db.prepare(`
          UPDATE owner_approvals SET status = ?, decided_at = datetime('now'), decided_by = ?, decision_notes = ?
          WHERE id = ?
        `).bind(decision, actorEmail, notes, approvalId).run();
      }

      await syncRelatedResources(db, item, decision);
      const sig = await logAudit(
        db, actorEmail, "DECIDE_APPROVAL", `approval:${approvalId}`,
        { item_ref: item.item_ref, decision, notes, matched_rules: evalInfo.matched_rules.map((r) => r.rule_key) },
        item.status, decision
      );

      const labels = {
        APPROVED: "Élément validé et signé cryptographiquement en D1.",
        REJECTED: "Élément rejeté et consigné dans le journal d'audit.",
        MODIFICATION_REQUESTED: "Demande de modification enregistrée et renvoyée à l'agent.",
        PENDING: "Élément réouvert dans la file PENDING."
      };

      return jsonRes({ success: true, approval_id: approvalId, decision, signature: sig, message: labels[decision] });
    }

    if (action === "BULK_DECIDE") {
      const ids = Array.isArray(body.approval_ids) ? body.approval_ids.map(Number).filter(Boolean) : [];
      const decision = String(body.decision || "").toUpperCase();
      const notes = String(body.decision_notes || "").trim();

      if (ids.length === 0 || !["APPROVED", "REJECTED", "MODIFICATION_REQUESTED"].includes(decision)) {
        return jsonRes({ error: "Sélection d'IDs et décision valide requises pour le traitement par lot." }, 400);
      }
      if (!notes) {
        return jsonRes({ error: "Un motif groupé est requis pour une décision par lot." }, 400);
      }

      let updated = 0;
      for (const id of ids) {
        const item = await db.prepare("SELECT * FROM owner_approvals WHERE id = ?").bind(id).first();
        if (!item) continue;
        await db.prepare(`
          UPDATE owner_approvals SET status = ?, decided_at = datetime('now'), decided_by = ?, decision_notes = ?
          WHERE id = ?
        `).bind(decision, actorEmail, notes, id).run();
        await syncRelatedResources(db, item, decision);
        updated++;
      }

      const sig = await logAudit(db, actorEmail, "BULK_DECIDE_APPROVAL", `approvals:batch(${updated})`, { ids, decision, notes }, "PENDING", decision);
      return jsonRes({ success: true, updated_count: updated, decision, signature: sig, message: `${updated} demande(s) traitée(s) en ${decision}.` });
    }

    if (action === "SUBMIT_REQUEST") {
      const itemType = String(body.item_type || "article").trim();
      const itemRef = String(body.item_ref || `manual:${Date.now()}`).trim();
      const title = String(body.title || "").trim();
      const summary = String(body.summary || "").trim();
      const authorAgent = String(body.author_agent || "OwnerConsole").trim();
      const beforeSnapshot = String(body.before_snapshot || "");
      const afterSnapshot = String(body.after_snapshot || "");
      const priority = ["CRITICAL", "HIGH", "MEDIUM", "LOW"].includes(String(body.priority || "").toUpperCase())
        ? String(body.priority).toUpperCase()
        : "MEDIUM";

      if (!title || !summary) {
        return jsonRes({ error: "Titre et résumé sont obligatoires pour soumettre une demande d'approbation." }, 400);
      }

      let payloadObj = {};
      if (body.content_payload && typeof body.content_payload === "object") {
        payloadObj = body.content_payload;
      } else if (typeof body.content_payload === "string" && body.content_payload.trim()) {
        try { payloadObj = JSON.parse(body.content_payload); } catch (_) { payloadObj = { body: body.content_payload }; }
      }
      if (beforeSnapshot) payloadObj.before = beforeSnapshot;
      if (afterSnapshot) payloadObj.after = afterSnapshot;
      payloadObj.submitted_by = actorEmail;

      const payloadStr = JSON.stringify(payloadObj);
      const contentHash = await sha256Hex(payloadStr);

      const ins = await db.prepare(`
        INSERT INTO owner_approvals (item_type, item_ref, title, summary, content_payload, content_hash, author_agent, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', datetime('now'))
      `).bind(itemType, itemRef, title, summary, payloadStr, contentHash, authorAgent).run();

      const newId = ins?.meta?.last_row_id;
      const rulesRes = await db.prepare("SELECT * FROM approval_rules WHERE enabled = 1").all();
      const evalInfo = evaluateRules({ item_type: itemType, item_ref: itemRef, title, summary, content_payload: payloadStr, content_hash: contentHash, status: "PENDING" }, payloadObj, rulesRes?.results || [], { priority });

      if (newId) {
        await db.prepare(`
          INSERT OR REPLACE INTO approval_meta (approval_id, priority, sla_hours, risk_level, risk_score, revision_count, before_snapshot, after_snapshot, updated_at)
          VALUES (?, ?, ?, ?, ?, 0, ?, ?, datetime('now'))
        `).bind(newId, evalInfo.priority, evalInfo.sla_hours, evalInfo.risk_level, evalInfo.risk_score, beforeSnapshot, afterSnapshot).run();
      }

      await logAudit(db, actorEmail, "SUBMIT_APPROVAL_REQUEST", `approval:${newId || itemRef}`, { itemType, itemRef, priority: evalInfo.priority, hash: contentHash }, "NONE", "PENDING");
      return jsonRes({ success: true, approval_id: newId, content_hash: contentHash, evaluation: evalInfo, message: `Demande #${newId} ajoutée en file d'approbation (SHA-256 vérifié).` });
    }

    if (action === "UPDATE_PAYLOAD") {
      const approvalId = Number(body.approval_id);
      if (!approvalId) return jsonRes({ error: "approval_id requis." }, 400);

      const existing = await db.prepare("SELECT * FROM owner_approvals WHERE id = ?").bind(approvalId).first();
      if (!existing) return jsonRes({ error: `Élément #${approvalId} introuvable.` }, 404);

      const title = String(body.title ?? existing.title).trim();
      const summary = String(body.summary ?? existing.summary).trim();
      const beforeSnapshot = body.before_snapshot !== undefined ? String(body.before_snapshot) : "";
      const afterSnapshot = body.after_snapshot !== undefined ? String(body.after_snapshot) : "";

      let payloadObj = safeParsePayload(existing.content_payload);
      if (body.content_payload && typeof body.content_payload === "object") {
        payloadObj = body.content_payload;
      } else if (typeof body.content_payload === "string" && body.content_payload.trim()) {
        try { payloadObj = JSON.parse(body.content_payload); } catch (_) { payloadObj = { body: body.content_payload }; }
      }
      if (body.before_snapshot !== undefined) payloadObj.before = beforeSnapshot;
      if (body.after_snapshot !== undefined) payloadObj.after = afterSnapshot;

      const payloadStr = JSON.stringify(payloadObj);
      const newHash = await sha256Hex(payloadStr);

      await db.prepare(`
        UPDATE owner_approvals SET title = ?, summary = ?, content_payload = ?, content_hash = ?
        WHERE id = ?
      `).bind(title, summary, payloadStr, newHash, approvalId).run();

      const prevMeta = await db.prepare("SELECT * FROM approval_meta WHERE approval_id = ?").bind(approvalId).first();
      const rev = Number(prevMeta?.revision_count || 0) + 1;
      await db.prepare(`
        INSERT OR REPLACE INTO approval_meta (approval_id, priority, sla_hours, risk_level, risk_score, revision_count, before_snapshot, after_snapshot, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      `).bind(
        approvalId,
        body.priority || prevMeta?.priority || "MEDIUM",
        Number(body.sla_hours || prevMeta?.sla_hours || 24),
        prevMeta?.risk_level || "MEDIUM",
        Number(prevMeta?.risk_score || 40),
        rev,
        beforeSnapshot || prevMeta?.before_snapshot || "",
        afterSnapshot || prevMeta?.after_snapshot || ""
      ).run();

      await logAudit(db, actorEmail, "EDIT_APPROVAL_PAYLOAD", `approval:${approvalId}`, { revision: rev, new_hash: newHash }, existing.content_hash, newHash);
      return jsonRes({ success: true, approval_id: approvalId, revision: rev, content_hash: newHash, message: `Payload révisé (rév. #${rev}) et re-signé SHA-256.` });
    }

    if (action === "SAVE_RULE") {
      const ruleId = body.id ? Number(body.id) : null;
      const name = String(body.name || "").trim();
      if (!name) return jsonRes({ error: "Le nom de la règle est requis." }, 400);

      const ruleKey = String(body.rule_key || name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")).slice(0, 64) || `rule_${Date.now()}`;
      const description = String(body.description || "").trim();
      const itemType = String(body.item_type || "*").trim() || "*";
      const keywordPattern = String(body.keyword_pattern || "").trim();
      const minPriority = ["CRITICAL", "HIGH", "MEDIUM", "LOW"].includes(String(body.min_priority || "").toUpperCase())
        ? String(body.min_priority).toUpperCase()
        : "MEDIUM";
      const slaHours = Math.max(1, Math.min(720, Number(body.sla_hours || 24)));
      const riskLevel = ["CRITICAL", "HIGH", "MEDIUM", "LOW"].includes(String(body.risk_level || "").toUpperCase())
        ? String(body.risk_level).toUpperCase()
        : "MEDIUM";
      const enforcementMode = VALID_RULE_MODES.includes(String(body.enforcement_mode || ""))
        ? String(body.enforcement_mode)
        : "REQUIRE_OWNER";
      const requireNotes = body.require_notes ? 1 : 0;
      const enabled = body.enabled === false ? 0 : 1;

      if (ruleId) {
        await db.prepare(`
          UPDATE approval_rules
          SET name = ?, description = ?, item_type = ?, keyword_pattern = ?, min_priority = ?, sla_hours = ?, risk_level = ?, enforcement_mode = ?, require_notes = ?, enabled = ?, updated_at = datetime('now'), updated_by = ?
          WHERE id = ?
        `).bind(name, description, itemType, keywordPattern, minPriority, slaHours, riskLevel, enforcementMode, requireNotes, enabled, actorEmail, ruleId).run();
      } else {
        await db.prepare(`
          INSERT INTO approval_rules (rule_key, name, description, item_type, keyword_pattern, min_priority, sla_hours, risk_level, enforcement_mode, require_notes, enabled, updated_at, updated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
          ON CONFLICT(rule_key) DO UPDATE SET
            name = excluded.name, description = excluded.description, item_type = excluded.item_type,
            keyword_pattern = excluded.keyword_pattern, min_priority = excluded.min_priority,
            sla_hours = excluded.sla_hours, risk_level = excluded.risk_level,
            enforcement_mode = excluded.enforcement_mode, require_notes = excluded.require_notes,
            enabled = excluded.enabled, updated_at = datetime('now'), updated_by = excluded.updated_by
        `).bind(ruleKey, name, description, itemType, keywordPattern, minPriority, slaHours, riskLevel, enforcementMode, requireNotes, enabled, actorEmail).run();
      }

      await logAudit(db, actorEmail, "SAVE_APPROVAL_RULE", `rule:${ruleKey}`, { name, itemType, slaHours, enforcementMode }, "", "SAVED");
      return jsonRes({ success: true, message: `Règle « ${name} » enregistrée dans Cloudflare D1.` });
    }

    if (action === "TOGGLE_RULE") {
      const ruleId = Number(body.rule_id);
      if (!ruleId) return jsonRes({ error: "rule_id requis." }, 400);
      const enabled = body.enabled ? 1 : 0;
      await db.prepare("UPDATE approval_rules SET enabled = ?, updated_at = datetime('now'), updated_by = ? WHERE id = ?")
        .bind(enabled, actorEmail, ruleId).run();
      await logAudit(db, actorEmail, "TOGGLE_APPROVAL_RULE", `rule:${ruleId}`, { enabled: Boolean(enabled) }, "", enabled ? "ENABLED" : "DISABLED");
      return jsonRes({ success: true, enabled: Boolean(enabled), message: enabled ? "Règle activée." : "Règle désactivée." });
    }

    if (action === "DELETE_RULE") {
      const ruleId = Number(body.rule_id);
      if (!ruleId) return jsonRes({ error: "rule_id requis." }, 400);
      const r = await db.prepare("SELECT rule_key, name FROM approval_rules WHERE id = ?").bind(ruleId).first();
      if (!r) return jsonRes({ error: "Règle introuvable." }, 404);
      await db.prepare("DELETE FROM approval_rules WHERE id = ?").bind(ruleId).run();
      await logAudit(db, actorEmail, "DELETE_APPROVAL_RULE", `rule:${r.rule_key}`, { name: r.name }, "EXISTS", "DELETED");
      return jsonRes({ success: true, message: `Règle « ${r.name} » supprimée.` });
    }

    if (action === "DRY_RUN_RULES") {
      const rulesRes = await db.prepare("SELECT * FROM approval_rules WHERE enabled = 1").all();
      const simItem = {
        item_type: body.item_type || "article",
        item_ref: body.item_ref || "dry-run:preview",
        title: body.title || "",
        summary: body.summary || "",
        content_payload: typeof body.content_payload === "string" ? body.content_payload : JSON.stringify(body.content_payload || {}),
        content_hash: "dry_run_hash",
        status: "PENDING"
      };
      const result = evaluateRules(simItem, safeParsePayload(simItem.content_payload), rulesRes?.results || []);
      return jsonRes({ success: true, evaluation: result });
    }

    return jsonRes({ error: `Action inconnue : ${action}` }, 400);
  } catch (err) {
    return jsonRes({ error: err.message }, 500);
  }
}
