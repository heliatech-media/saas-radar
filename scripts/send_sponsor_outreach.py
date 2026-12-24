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
    elif lead_id == "lead-011":  # n8n
        subject = "Make vs n8n benchmark traction + Automation Category Partner"
        body = (
            f"Hello {first_name},\n\n"
            "Our technical comparison Make vs. n8n (https://heliatech.online/blog/make-vs-n8n/) "
            "regularly draws technical founders and Ops engineers looking to self-host and cut "
            "automation overhead.\n\n"
            "We're opening two sponsorship options across HeliaTech (85%+ US & EU B2B buyers):\n"
            "- Automation Category Partner Spotlight: $400/mo\n"
            "- Solo sponsor slot in The Thursday Radar (140+ CTOs & founders, 52% open rate): $250 flat\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would n8n like to claim the Automation category spotlight or an upcoming Thursday issue?"
        )
    elif lead_id == "lead-012":  # Cursor
        subject = "Cursor vs Copilot benchmark traffic + HeliaTech spotlight"
        body = (
            f"Hello {first_name},\n\n"
            "Our benchmark Cursor vs. GitHub Copilot "
            "(https://heliatech.online/blog/cursor-vs-github-copilot/) continues to drive steady "
            "developer traffic from engineering leads evaluating AI IDE rollouts.\n\n"
            "We have open solo placements in The Thursday Radar ($250 flat, 140+ CTOs & founders, "
            "52% open rate) and an AI IDE Category Spotlight ($400/mo).\n"
            "Verified metrics & media kit: https://heliatech.online/media-kit/\n\n"
            "Would your growth team be open to featuring Cursor in an upcoming dispatch?"
        )
    elif lead_id == "lead-013":  # lemlist
        subject = "Apollo vs lemlist comparison + Outbound Category Partner"
        body = (
            f"Hello {first_name},\n\n"
            "Our head-to-head breakdown comparing Apollo.io and lemlist "
            "(https://heliatech.online/blog/apollo-io-vs-lemlist/) brings in SaaS founders and "
            "RevOps teams actively evaluating outbound stacks.\n\n"
            "We're opening an exclusive B2B Outbound Category Spotlight ($400/mo) plus solo "
            "sponsorships in The Thursday Radar ($250 flat, 140+ decision-makers, 52% open rate).\n"
            "Details & media kit: https://heliatech.online/media-kit/\n\n"
            "Would lemlist like to own the Outbound category placement this month?"
        )
    elif lead_id == "lead-014":  # TypingMind
        subject = "Featuring TypingMind in HeliaTech's Thursday Radar?"
        body = (
            f"Hey {first_name},\n\n"
            "Huge respect for what you've built with TypingMind — we already showcase it in our "
            "review (https://heliatech.online/reviews/typing-mind/) for founders and engineering "
            "teams wanting multi-model AI with clean key management.\n\n"
            "We have an open solo sponsor slot for The Thursday Radar (140+ technical founders & "
            "CTOs, 52% average open rate) at $250 flat (120-word pitch + CTA).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Makes sense to feature TypingMind in an upcoming Thursday dispatch?"
        )
    elif lead_id == "lead-015":  # Tella
        subject = "Featuring Tella to SaaS founders on HeliaTech's Thursday Radar"
        body = (
            f"Hey {first_name},\n\n"
            "We cover Tella on HeliaTech (https://heliatech.online/reviews/tella/) for builders, "
            "founders, and DevRel teams shipping product demos.\n\n"
            "We have an open exclusive solo sponsor slot in The Thursday Radar (140+ technical "
            "founders & CTOs, 52% verified open rate) for $250 flat.\n"
            "Media kit & specs: https://heliatech.online/media-kit/\n\n"
            "Would you be open to holding a Thursday slot for Tella this month?"
        )
    elif lead_id == "lead-016":  # Sanity
        subject = "HeliaTech x Sanity / Thursday Radar & technical spotlight"
        body = (
            f"Hello {first_name},\n\n"
            "We feature Sanity on HeliaTech (https://heliatech.online/reviews/sanity/) for "
            "engineering leaders evaluating composable headless CMS architectures.\n\n"
            "We're opening sponsorship placements in The Thursday Radar ($250 flat, 140+ CTOs & "
            "technical founders, 52% open rate) as well as Technical Blueprints ($950).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Sanity's DevRel or marketing team like to explore an upcoming Thursday feature?"
        )
    elif lead_id == "lead-017":  # Descript
        subject = "Descript vs Riverside comparison + HeliaTech partner spotlight"
        body = (
            f"Hello {first_name},\n\n"
            "Our comparison Descript vs. Riverside "
            "(https://heliatech.online/blog/descript-vs-riverside/) reaches media teams, "
            "growth operators, and SaaS creators choosing their production workflow.\n\n"
            "We're opening our AI Video & Audio Category Spotlight ($400/mo) and solo slots in "
            "The Thursday Radar ($250 flat, 140+ founders & leads, 52% open rate).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would your team be interested in sponsoring our Audio/Video vertical or an upcoming issue?"
        )
    elif lead_id == "lead-018":  # Linear
        subject = "ClickUp vs Linear benchmark + HeliaTech Thursday Radar"
        body = (
            f"Hello {first_name},\n\n"
            "Our breakdown ClickUp vs. Linear (https://heliatech.online/blog/clickup-vs-linear/) "
            "reaches engineering leaders and CTOs comparing velocity-focused issue trackers.\n\n"
            "We offer an exclusive solo sponsor slot in The Thursday Radar (140+ technical "
            "founders & engineering leads, 52% open rate) at $250 flat.\n"
            "Media kit & editorial firewall: https://heliatech.online/media-kit/\n\n"
            "Would Linear be open to a solo feature in an upcoming Thursday issue?"
        )
    elif lead_id == "lead-019":  # Retool
        subject = "Supabase vs Retool comparison + HeliaTech developer spotlight"
        body = (
            f"Hello {first_name},\n\n"
            "Our comparison Supabase vs. Retool (https://heliatech.online/blog/supabase-vs-retool/) "
            "reaches CTOs and engineering managers deciding how to build internal tools and "
            "operational dashboards.\n\n"
            "We're opening solo slots in The Thursday Radar ($250 flat, 140+ CTOs & founders, "
            "52% open rate) and a category partner spotlight ($400/mo).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Retool's partnerships or DevRel team like to reserve a slot this month?"
        )
    elif lead_id == "lead-020":  # Softr
        subject = "Softr review + HeliaTech Thursday Radar sponsorship"
        body = (
            f"Hello {first_name},\n\n"
            "We cover Softr on HeliaTech (https://heliatech.online/reviews/softr/) for founders "
            "and Ops teams shipping internal portals and client apps quickly.\n\n"
            "We have an open solo sponsor slot in The Thursday Radar (140+ technical founders & "
            "Ops leads, 52% open rate) for $250 flat, plus category spotlights at $400/mo.\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Softr be interested in featuring an offer in an upcoming Thursday issue?"
        )
    elif lead_id == "lead-021":  # Fathom
        subject = "Fathom review + HeliaTech Thursday Radar sponsorship"
        body = (
            f"Hello {first_name},\n\n"
            "We feature Fathom on HeliaTech (https://heliatech.online/reviews/fathom/) for SaaS "
            "founders, sales leaders, and remote engineering teams looking for clean call "
            "summaries and CRM sync.\n\n"
            "We're locking in the exclusive solo sponsor for The Thursday Radar (Dec 17 / Dec 24 "
            "— 140+ verified CTOs & founders, 52% open rate, 85%+ US & EU) at $250 flat.\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Fathom be open to featuring an offer in an upcoming Thursday edition?"
        )
    elif lead_id == "lead-022":  # Fireflies.ai
        subject = "Fireflies review + HeliaTech B2B sponsorship"
        body = (
            f"Hello {first_name},\n\n"
            "We cover Fireflies.ai on HeliaTech (https://heliatech.online/reviews/fireflies-ai/) "
            "for RevOps and engineering leaders evaluating AI meeting intelligence.\n\n"
            "We have open solo sponsor slots in The Thursday Radar ($250 flat, 140+ CTOs & "
            "founders, 52% open rate) and a 30-day Category Partner Spotlight ($400/mo).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Open to holding a slot for Fireflies this month?"
        )
    elif lead_id == "lead-023":  # PhantomBuster
        subject = "PhantomBuster vs Apollo benchmark + Outbound Category Partner"
        body = (
            f"Hello {first_name},\n\n"
            "Our comparison PhantomBuster vs. Apollo.io "
            "(https://heliatech.online/blog/phantombuster-vs-apollo-io/) reaches B2B growth "
            "operators and founders building automated outbound pipelines.\n\n"
            "We're opening our B2B Outbound Category Partner Spotlight ($400/mo) and solo "
            "placements in The Thursday Radar ($250 flat, 140+ decision-makers, 52% open rate).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would PhantomBuster like to feature an offer or claim the category spotlight?"
        )
    elif lead_id == "lead-024":  # Framer
        subject = "Framer vs Webflow comparison + HeliaTech spotlight"
        body = (
            f"Hello Framer Team,\n\n"
            "Our deep-dive Framer vs. Webflow (https://heliatech.online/blog/framer-vs-webflow/) "
            "draws startup founders and product teams deciding where to launch their marketing stack.\n\n"
            "We have open sponsorship spots in The Thursday Radar ($250 flat, 140+ CTOs & "
            "technical founders, 52% open rate) plus a No-Code Web Category Spotlight ($400/mo).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Could I put Framer on your partnerships team's radar for December?"
        )
    elif lead_id == "lead-025":  # Webflow
        subject = "Framer vs Webflow benchmark + Webflow partner spotlight"
        body = (
            f"Hello Webflow Team,\n\n"
            "Our comparison Framer vs. Webflow (https://heliatech.online/blog/framer-vs-webflow/) "
            "reaches B2B SaaS teams and growth leaders evaluating enterprise web platforms.\n\n"
            "We offer a 30-day Category Partner Spotlight ($400/mo) as well as exclusive solo "
            "slots in The Thursday Radar ($250 flat, 140+ CTOs & founders, 52% open rate).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Webflow's partnerships or campaigns team like to explore a placement?"
        )
    elif lead_id == "lead-026":  # Gamma
        subject = "Gamma review + HeliaTech Thursday Radar spotlight"
        body = (
            f"Hello Gamma Team,\n\n"
            "We feature Gamma on HeliaTech (https://heliatech.online/reviews/gamma/) for startup "
            "founders, product leads, and GTM teams shipping pitch decks and product docs fast.\n\n"
            "We have an open solo sponsor placement in The Thursday Radar ($250 flat, 140+ "
            "verified founders & CTOs, 52% open rate — Dec 17 or Dec 24).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Gamma be interested in highlighting a product update or offer in an upcoming issue?"
        )
    elif lead_id == "lead-027":  # Clay
        subject = "Clay review + HeliaTech GTM & RevOps spotlight"
        body = (
            f"Hello Clay Team,\n\n"
            "We cover Clay on HeliaTech (https://heliatech.online/reviews/clay/) for RevOps "
            "engineers and B2B founders building AI-enriched outbound workflows.\n\n"
            "We're opening a B2B Outbound Category Spotlight ($400/mo) and exclusive solo slots "
            "in The Thursday Radar ($250 flat, 140+ founders & CTOs, 52% open rate).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Clay's growth or community team be open to featuring in an upcoming dispatch?"
        )
    elif lead_id == "lead-028":  # Close
        subject = "Close CRM review + HeliaTech Thursday Radar sponsorship"
        body = (
            f"Hello Close Team,\n\n"
            "We feature Close on HeliaTech (https://heliatech.online/reviews/close-crm/) for "
            "startup founders and lean B2B sales teams choosing a high-velocity CRM.\n\n"
            "We have an open exclusive solo sponsor slot in The Thursday Radar ($250 flat, 140+ "
            "verified founders & CTOs, 52% open rate) plus category spotlights ($400/mo).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Close be open to a Thursday briefing spotlight this month?"
        )
    elif lead_id == "lead-029":  # FlutterFlow
        subject = "FlutterFlow review + HeliaTech developer spotlight"
        body = (
            f"Hello FlutterFlow Team,\n\n"
            "We cover FlutterFlow on HeliaTech (https://heliatech.online/reviews/flutterflow/) "
            "for technical founders and mobile engineering teams shipping cross-platform apps.\n\n"
            "We offer exclusive solo sponsorships in The Thursday Radar ($250 flat, 140+ CTOs & "
            "founders, 52% open rate) and permanent Technical Blueprints ($950).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would FlutterFlow's developer marketing team like to explore a Thursday placement?"
        )
    elif lead_id == "lead-030":  # Supabase
        subject = "Supabase vs Firebase benchmark + Technical Blueprint on HeliaTech"
        body = (
            f"Hello {first_name},\n\n"
            "We showcase Supabase on HeliaTech via both our repo audit "
            "(https://heliatech.online/repos/supabase/) and Supabase vs. Firebase benchmark "
            "(https://heliatech.online/blog/supabase-vs-firebase/).\n\n"
            "We're opening placements in The Thursday Radar ($250 flat, 140+ CTOs & founders, "
            "52% open rate) as well as commissioned Technical Blueprints ($950 permanent guide).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Could you route this to the right DevRel or sponsorship lead for December/Q1?"
        )
    elif lead_id == "lead-031":  # CodeRabbit
        subject = "CodeRabbit review + HeliaTech Q1 developer sponsorship"
        body = (
            "Hello CodeRabbit Team,\n\n"
            "We feature CodeRabbit on HeliaTech (https://heliatech.online/reviews/coderabbit/) "
            "for engineering leads, CTOs, and DevOps teams automating PR code reviews.\n\n"
            "We're locking Q1/January placements for The Thursday Radar (143 verified technical "
            "founders & CTOs, 52% open rate, 85%+ US & EU):\n"
            "- Exclusive Solo Sponsor (120-word pitch + CTA): $250 flat\n"
            "- AI DevTools Category Partner Spotlight (30 days): $400/mo\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would CodeRabbit like to claim an upcoming January Thursday slot or the category spotlight?"
        )
    elif lead_id == "lead-032":  # Firecrawl
        subject = "Firecrawl review + HeliaTech Thursday Radar sponsorship"
        body = (
            "Hello Firecrawl Team,\n\n"
            "We cover Firecrawl on HeliaTech (https://heliatech.online/reviews/firecrawl/) for AI "
            "engineers and founders turning websites into clean LLM-ready markdown and structured data.\n\n"
            "We have open Q1 solo sponsor slots in The Thursday Radar (143 verified CTOs & founders, "
            "52% average open rate) at $250 flat, plus AI Infrastructure spotlights at $400/mo.\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Open to featuring Firecrawl in an early January Thursday edition?"
        )
    elif lead_id == "lead-033":  # Klaviyo
        subject = "Klaviyo review + HeliaTech B2B Lifecycle & SaaS spotlight"
        body = (
            "Hello Klaviyo Partnerships Team,\n\n"
            "We feature Klaviyo on HeliaTech (https://heliatech.online/reviews/klaviyo/) for B2B "
            "growth operators and founders evaluating lifecycle automation and customer data pipelines.\n\n"
            "We're opening Q1 sponsorship slots across HeliaTech (85%+ US & EU tech buyers):\n"
            "- Lifecycle & Growth Category Partner Spotlight: $400/mo\n"
            "- Solo sponsor slot in The Thursday Radar (143 CTOs & founders, 52% open rate): $250 flat\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Klaviyo's partner marketing team like to explore a January placement?"
        )
    elif lead_id == "lead-034":  # Miro
        subject = "Miro review + HeliaTech Product & Engineering spotlight"
        body = (
            "Hello Miro Partnerships Team,\n\n"
            "We review Miro on HeliaTech (https://heliatech.online/reviews/miro/) for product "
            "leaders, CTOs, and distributed engineering teams running architecture and sprint workflows.\n\n"
            "We have Q1 openings for our Product & Collaboration Category Spotlight ($400/mo) and "
            "exclusive solo features in The Thursday Radar ($250 flat, 143 CTOs & founders, 52% open rate).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Could we feature Miro's partner offer or enterprise workflow in a January dispatch?"
        )
    elif lead_id == "lead-035":  # Airtable
        subject = "Airtable vs Retool benchmark + HeliaTech Ops spotlight"
        body = (
            "Hello Airtable Team,\n\n"
            "Our technical comparison Airtable vs. Retool (https://heliatech.online/blog/airtable-vs-retool/) "
            "brings in Ops leads, founders, and CTOs choosing relational app platforms.\n\n"
            "We're opening Q1 placements in The Thursday Radar ($250 flat, 143 verified CTOs & "
            "Ops founders, 52% open rate) and a No-Code Data Category Spotlight ($400/mo).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Could you route this to Airtable's sponsorships or campaigns lead for January?"
        )
    elif lead_id == "lead-036":  # Zapier
        subject = "Make vs Zapier comparison traffic + HeliaTech Q1 spotlight"
        body = (
            "Hello Zapier Team,\n\n"
            "Our head-to-head comparison Make vs. Zapier (https://heliatech.online/blog/make-vs-zapier/) "
            "continuously attracts founders and RevOps teams choosing their core automation stack.\n\n"
            "We have Q1 openings for our Automation Category Spotlight ($400/mo) and solo features "
            "in The Thursday Radar ($250 flat, 143 verified founders & CTOs, 52% open rate).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Zapier's growth or partner marketing team be open to claiming a January placement?"
        )
    elif lead_id == "lead-037":  # Ahrefs
        subject = "Ahrefs review + HeliaTech Growth & SEO Category Partner"
        body = (
            "Hey Tim,\n\n"
            "We showcase Ahrefs on HeliaTech (https://heliatech.online/reviews/ahrefs/) for "
            "SaaS founders and technical growth leads evaluating organic search intelligence stacks.\n\n"
            "We're locking Q1 sponsors for The Thursday Radar (143 verified CTOs & SaaS founders, "
            "52% open rate, 85%+ US & EU):\n"
            "- Solo sponsor slot (120-word pitch + CTA): $250 flat\n"
            "- SEO & Growth Category Partner Spotlight (30 days): $400/mo\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Open to featuring Ahrefs in an upcoming January issue?"
        )
    elif lead_id == "lead-038":  # Brevo
        subject = "Resend vs Brevo benchmark + HeliaTech Thursday Radar spotlight"
        body = (
            "Hello Brevo Team,\n\n"
            "Our comparison Resend vs. Brevo (https://heliatech.online/blog/resend-vs-brevo/) "
            "reaches technical founders and product teams deciding on transactional email and CRM.\n\n"
            "We have an open solo sponsor placement in The Thursday Radar (143 verified CTOs & "
            "founders, 52% average open rate) at $250 flat for January, plus category spotlights ($400/mo).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would Brevo like to feature an offer in an upcoming Thursday briefing?"
        )
    elif lead_id == "lead-039":  # Synthesia
        subject = "HeyGen vs Synthesia benchmark + HeliaTech AI Video Partner"
        body = (
            "Hello Synthesia Team,\n\n"
            "Our enterprise comparison HeyGen vs. Synthesia "
            "(https://heliatech.online/blog/heygen-vs-synthesia/) attracts L&D, product marketing, "
            "and SaaS buyers evaluating AI video platforms.\n\n"
            "We're opening our Q1 AI Video Category Spotlight ($400/mo) and exclusive solo slots "
            "in The Thursday Radar ($250 flat, 143 CTOs & founders, 52% open rate).\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Could you forward this to Synthesia's partnerships or demand gen lead for January?"
        )
    elif lead_id == "lead-040":  # Veed
        subject = "Veed vs Descript benchmark + HeliaTech Thursday Radar spotlight"
        body = (
            "Hello VEED Team,\n\n"
            "Our comparison VEED vs. Descript (https://heliatech.online/blog/veed-vs-descript/) "
            "reaches growth operators, SaaS marketers, and technical founders producing video at scale.\n\n"
            "We have an open solo sponsor slot in The Thursday Radar ($250 flat, 143 verified "
            "CTOs & founders, 52% open rate) and AI Video category spotlights ($400/mo) for January.\n"
            "Media kit: https://heliatech.online/media-kit/\n\n"
            "Would VEED like to claim an upcoming Thursday issue or category placement?"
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
