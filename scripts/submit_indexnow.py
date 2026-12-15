#!/usr/bin/env python3
"""
HeliaTech IndexNow Instant Search Engine Submitter
Fetches heliatech.online/sitemap.xml and submits URLs to api.indexnow.org
for instant indexing on Bing, ChatGPT Search, Perplexity, DuckDuckGo, and Yandex.
"""

import argparse
import json
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

INDEXNOW_KEY = "e4f8c2a91b7d4e609a3c5f82d1b4e7a9"
HOST = "heliatech.online"
KEY_LOCATION = f"https://{HOST}/{INDEXNOW_KEY}.txt"
SITEMAP_URL = f"https://{HOST}/sitemap.xml"
ENDPOINT = "https://api.indexnow.org/indexnow"


def fetch_sitemap_urls(sitemap_url: str = SITEMAP_URL) -> list[str]:
    req = urllib.request.Request(sitemap_url, headers={"User-Agent": "HeliaTech-IndexNow/1.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        xml_bytes = resp.read()
    root = ET.fromstring(xml_bytes)
    ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    urls = [el.text.strip() for el in root.findall(".//sm:url/sm:loc", ns) if el.text]
    return urls


def submit_batch(urls: list[str]) -> tuple[int, str]:
    payload = {
        "host": HOST,
        "key": INDEXNOW_KEY,
        "keyLocation": KEY_LOCATION,
        "urlList": urls,
    }
    req = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json; charset=utf-8", "User-Agent": "HeliaTech-IndexNow/1.0"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, resp.read().decode("utf-8", "ignore")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "ignore")


def main():
    parser = argparse.ArgumentParser(description="Submit sitemap URLs to IndexNow.")
    parser.add_argument("--sitemap-url", default=SITEMAP_URL)
    parser.add_argument("--limit", type=int, default=600, help="Max URLs to submit")
    args = parser.parse_args()

    try:
        urls = fetch_sitemap_urls(args.sitemap_url)[: args.limit]
    except Exception as e:
        print(f"[IndexNow] Failed to load sitemap: {e}")
        sys.exit(1)

    if not urls:
        print("[IndexNow] No URLs found in sitemap.")
        sys.exit(0)

    print(f"[IndexNow] Submitting {len(urls)} URLs (key={KEY_LOCATION})...")
    chunk_size = 500
    all_ok = True
    for i in range(0, len(urls), chunk_size):
        chunk = urls[i : i + chunk_size]
        code, body = submit_batch(chunk)
        print(f"[IndexNow] Batch {i // chunk_size + 1} ({len(chunk)} URLs) -> HTTP {code} {body}".strip())
        if code not in (200, 202):
            all_ok = False

    sys.exit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
