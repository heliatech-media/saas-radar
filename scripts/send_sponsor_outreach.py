#!/usr/bin/env python3
"""
HeliaTech Sponsor Outreach Dispatcher
Reads data/sponsor_outreach_tracker.json, drafts crisp 1-to-1 founder outreach or
short follow-ups, dispatches via Resend (partnership@heliatech.online), and
records forensic audit state in tracker + reports/email_campaign_ledger.json.
"""

import argparse
import html as html_lib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from dotenv import load_dotenv

if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / ".env")

TRACKER_PATH = ROOT_DIR / "data" / "sponsor_outreach_tracker.json"
LEDGER_PATH = ROOT_DIR / "reports" / "email_campaign_ledger.json"

SENDER = "Hamza El Fahsi <partnership@heliatech.online>"
REPLY_TO = "partnership@heliatech.online"


def build_initial_pitch(lead: Dict) -> Tuple[str, str]:
    """Builds a concise (<110 word) founder-style sponsor pitch for a Ready-to-Contact lead."""
    lead_id = lead.get("id")
    company = lead["company"]
    contact = lead.get("contact_person", "Team")
    first_name = contact.split()[0] if contact and "Team" not in contact else f"{company} Team"

    if lead_id == "lead-004":  # Dub.co
        subject = "heliatech.online / quick spotlight for Dub next Thursday?"
        body = (
            f"Hey {first_name},\n\n"
            "I recently reviewed Dub's architecture on our GitHub SaaS Radar "
            "(https://heliatech.online/repos/dub/) — our readers (CTOs, full-stack engineers, "
            "and micro-SaaS founders) loved your approach to link analytics and custom domains.\n\n"
            "We're locking in the exclusive solo sponsor for this Thursday's edition of "
            "The Thursday Radar (140+ verified technical decision-makers, 52% average open rate):\n"
            "- Solo sponsor slot (120-word pitch + CTA button + logo): $250 flat\n"
            "- Audience & media kit: https://heliatech.online/media-kit/\n\n"
            "Would you like me to hold the slot for Dub this Thursday?"
        )
    elif lead_id == "lead-007":  # Lovable.dev
        subject = "Bolt vs Lovable benchmark traffic + HeliaTech sponsorship"
        body = (
            f"Hey {first_name},\n\n"
            "Our technical teardown comparing Bolt.new vs Lovable "
            "(https://heliatech.online/blog/bolt-new-vs-lovable-2026-vibe-coding-showdown/) "
            "is currently our #2 most-read benchmark, bringing in 250+ builders and engineering "
            "leads every few days evaluating AI full-stack workflows.\n\n"
            "We have two open ways to feature Lovable to our audience (85%+ US & EU tech buyers):\n"
            "- Solo spot in The Thursday Radar (140+ founders/CTOs, 52% open rate): $250 flat\n"
            "- Permanent Technical Blueprint / Spotlight: $400–$950\n"
            "- Media kit: https://heliatech.online/media-kit/\n\n"
            "Open to claiming the Thursday Radar slot or category spotlight this month?"
        )
    elif lead_id == "lead-008":  # Senja.io
        subject = "Featuring Senja in HeliaTech's Thursday Radar?"
        body = (
            f"Hey {first_name},\n\n"
            "We already point SaaS founders in our community to Senja via our review "
            "(https://heliatech.online/reviews/senja/) whenever they ask for a lean, "
            "high-converting testimonial workflow.\n\n"
            "We're opening the exclusive solo sponsor placement for our next edition of "
            "The Thursday Radar (140+ verified SaaS founders & CTOs, 52% average open rate):\n"
            "- Solo feature (120-word executive pitch + CTA + logo): $250 flat\n"
            "- Media kit & metrics: https://heliatech.online/media-kit/\n\n"
            "Makes sense to hold a Thursday slot for Senja?"
        )
    elif lead_id == "lead-009":  # ElevenLabs
        subject = "Eleven v4 benchmark surge + ElevenLabs spotlight on HeliaTech"
        body = (
            f"Hello {first_name},\n\n"
            "Our deep-dive benchmark on Eleven v4 voice latency & architecture "
            "(https://heliatech.online/blog/eleven-v4-voice-ai-benchmark/) is currently the #1 "
            "most-trafficked benchmark on HeliaTech.online (350+ developer & product reads in 48h, "
            "85%+ US & EU).\n\n"
            "We're opening an exclusive AI Voice Category Partner spotlight ($400/mo) and a solo "
            "feature in The Thursday Radar ($250 flat, 140+ CTOs & founders, 52% open rate).\n"
            "Details & media kit: https://heliatech.online/media-kit/\n\n"
            "Would your team like to own the category banner or lock next Thursday's dispatch?"
        )
    elif lead_id == "lead-010":  # Ghost
        subject = "Ghost 2026 guide traction + HeliaTech Thursday Radar spotlight"
        body = (
            f"Hello {first_name},\n\n"
            "Our deep-dive on Ghost's evolution and sovereign publishing stack "
            "(https://heliatech.online/blog/ghost-evolution-guide-2026/) is currently one of our "
            "top-performing benchmarks, read daily by technical founders and independent media teams.\n\n"
            "We're locking in the solo sponsor for our next edition of The Thursday Radar "
            "(140+ technical founders & CTOs, 52% open rate) at $250 flat (120-word pitch + CTA).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would it make sense to feature Ghost(Pro) in an upcoming Thursday issue?"
        )
    else:
        url = lead.get("review_url") or "https://heliatech.online/sponsor/"
        fmt = lead.get("target_format", "The Thursday Radar Solo Sponsor ($250)")
        subject = f"HeliaTech x {company} / sponsorship spotlight"
        body = (
            f"Hey {first_name},\n\n"
            f"We've covered {company} for our technical readership on HeliaTech ({url}) and are "
            "opening sponsorship placements for our upcoming Thursday Radar issue "
            "(140+ verified CTOs & founders, 52% open rate).\n\n"
            f"Package: {fmt}\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            f"Would you be open to featuring {company} next Thursday?"
        )

    full_text = (
        f"{body}\n\n"
        "Best regards,\n\n"
        "Hamza El Fahsi\n"
        "Founder • HeliaTech Media\n"
        "partnership@heliatech.online\n"
        "https://heliatech.online"
    )
    return subject, full_text


def build_followup_pitch(lead: Dict) -> Tuple[str, str]:
    """Builds a <40-word follow-up for already-contacted leads."""
    company = lead["company"]
    contact = lead.get("contact_person", "Team")
    first_name = contact.split()[0] if contact and "Team" not in contact else f"{company} Team"

    subject = f"Re: {company} spotlight on HeliaTech's Thursday Radar"
    full_text = (
        f"Hey {first_name},\n\n"
        "Just floating this back to the top of your inbox — we're locking the sponsor slot for "
        f"this Thursday's edition of The Thursday Radar (https://heliatech.online/media-kit/).\n\n"
        f"Should I hold a spot for {company}, or pass for now?\n\n"
        "Best,\n"
        "Hamza El Fahsi • HeliaTech Media"
    )
    return subject, full_text


def text_to_clean_html(text: str) -> str:
    """Converts plain text to minimal, high-deliverability HTML."""
    paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
    html_parts = []
    for p in paragraphs:
        escaped = html_lib.escape(p).replace("\n", "<br>\n")
        html_parts.append(f'<p style="margin:0 0 14px 0;line-height:1.55;">{escaped}</p>')
    return (
        '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Arial,sans-serif;'
        'font-size:14px;color:#111827;">\n' + "\n".join(html_parts) + "\n</div>"
    )


def send_via_resend(to_email: str, subject: str, text_body: str) -> Tuple[bool, Optional[str]]:
    api_key = os.getenv("RESEND_API_KEY", "").strip()
    if not api_key:
        print("[ERROR] RESEND_API_KEY missing")
        return False, None

    payload = {
        "from": SENDER,
        "to": [to_email],
        "reply_to": REPLY_TO,
        "subject": subject,
        "text": text_body,
        "html": text_to_clean_html(text_body),
    }
    req = urllib.request.Request(
        "https://api.resend.com/emails",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "HeliaTech-SponsorOutreach/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return True, data.get("id")
    except urllib.error.HTTPError as e:
        print(f"[HTTP ERROR] {to_email} -> {e.code}: {e.read().decode('utf-8')}")
        return False, None
    except Exception as ex:
        print(f"[ERROR] {to_email} -> {ex}")
        return False, None


def append_ledger(dispatch_type: str, brand: str, recipient: str, subject: str, resend_id: str):
    if LEDGER_PATH.exists():
        ledger = json.loads(LEDGER_PATH.read_text(encoding="utf-8"))
    else:
        ledger = {"created_at": datetime.now(timezone.utc).isoformat(), "total_sent": 0, "dispatches": [], "active_campaigns": {}}

    ledger["total_sent"] = ledger.get("total_sent", 0) + 1
    ledger.setdefault("dispatches", []).append({
        "type": dispatch_type,
        "brand": brand,
        "recipient": recipient,
        "from": REPLY_TO,
        "subject": subject,
        "dispatched_at": datetime.now(timezone.utc).isoformat(),
        "resend_id": resend_id,
    })
    LEDGER_PATH.write_text(json.dumps(ledger, indent=2, ensure_ascii=False), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description="Dispatch HeliaTech sponsor outreach waves.")
    parser.add_argument("--mode", choices=["new", "followup", "test"], required=True)
    parser.add_argument("--ids", help="Comma-separated lead IDs to target (optional)")
    parser.add_argument("--test-email", default="hamzaelfahsi@gmail.com")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    tracker = json.loads(TRACKER_PATH.read_text(encoding="utf-8"))
    leads: List[Dict] = tracker.get("leads", [])
    filter_ids = {x.strip() for x in args.ids.split(",")} if args.ids else None

    targets: List[Dict] = []
    for lead in leads:
        if filter_ids and lead["id"] not in filter_ids:
            continue
        email_val = (lead.get("email") or "").strip()
        if "@" not in email_val or "contact form" in email_val.lower():
            continue
        if args.mode in ("new", "test") and lead.get("status") == "Ready to Contact":
            targets.append(lead)
        elif args.mode == "followup" and lead.get("status") == "Contacted":
            targets.append(lead)

    if not targets:
        print("No matching leads found for mode =", args.mode)
        return

    today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    followup_str = (datetime.now(timezone.utc) + timedelta(days=3)).strftime("%Y-%m-%d")
    sent_count = 0

    for lead in targets:
        if args.mode == "followup":
            subject, body = build_followup_pitch(lead)
            dispatch_type = "sponsor_outreach_followup"
        else:
            subject, body = build_initial_pitch(lead)
            dispatch_type = "sponsor_outreach_initial"

        dest = args.test_email if args.mode == "test" else lead["email"]
        subj_out = f"[PREVIEW {lead['company']} -> {lead['email']}] {subject}" if args.mode == "test" else subject

        if args.dry_run:
            print(f"=== DRY-RUN {lead['id']} | {lead['company']} -> {dest} ===")
            print(f"Subject: {subj_out}")
            print(body)
            print()
            continue

        ok, resend_id = send_via_resend(dest, subj_out, body)
        if ok:
            sent_count += 1
            print(f"[SENT] {lead['id']} ({lead['company']}) -> {dest} | resend_id={resend_id}")
            if args.mode != "test":
                if args.mode == "new":
                    lead["status"] = "Contacted"
                    lead["date_contacted"] = today_str
                    lead["follow_up_date"] = followup_str
                    lead["resend_id"] = resend_id
                else:
                    lead["status"] = "Followed Up"
                    lead["last_follow_up"] = today_str
                    lead["followup_resend_id"] = resend_id
                append_ledger(dispatch_type, lead["company"], dest, subj_out, resend_id or "")
        time.sleep(0.35)

    if not args.dry_run and args.mode != "test" and sent_count > 0:
        tracker["updated_at"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        TRACKER_PATH.write_text(json.dumps(tracker, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Updated {TRACKER_PATH.name} ({sent_count} sent).")


if __name__ == "__main__":
    main()
