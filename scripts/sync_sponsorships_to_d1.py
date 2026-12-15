#!/usr/bin/env python3
"""
Sync Sponsorship CRM & Deliverables into Cloudflare D1 (sponsor_clients, sponsor_deliverables, sponsor_invoices).
"""

import json
import os
import sys
import urllib.request
from pathlib import Path
from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / ".env")

ACC_ID = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
D1_ID = os.getenv("CLOUDFLARE_D1_DATABASE_ID", "").strip()
D1_TOKEN = (os.getenv("CLOUDFLARE_D1_TOKEN") or os.getenv("CLOUDFLARE_API_TOKEN") or "").strip()


def d1_exec(sql: str, params: list = None):
    url = f"https://api.cloudflare.com/client/v4/accounts/{ACC_ID}/d1/database/{D1_ID}/query"
    payload = {"sql": sql}
    if params is not None:
        payload["params"] = params
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {D1_TOKEN}",
            "Content-Type": "application/json",
            "User-Agent": "Helia-D1Sync/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        res = json.loads(r.read().decode("utf-8"))
        if not res.get("success"):
            raise RuntimeError(f"D1 API error: {res}")
        return res


def main():
    if not (ACC_ID and D1_ID and D1_TOKEN):
        print("[ERROR] Missing Cloudflare D1 credentials in .env")
        sys.exit(1)

    ddl_list = [
        """CREATE TABLE IF NOT EXISTS sponsor_clients (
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
        )""",
        """CREATE TABLE IF NOT EXISTS sponsor_deliverables (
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
        )""",
        """CREATE TABLE IF NOT EXISTS sponsor_invoices (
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
        )""",
    ]

    for ddl in ddl_list:
        d1_exec(ddl)
    print("[D1] Tables verified.")

    tracker_path = ROOT_DIR / "data" / "sponsor_outreach_tracker.json"
    tracker = json.loads(tracker_path.read_text(encoding="utf-8"))
    leads = tracker.get("leads", [])

    for lead in leads:
        billing_addr = "Rosenthaler Str. 13, 10119 Berlin, Germany" if lead["id"] == "lead-020" else "International B2B"
        billing_name = "Softr Platforms GmbH" if lead["id"] == "lead-020" else lead["company"]
        d1_exec(
            """
            INSERT INTO sponsor_clients (
                id, company, category, contact_person, contact_email, billing_name, billing_email,
                billing_address, tax_id, status, target_format, amount_usd, notes, date_contacted, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'N/A (International)', ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
            ON CONFLICT(id) DO UPDATE SET
                company = excluded.company,
                category = excluded.category,
                contact_person = excluded.contact_person,
                contact_email = excluded.contact_email,
                status = excluded.status,
                target_format = excluded.target_format,
                amount_usd = excluded.amount_usd,
                notes = excluded.notes,
                date_contacted = excluded.date_contacted,
                updated_at = datetime('now')
            """,
            [
                lead["id"],
                lead["company"],
                lead.get("category", ""),
                lead.get("contact_person", ""),
                lead.get("email", ""),
                billing_name,
                lead.get("email", ""),
                billing_addr,
                lead.get("status", "Ready to Contact"),
                lead.get("target_format", ""),
                float(lead.get("amount", 250)),
                lead.get("notes", ""),
                lead.get("date_contacted") or "",
            ],
        )
    print(f"[D1] Synced {len(leads)} sponsor_clients.")

    softr_deliverables = [
        (
            "deliv-softr-newsletter",
            "lead-020",
            "Softr",
            "newsletter_solo",
            "The Thursday Radar Solo — Softr ($250)",
            "https://www.softr.io",
            "https://www.softr.io/?utm_source=heliatech&utm_medium=newsletter&utm_campaign=thursday_radar_dec2026",
            "2026-12-17",
            "Headline: Ship Production Client Portals & Internal Tools in Hours — Not Quarters\n\nEvery operations team hits the same bottleneck: critical business data already lives cleanly in Airtable or Google Sheets, yet turning it into an authenticated client portal or internal dashboard still costs months of React and backend engineering sprints.\n\nSoftr removes that front-end tax completely. Using modular drag-and-drop blocks backed by real-time sync, built-in user authentication, granular Role-Based Access Control (RBAC), and native Stripe payments, Ops and technical founders launch secure, custom-domain web apps in a single afternoon — saving ~85 engineering hours a month without sacrificing permission control.",
            "https://heliatech.online/radar/",
            "CLIENT_REVIEW",
        ),
        (
            "deliv-softr-spotlight",
            "lead-020",
            "Softr",
            "category_spotlight",
            "No-Code & Client Portals Category Spotlight — Softr ($400/mo)",
            "https://www.softr.io",
            "https://www.softr.io/?utm_source=heliatech&utm_medium=spotlight&utm_campaign=nocode_partner_dec2026",
            "30 Jours (Déc/Jan)",
            "Need a secure client portal, vendor hub, or internal Ops dashboard live this week without hiring frontend engineers? Softr converts Airtable and Google Sheets directly into role-gated web applications with page-, block-, and field-level RBAC visibility rules, Kanban/calendar views, custom CSS/JS extensibility, and native Stripe checkout.",
            "https://heliatech.online/reviews/softr/",
            "DRAFT",
        ),
        (
            "deliv-softr-blueprint",
            "lead-020",
            "Softr",
            "technical_blueprint",
            "Technical Masterclass & Blueprint — Softr Multi-Tenant RBAC ($950)",
            "https://www.softr.io",
            "https://www.softr.io/?utm_source=heliatech&utm_medium=blueprint&utm_campaign=softr_masterclass_dec2026",
            "Permanent SEO/LLM",
            "How Technical & Ops Teams Architect Zero-Boilerplate Client Portals with Softr, RBAC & Automated Webhooks (Mermaid architecture, User Groups, Block Conditional Filters, Stripe Checkout Webhook, Pre-launch Security Checklist).",
            "https://heliatech.online/blog/softr-evolution-guide-2026/",
            "DRAFT",
        ),
    ]

    for row in softr_deliverables:
        d1_exec(
            """
            INSERT INTO sponsor_deliverables (
                id, client_id, client_company, deliverable_type, title, target_url, utm_url,
                slot_date, draft_copy, published_url, status, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
            ON CONFLICT(id) DO NOTHING
            """,
            list(row),
        )
    print(f"[D1] Synced {len(softr_deliverables)} Softr deliverables.")


if __name__ == "__main__":
    main()
