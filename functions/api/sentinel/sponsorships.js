/**
 * Cloudflare Pages Function: /api/sentinel/sponsorships
 * Gestion souveraine D1 du Sponsoring B2B :
 * - Clients & Pipeline SaaS (sponsor_clients)
 * - Livrables Newsletters, Articles Sponsorisés & Spotlights (sponsor_deliverables)
 * - Facturation B2B & Suivi des Encaissements (sponsor_invoices)
 */

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS sponsor_clients (
    id TEXT PRIMARY KEY,
    company TEXT NOT NULL,
    category TEXT DEFAULT '',
    contact_person TEXT DEFAULT '',
    contact_email TEXT DEFAULT '',
    billing_name TEXT DEFAULT '',
    billing_email TEXT DEFAULT '',
    billing_address TEXT DEFAULT '',
    tax_id TEXT DEFAULT 'N/A (International)',
    status TEXT DEFAULT 'Ready to Contact',
    target_format TEXT DEFAULT 'The Thursday Radar Solo Sponsor ($250)',
    amount_usd REAL DEFAULT 250,
    notes TEXT DEFAULT '',
    date_contacted TEXT DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS sponsor_deliverables (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    client_company TEXT DEFAULT '',
    deliverable_type TEXT NOT NULL,
    title TEXT NOT NULL,
    target_url TEXT DEFAULT '',
    utm_url TEXT DEFAULT '',
    slot_date TEXT DEFAULT '',
    draft_copy TEXT DEFAULT '',
    published_url TEXT DEFAULT '',
    status TEXT DEFAULT 'DRAFT',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS sponsor_invoices (
    invoice_number TEXT PRIMARY KEY,
    client_id TEXT DEFAULT '',
    client_company TEXT NOT NULL,
    client_contact TEXT DEFAULT 'Finance & Marketing Desk',
    client_email TEXT NOT NULL,
    client_address TEXT DEFAULT 'International B2B Client',
    client_tax_id TEXT DEFAULT 'N/A (International)',
    tier TEXT DEFAULT 'newsletter',
    item_title TEXT NOT NULL,
    item_description TEXT DEFAULT '',
    item_period TEXT DEFAULT '',
    amount_usd REAL NOT NULL,
    currency TEXT DEFAULT 'USD',
    payment_method TEXT DEFAULT 'Bank Wire (SEPA / IBAN / SWIFT)',
    status TEXT DEFAULT 'PENDING',
    issued_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    paid_at TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`
];

async function ensureSchema(db) {
  for (const sql of SCHEMA_STATEMENTS) {
    await db.prepare(sql).run();
  }
}

async function logAudit(db, actorEmail, action, target, detailsObj, prevState, newState) {
  try {
    await db.prepare(`
      INSERT INTO sentinel_audit_logs (timestamp, actor_email, actor_role, action, target, details_json, previous_state, new_state, signature)
      VALUES (datetime('now'), ?, 'owner', ?, ?, ?, ?, ?, 'sig_sponsor_admin')
    `).bind(
      actorEmail,
      action,
      target,
      JSON.stringify(detailsObj || {}),
      prevState || '',
      newState || ''
    ).run();
  } catch (e) {
    console.warn("Audit log insert warning (sponsorships):", e.message);
  }
}

export async function onRequestGet(context) {
  try {
    const db = context.env?.DB;
    if (!db) {
      return new Response(JSON.stringify({ error: "Base D1 non connectée sur ce runtime." }), {
        status: 503,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    await ensureSchema(db);

    const clientsRes = await db.prepare(`
      SELECT * FROM sponsor_clients
      ORDER BY
        CASE status
          WHEN 'Positive Reply' THEN 1
          WHEN 'Payment Pending' THEN 2
          WHEN 'Invoiced' THEN 3
          WHEN 'Paid' THEN 4
          WHEN 'Scheduled' THEN 5
          WHEN 'Published' THEN 6
          WHEN 'Warm Referral Contacted' THEN 7
          WHEN 'Contacted' THEN 8
          WHEN 'Followed Up' THEN 9
          WHEN 'Portal Redirected' THEN 10
          WHEN 'Ready to Contact' THEN 11
          WHEN 'Passed' THEN 12
          ELSE 13
        END,
        updated_at DESC
    `).all();

    const deliverablesRes = await db.prepare(`
      SELECT * FROM sponsor_deliverables
      ORDER BY
        CASE status
          WHEN 'APPROVED' THEN 1
          WHEN 'SCHEDULED' THEN 2
          WHEN 'CLIENT_REVIEW' THEN 3
          WHEN 'DRAFT' THEN 4
          ELSE 5
        END,
        updated_at DESC
    `).all();

    const invoicesRes = await db.prepare(`
      SELECT * FROM sponsor_invoices
      ORDER BY created_at DESC
    `).all();

    const clients = clientsRes?.results || [];
    const deliverables = deliverablesRes?.results || [];
    const invoices = invoicesRes?.results || [];

    const totalPaid = invoices
      .filter(i => i.status === 'PAID')
      .reduce((acc, i) => acc + Number(i.amount_usd || 0), 0);

    const totalPending = invoices
      .filter(i => i.status === 'PENDING' || i.status === 'SENT')
      .reduce((acc, i) => acc + Number(i.amount_usd || 0), 0);

    const positiveReplies = clients.filter(c => c.status === 'Positive Reply').length;

    return new Response(JSON.stringify({
      success: true,
      summary: {
        total_clients: clients.length,
        positive_replies: positiveReplies,
        total_deliverables: deliverables.length,
        total_invoices: invoices.length,
        total_paid_usd: totalPaid,
        total_pending_usd: totalPending
      },
      clients,
      deliverables,
      invoices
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
      return new Response(JSON.stringify({ error: "Base D1 non connectée sur ce runtime." }), {
        status: 503,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    await ensureSchema(db);
    const body = await context.request.json();
    const action = body.action;
    const actorEmail = context.request.headers.get("Cf-Access-Authenticated-User-Email") || "owner@heliatech.online";

    if (!action) {
      return new Response(JSON.stringify({ error: "Champ 'action' requis." }), { status: 400 });
    }

    // 1. Créer / Mettre à jour un client sponsor
    if (action === "upsert_client") {
      const id = (body.id || `lead-${Date.now()}`).trim();
      const company = (body.company || "").trim();
      if (!company) {
        return new Response(JSON.stringify({ error: "Le nom de l'entreprise est obligatoire." }), { status: 400 });
      }
      await db.prepare(`
        INSERT INTO sponsor_clients (
          id, company, category, contact_person, contact_email, billing_name, billing_email,
          billing_address, tax_id, status, target_format, amount_usd, notes, date_contacted, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          company = excluded.company,
          category = excluded.category,
          contact_person = excluded.contact_person,
          contact_email = excluded.contact_email,
          billing_name = excluded.billing_name,
          billing_email = excluded.billing_email,
          billing_address = excluded.billing_address,
          tax_id = excluded.tax_id,
          status = excluded.status,
          target_format = excluded.target_format,
          amount_usd = excluded.amount_usd,
          notes = excluded.notes,
          date_contacted = excluded.date_contacted,
          updated_at = datetime('now')
      `).bind(
        id,
        company,
        body.category || "",
        body.contact_person || "",
        body.contact_email || "",
        body.billing_name || company,
        body.billing_email || body.contact_email || "",
        body.billing_address || "International B2B",
        body.tax_id || "N/A (International)",
        body.status || "Ready to Contact",
        body.target_format || "The Thursday Radar Solo Sponsor ($250)",
        Number(body.amount_usd || 250),
        body.notes || "",
        body.date_contacted || new Date().toISOString().slice(0, 10)
      ).run();

      await logAudit(db, actorEmail, "UPSERT_SPONSOR_CLIENT", `sponsor_client:${id}`, { company, status: body.status }, "", body.status || "Ready to Contact");
      return new Response(JSON.stringify({ success: true, id, message: `Client ${company} enregistré en base D1.` }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    // 2. Mettre à jour rapidement le statut d'un client
    if (action === "update_client_status") {
      const { id, status } = body;
      if (!id || !status) {
        return new Response(JSON.stringify({ error: "id et status requis." }), { status: 400 });
      }
      await db.prepare("UPDATE sponsor_clients SET status = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(status, id).run();
      await logAudit(db, actorEmail, "UPDATE_SPONSOR_CLIENT_STATUS", `sponsor_client:${id}`, { status }, "", status);
      return new Response(JSON.stringify({ success: true, message: `Statut client mis à jour : ${status}` }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    // 3. Créer une facture B2B officielle
    if (action === "create_invoice") {
      const company = (body.client_company || "").trim();
      const email = (body.client_email || "").trim();
      const title = (body.item_title || "").trim();
      const amount = Number(body.amount_usd);

      if (!company || !email || !title || !Number.isFinite(amount) || amount <= 0) {
        return new Response(JSON.stringify({ error: "Entreprise, email, prestation et montant > 0 obligatoires." }), { status: 400 });
      }

      const now = new Date();
      const due = new Date(now.getTime() + 15 * 86400 * 1000);
      const pad = n => String(n).padStart(2, "0");
      const autoNum = `HT-${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
      const invNum = (body.invoice_number || autoNum).trim();
      const issuedDate = body.issued_date || now.toISOString().slice(0, 10);
      const dueDate = body.due_date || due.toISOString().slice(0, 10);

      await db.prepare(`
        INSERT INTO sponsor_invoices (
          invoice_number, client_id, client_company, client_contact, client_email,
          client_address, client_tax_id, tier, item_title, item_description, item_period,
          amount_usd, currency, payment_method, status, issued_date, due_date, notes, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, datetime('now'), datetime('now'))
      `).bind(
        invNum,
        body.client_id || "",
        company,
        body.client_contact || "Partnerships & Finance Desk",
        email,
        body.client_address || "International B2B Client",
        body.client_tax_id || "N/A (International)",
        body.tier || "newsletter",
        title,
        body.item_description || "",
        body.item_period || "Next Available Slot",
        amount,
        body.currency || "USD",
        body.payment_method || "Bank Wire (SEPA / IBAN / SWIFT)",
        issuedDate,
        dueDate,
        body.notes || ""
      ).run();

      if (body.client_id) {
        await db.prepare("UPDATE sponsor_clients SET status = 'Invoiced', updated_at = datetime('now') WHERE id = ? AND status NOT IN ('Paid', 'Published')")
          .bind(body.client_id).run();
      }

      await logAudit(db, actorEmail, "CREATE_SPONSOR_INVOICE", `invoice:${invNum}`, { company, amount_usd: amount, tier: body.tier }, "", "PENDING");
      return new Response(JSON.stringify({ success: true, invoice_number: invNum, message: `Facture #${invNum} générée ($${amount.toFixed(2)}).` }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    // 4. Mettre à jour le statut d'une facture (PENDING / SENT / PAID / CANCELLED)
    if (action === "update_invoice_status") {
      const { invoice_number, status } = body;
      if (!invoice_number || !status) {
        return new Response(JSON.stringify({ error: "invoice_number et status requis." }), { status: 400 });
      }
      const paidAt = status === "PAID" ? new Date().toISOString() : "";
      await db.prepare(`
        UPDATE sponsor_invoices
        SET status = ?, paid_at = CASE WHEN ? = 'PAID' THEN ? ELSE paid_at END, updated_at = datetime('now')
        WHERE invoice_number = ?
      `).bind(status, status, paidAt, invoice_number).run();

      if (status === "PAID") {
        const invRow = await db.prepare("SELECT client_id FROM sponsor_invoices WHERE invoice_number = ?").bind(invoice_number).first();
        if (invRow && invRow.client_id) {
          await db.prepare("UPDATE sponsor_clients SET status = 'Paid', updated_at = datetime('now') WHERE id = ?")
            .bind(invRow.client_id).run();
        }
      }

      await logAudit(db, actorEmail, "UPDATE_INVOICE_STATUS", `invoice:${invoice_number}`, { status }, "", status);
      return new Response(JSON.stringify({ success: true, message: `Facture #${invoice_number} passée en statut ${status}.` }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    // 5. Créer / Mettre à jour un livrable sponsorisé (Newsletter / Article / Spotlight)
    if (action === "upsert_deliverable") {
      const id = (body.id || `deliv-${Date.now()}`).trim();
      const title = (body.title || "").trim();
      if (!title) {
        return new Response(JSON.stringify({ error: "Le titre du livrable est obligatoire." }), { status: 400 });
      }
      await db.prepare(`
        INSERT INTO sponsor_deliverables (
          id, client_id, client_company, deliverable_type, title, target_url, utm_url,
          slot_date, draft_copy, published_url, status, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          client_id = excluded.client_id,
          client_company = excluded.client_company,
          deliverable_type = excluded.deliverable_type,
          title = excluded.title,
          target_url = excluded.target_url,
          utm_url = excluded.utm_url,
          slot_date = excluded.slot_date,
          draft_copy = excluded.draft_copy,
          published_url = excluded.published_url,
          status = excluded.status,
          updated_at = datetime('now')
      `).bind(
        id,
        body.client_id || "custom",
        body.client_company || "Sponsor B2B",
        body.deliverable_type || "newsletter_solo",
        title,
        body.target_url || "",
        body.utm_url || "",
        body.slot_date || "",
        body.draft_copy || "",
        body.published_url || "",
        body.status || "DRAFT"
      ).run();

      await logAudit(db, actorEmail, "UPSERT_SPONSOR_DELIVERABLE", `deliverable:${id}`, { title, status: body.status }, "", body.status || "DRAFT");
      return new Response(JSON.stringify({ success: true, id, message: `Livrable "${title}" enregistré.` }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    // 6. Mettre à jour rapidement le statut d'un livrable
    if (action === "update_deliverable_status") {
      const { id, status, published_url } = body;
      if (!id || !status) {
        return new Response(JSON.stringify({ error: "id et status requis." }), { status: 400 });
      }
      await db.prepare(`
        UPDATE sponsor_deliverables
        SET status = ?, published_url = COALESCE(NULLIF(?, ''), published_url), updated_at = datetime('now')
        WHERE id = ?
      `).bind(status, published_url || "", id).run();

      await logAudit(db, actorEmail, "UPDATE_DELIVERABLE_STATUS", `deliverable:${id}`, { status, published_url }, "", status);
      return new Response(JSON.stringify({ success: true, message: `Livrable mis à jour : ${status}` }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
      });
    }

    return new Response(JSON.stringify({ error: `Action inconnue : ${action}` }), { status: 400 });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" }
    });
  }
}
