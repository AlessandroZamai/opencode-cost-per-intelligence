#!/usr/bin/env python3
"""Fetch the LMArena WebDev (Code Arena) leaderboard into data/webdev.json.

Source:  https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset
Config:  webdev, split latest (CC BY 4.0)
Endpoint: https://datasets-server.huggingface.co/rows (100 rows per request)

The arena asks humans to compare working web apps built from the same prompt,
so its rating is the closest public measure of front-end output. One fetch per
day is enough; the script keeps the existing snapshot unless WEBDEV_FORCE=1.
"""

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, 'data')
OUT = os.path.join(DATA, 'webdev.json')
META = os.path.join(DATA, 'fetched_at.json')
ENDPOINT = 'https://datasets-server.huggingface.co/rows'
DATASET = 'lmarena-ai/leaderboard-dataset'
PAGE = 100
MIN_ROWS = 300
KEEP = ('model_name', 'organization', 'license', 'rating', 'rating_lower',
        'rating_upper', 'vote_count', 'rank', 'category', 'leaderboard_publish_date')


def get(offset):
    query = urllib.parse.urlencode({
        'dataset': DATASET, 'config': 'webdev', 'split': 'latest',
        'offset': offset, 'length': PAGE,
    })
    request = urllib.request.Request(
        f'{ENDPOINT}?{query}',
        headers={'accept': 'application/json', 'user-agent': 'opencode-cost-per-intelligence/1.0'},
    )
    return json.load(urllib.request.urlopen(request, timeout=90))


def write_json(path, payload, **kwargs):
    """Write atomically so a killed job cannot leave truncated JSON behind."""
    tmp = f'{path}.tmp'
    with open(tmp, 'w', encoding='utf-8') as handle:
        json.dump(payload, handle, ensure_ascii=False, **kwargs)
    os.replace(tmp, path)


def fetch():
    rows, total, offset, attempts = [], None, 0, 0
    while total is None or offset < total:
        try:
            body = get(offset)
        except urllib.error.HTTPError as error:
            # The public rows endpoint throttles bursts; a daily job never
            # should, but back off instead of failing the whole refresh.
            if error.code == 429 and attempts < 4:
                wait = min(60, int(error.headers.get('retry-after') or 0) or 5 * (2 ** attempts))
                attempts += 1
                print(f'webdev: 429, retrying in {wait}s')
                time.sleep(wait)
                continue
            raise
        batch = body.get('rows') or []
        if not batch:
            break
        total = body.get('num_rows_total') or total
        rows.extend(item['row'] for item in batch)
        offset += len(batch)
        attempts = 0
        if offset > 5000:
            raise RuntimeError('webdev: pagination did not terminate')
    return rows


def main():
    today = datetime.now(timezone.utc).date().isoformat()
    previous = None
    if os.path.exists(OUT):
        try:
            with open(OUT, encoding='utf-8') as handle:
                previous = json.load(handle)
        except ValueError:
            previous = None
    if previous and previous.get('fetched_at') == today and not os.environ.get('WEBDEV_FORCE'):
        print(f"webdev: already fetched {today}, keeping snapshot")
        return

    try:
        raw = fetch()
    except Exception as error:  # noqa: BLE001 - a stale arena must not block the refresh
        print(f'webdev: fetch failed ({error}); keeping the existing snapshot')
        return

    rows = [{key: row.get(key) for key in KEEP} for row in raw]
    rows = [row for row in rows if row['model_name'] and row['rating'] is not None]
    # `latest` can carry more than one published snapshot for a model; keep
    # the newest one per model and category.
    newest = {}
    for row in rows:
        key = (row['model_name'], row['category'])
        current = newest.get(key)
        if current is None or (
            (row['leaderboard_publish_date'] or '') > (current['leaderboard_publish_date'] or '')
            or ((row['leaderboard_publish_date'] or '') == (current['leaderboard_publish_date'] or '')
                and (row['vote_count'] or 0) > (current['vote_count'] or 0))
        ):
            newest[key] = row
    rows = list(newest.values())

    if len(rows) < MIN_ROWS:
        print(f'webdev: only {len(rows)} rows, expected >= {MIN_ROWS}; keeping the existing snapshot')
        return
    categories = {row['category'] for row in rows}
    if not {'webdev-html', 'webdev-react'} <= categories:
        # A degraded snapshot without both WebDev categories would silently
        # turn the rating into a single-category fallback.
        print('webdev: snapshot is missing HTML/React categories; keeping the existing snapshot')
        return

    dated = [row['leaderboard_publish_date'] for row in rows if row['leaderboard_publish_date']]
    publish = max(dated) if dated else None
    snapshot = {
        'source': 'LMArena WebDev (Code Arena)',
        'license': 'CC BY 4.0',
        'dataset': DATASET,
        'fetched_at': today,
        'publish_date': publish,
        'rows': rows,
    }
    write_json(OUT, snapshot, indent=1, sort_keys=True)

    meta = {}
    if os.path.exists(META):
        with open(META, encoding='utf-8') as handle:
            meta = json.load(handle)
    meta['webdev'] = today
    write_json(META, meta, indent=2)

    print(f"webdev: {len(rows)} rows, publish {publish}, categories {', '.join(sorted(categories))}")


if __name__ == '__main__':
    main()
