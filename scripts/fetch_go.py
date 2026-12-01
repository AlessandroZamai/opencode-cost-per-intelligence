#!/usr/bin/env python3
"""Fetch the public OpenCode Go model list into data/go-models.json.

Endpoint: https://opencode.ai/inference/go/v1/models (no key).
The `go.monthly_usage.go` field is the monthly allowance for the Go plan, in
dollars; `go.training` marks contributor-priced models and
`go.limited_regions` marks regional routing. The same response carries the
per-token prices used for the discount ratio.
"""

import json
import os
import sys
import urllib.request
from datetime import datetime, timezone

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, 'data')
URL = 'https://opencode.ai/inference/go/v1/models'
OUT = os.path.join(DATA, 'go-models.json')
META = os.path.join(DATA, 'fetched_at.json')
MIN_MODELS = 20


def get():
    request = urllib.request.Request(
        URL,
        headers={'accept': 'application/json', 'user-agent': 'opencode-cost-per-intelligence/1.0'},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def main():
    body = get()
    models = body.get('data') or []
    if len(models) < MIN_MODELS:
        sys.exit(f'go: only {len(models)} models returned, expected >= {MIN_MODELS} — refusing to overwrite')
    # `created` is the API process start time, not model metadata; dropping it
    # keeps the daily snapshot byte-stable unless something actually changed.
    for model in models:
        model.pop('created', None)
    with open(OUT, 'w', encoding='utf-8') as handle:
        json.dump(body, handle, ensure_ascii=False, separators=(',', ':'))

    meta = {}
    if os.path.exists(META):
        with open(META, encoding='utf-8') as handle:
            meta = json.load(handle)
    meta['go'] = datetime.now(timezone.utc).date().isoformat()
    with open(META, 'w', encoding='utf-8') as handle:
        json.dump(meta, handle, indent=2)
    allowed = sum(1 for m in models if (m.get('go') or {}).get('monthly_usage'))
    print(f'go: {len(models)} models, {allowed} with monthly allowances')


if __name__ == '__main__':
    main()
