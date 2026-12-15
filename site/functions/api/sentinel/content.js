/**
 * Cloudflare Pages Function: /api/sentinel/content
 * Dynamic Content Inventory & Evidence Ledger + Governance Operations.
 * Strictly queries Cloudflare D1 table content_inventory.
 */

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, private"
};

async function computeSha256(text) {
  const enc = new TextEncoder().encode(String(text ?? ""));
  const hashBuf = await crypto.subtle.digest("SHA-256", enc);
  return Array.from(new Uint8Array(hashBuf))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

async function logChainedAudit(db, actorEmail, actionType, targetRef, detailsObj, prevState, newState) {
  const nowIso = new Date().toISOString();
  let prevSig = "0".repeat(64);
  try {
    const lastLog = await db.prepare("SELECT signature FROM sentinel_audit_logs ORDER BY id DESC LIMIT 1").first();
    if (lastLog?.signature) prevSig = lastLog.signature;
  } catch (_) {}

  const sigPayload = `${prevSig}|${nowIso}|${actorEmail}|${actionType}|${targetRef}|${newState}|${JSON.stringify(detailsObj)}`;
  const signature = await computeSha256(sigPayload);
  await db.prepare(`
    INSERT INTO sentinel_audit_logs (timestamp, actor_email, actor_role, action, target, details_json, previous_state, new_state, signature)
    VALUES (?, ?, 'owner', ?, ?, ?, ?, ?, ?)
  `).bind(nowIso, actorEmail, actionType, targetRef, JSON.stringify(detailsObj), prevState || "", newState || "", signature).run();
  return { nowIso, signature };
}

export async function onRequestGet(context) {
  try {
    const url = new URL(context.request.url);
    const limitParam = url.searchParams.get("limit");
    const limit = (!limitParam || limitParam === "all") ? 500 : Math.min(parseInt(limitParam, 10), 1000);
    const db = context.env?.DB;

    if (!db) {
      return new Response(JSON.stringify({
        error: "Erreur technique : Base D1 non connectée sur ce runtime.",
        content: [],
        total: 0
      }), { status: 503, headers: JSON_HEADERS });
    }

    const [countRes, statsRes, rows] = await Promise.all([
      db.prepare("SELECT COUNT(*) as c FROM content_inventory").first(),
      db.prepare(`
        SELECT
          SUM(CASE WHEN audit_status = 'VERIFIED' THEN 1 ELSE 0 END) as verified,
          SUM(CASE WHEN audit_status = 'AUDIT_QUEUED' THEN 1 ELSE 0 END) as queued,
          SUM(CASE WHEN audit_status = 'NEEDS_REAUDIT' THEN 1 ELSE 0 END) as needs_reaudit,
          SUM(COALESCE(views, 0)) as total_views,
          ROUND(AVG(COALESCE(tco_accuracy_score, 0)), 2) as avg_tco
        FROM content_inventory
      `).first(),
      db.prepare("SELECT * FROM content_inventory ORDER BY last_audited_at DESC LIMIT ?").bind(limit).all()
    ]);

    return new Response(JSON.stringify({
      content: rows?.results || [],
      total: Number(countRes?.c || 0),
      stats: {
        verified: Number(statsRes?.verified || 0),
        queued: Number(statsRes?.queued || 0),
        needs_reaudit: Number(statsRes?.needs_reaudit || 0),
        total_views: Number(statsRes?.total_views || 0),
        avg_tco: Number(statsRes?.avg_tco || 0)
      },
      source: "Cloudflare D1 table content_inventory"
    }), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message, content: [], total: 0 }), { status: 500, headers: JSON_HEADERS });
  }
}

export async function onRequestPost(context) {
  try {
    const body = await context.request.json();
    const { action, slug } = body;
    const actorEmail = context.request.headers.get("Cf-Access-Authenticated-User-Email") || "owner@heliatech.online";
    const db = context.env?.DB;

    if (!db) {
      return new Response(JSON.stringify({ error: "Erreur technique : Base D1 non disponible." }), { status: 503, headers: JSON_HEADERS });
    }

    if (action === "re-audit" || action === "verify-now") {
      if (!slug) return new Response(JSON.stringify({ error: "slug required" }), { status: 400, headers: JSON_HEADERS });

      const existing = await db.prepare("SELECT audit_status FROM content_inventory WHERE slug = ?").bind(slug).first();
      const targetStatus = action === "verify-now" ? "VERIFIED" : "AUDIT_QUEUED";
      const nowIso = new Date().toISOString();

      await db.prepare("UPDATE content_inventory SET audit_status = ?, last_audited_at = ? WHERE slug = ?")
        .bind(targetStatus, nowIso, slug).run();

      const { signature } = await logChainedAudit(
        db, actorEmail,
        action === "verify-now" ? "VERIFY_CONTENT_OWNER" : "REQUEST_CONTENT_REAUDIT",
        `content:${slug}`,
        { assigned_agent: action === "verify-now" ? "OwnerDirect" : "SoftwareAnalyst" },
        existing?.audit_status || "UNKNOWN",
        targetStatus
      );

      return new Response(JSON.stringify({
        success: true,
        slug,
        audit_status: targetStatus,
        last_audited_at: nowIso,
        signature,
        message: action === "verify-now"
          ? `Contenu '${slug}' certifié VERIFIED par l'Owner.`
          : `Contenu '${slug}' placé en file d'attente (AUDIT_QUEUED) pour SoftwareAnalyst.`
      }), { status: 200, headers: JSON_HEADERS });
    }

    if (action === "update-metrics") {
      if (!slug) return new Response(JSON.stringify({ error: "slug required" }), { status: 400, headers: JSON_HEADERS });
      const existing = await db.prepare("SELECT * FROM content_inventory WHERE slug = ?").bind(slug).first();
      if (!existing) return new Response(JSON.stringify({ error: `Contenu '${slug}' introuvable.` }), { status: 404, headers: JSON_HEADERS });

      const tco = Math.max(0, Math.min(10, Number(body.tco_accuracy_score ?? existing.tco_accuracy_score ?? 9)));
      const evidenceCount = Math.max(0, Number(body.evidence_count ?? existing.evidence_count ?? 1));
      const auditStatus = ["VERIFIED", "AUDIT_QUEUED", "NEEDS_REAUDIT"].includes(body.audit_status) ? body.audit_status : existing.audit_status;
      const nowIso = new Date().toISOString();

      await db.prepare(`
        UPDATE content_inventory
        SET tco_accuracy_score = ?, evidence_count = ?, audit_status = ?, last_audited_at = ?
        WHERE slug = ?
      `).bind(tco, evidenceCount, auditStatus, nowIso, slug).run();

      await logChainedAudit(
        db, actorEmail, "UPDATE_CONTENT_METRICS", `content:${slug}`,
        { tco_accuracy_score: tco, evidence_count: evidenceCount, audit_status: auditStatus, note: body.note || "" },
        `${existing.audit_status} (TCO ${existing.tco_accuracy_score})`,
        `${auditStatus} (TCO ${tco})`
      );

      return new Response(JSON.stringify({
        success: true,
        slug,
        message: `Métriques TCO & preuves de '${slug}' mises à jour en D1.`
      }), { status: 200, headers: JSON_HEADERS });
    }

    if (action === "bulk-action") {
      const slugs = Array.isArray(body.slugs) ? body.slugs.map(s => String(s).trim()).filter(Boolean) : [];
      const targetStatus = body.target_status === "VERIFIED" ? "VERIFIED" : "AUDIT_QUEUED";
      if (slugs.length === 0) {
        return new Response(JSON.stringify({ error: "Aucun slug sélectionné." }), { status: 400, headers: JSON_HEADERS });
      }
      const nowIso = new Date().toISOString();
      for (const s of slugs.slice(0, 100)) {
        await db.prepare("UPDATE content_inventory SET audit_status = ?, last_audited_at = ? WHERE slug = ?")
          .bind(targetStatus, nowIso, s).run();
      }
      await logChainedAudit(
        db, actorEmail, "BULK_CONTENT_AUDIT_STATUS", `content:batch(${slugs.length})`,
        { slugs: slugs.slice(0, 25), total: slugs.length, target_status: targetStatus },
        "MIXED", targetStatus
      );
      return new Response(JSON.stringify({
        success: true,
        updated: slugs.length,
        target_status: targetStatus,
        message: `${slugs.length} contenu(x) passés en ${targetStatus}.`
      }), { status: 200, headers: JSON_HEADERS });
    }

    if (action === "queue-approval") {
      if (!slug) return new Response(JSON.stringify({ error: "slug required" }), { status: 400, headers: JSON_HEADERS });
      const item = await db.prepare("SELECT * FROM content_inventory WHERE slug = ?").bind(slug).first();
      if (!item) return new Response(JSON.stringify({ error: `Contenu '${slug}' introuvable.` }), { status: 404, headers: JSON_HEADERS });

      const payloadObj = {
        slug: item.slug,
        type: item.type,
        title: item.title,
        audit_status: item.audit_status,
        tco_accuracy_score: item.tco_accuracy_score,
        evidence_count: item.evidence_count,
        before: `status=${item.audit_status}\ntco_accuracy_score=${item.tco_accuracy_score}\nevidence_count=${item.evidence_count}`,
        after: `status=VERIFIED\ntco_accuracy_score=${item.tco_accuracy_score}\nreview_requested_by=${actorEmail}`
      };
      const payloadStr = JSON.stringify(payloadObj);
      const hash = await computeSha256(payloadStr);

      const ins = await db.prepare(`
        INSERT INTO owner_approvals (item_type, item_ref, title, summary, content_payload, content_hash, author_agent, status, created_at)
        VALUES ('article', ?, ?, ?, ?, ?, 'ContentSupervisor', 'PENDING', datetime('now'))
      `).bind(
        `content:${item.slug}`,
        `Révision contenu : ${item.title}`,
        `Demande de validation patron depuis Supervision des Contenus (${item.type}, TCO ${item.tco_accuracy_score}/10, ${item.evidence_count} sources).`,
        payloadStr,
        hash
      ).run();

      await logChainedAudit(db, actorEmail, "QUEUE_CONTENT_FOR_APPROVAL", `content:${slug}`, { approval_id: ins?.meta?.last_row_id }, item.audit_status, "PENDING_APPROVAL");
      return new Response(JSON.stringify({
        success: true,
        approval_id: ins?.meta?.last_row_id,
        message: `Contenu '${slug}' envoyé dans la File d'Approbation (#${ins?.meta?.last_row_id}).`
      }), { status: 200, headers: JSON_HEADERS });
    }

    return new Response(JSON.stringify({ error: "Unknown action" }), { status: 400, headers: JSON_HEADERS });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: JSON_HEADERS });
  }
}
