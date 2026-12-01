#!/usr/bin/env python3
"""Fetch Artificial Analysis language models into data/aa-models.json.

Endpoint: GET https://artificialanalysis.ai/api/v2/language/models/free?page=N
Header:   x-api-key: $AA_API_KEY  (free tier)

The free tier exposes the Intelligence Index and cost per task, which is all
the site needs. Without AA_API_KEY the existing snapshot is kept: the build
still refreshes Go allowances and token prices.
"""

import json
import os
import sys
import urllib.request
from datetime import datetime, timezone

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, 'data')
URL = 'https://artificialanalysis.ai/api/v2/language/models/free'
OUT = os.path.join(DATA, 'aa-models.json')
META = os.path.join(DATA, 'fetched_at.json')
MIN_SCORED = 100


def get(page, key):
    request = urllib.request.Request(
        f'{URL}?page={page}',
        headers={'x-api-key': key, 'accept': 'application/json'},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def main():
    key = os.environ.get('AA_API_KEY')
    if not key:
        print('aa: AA_API_KEY not set — keeping the existing snapshot')
        return

    models, version, page = [], None, 1
    while True:
        body = get(page, key)
        version = version or body.get('intelligence_index_version')
        for model in body.get('data') or []:
            cost = (model.get('artificial_analysis_intelligence_index_cost') or {}).get('cost_per_task') or {}
            models.append({
                'name': model['name'],
                'slug': model['slug'],
                'intelligence_index': (model.get('evaluations') or {}).get(
                    'artificial_analysis_intelligence_index'),
                'cost_per_task': cost.get('total_cost'),
                'pricing': model.get('pricing'),
                'median_output_tokens_per_second': (model.get('performance') or {}).get(
                    'median_output_tokens_per_second'),
                'release_date': model.get('release_date'),
            })
        pagination = body.get('pagination') or {}
        if not pagination.get('has_more'):
            break
        page += 1
        if page > 20:
            sys.exit('aa: pagination did not terminate')

    models.sort(key=lambda model: model['slug'])
    scored = [m for m in models if m['intelligence_index'] is not None and m['cost_per_task'] is not None]
    if len({m['slug'] for m in models}) != len(models):
        sys.exit('aa: duplicate slugs in response')
    if version is None:
        sys.exit('aa: intelligence_index_version missing')
    if len(scored) < MIN_SCORED:
        sys.exit(f'aa: only {len(scored)} scored models, expected >= {MIN_SCORED} — refusing to overwrite')

    with open(OUT, 'w', encoding='utf-8') as handle:
        json.dump({'intelligence_index_version': version, 'models': models}, handle,
                  ensure_ascii=False, indent=1)

    meta = {}
    if os.path.exists(META):
        with open(META, encoding='utf-8') as handle:
            meta = json.load(handle)
    meta['aa'] = datetime.now(timezone.utc).date().isoformat()
    with open(META, 'w', encoding='utf-8') as handle:
        json.dump(meta, handle, indent=2)
    print(f'aa: {len(models)} models, {len(scored)} scored, II v{version}')


if __name__ == '__main__':
    main()
