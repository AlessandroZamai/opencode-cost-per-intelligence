#!/usr/bin/env python3
"""Fail the build if the merged snapshot is not usable by the site."""

import json
import os
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.path.join(BASE, 'data', 'merged.json')
MIN_ROWS = 80
MIN_GO_ROWS = 10


def main():
    with open(PATH, encoding='utf-8') as handle:
        data = json.load(handle)
    rows = data.get('rows') or []
    if len(rows) < MIN_ROWS:
        sys.exit(f'check: only {len(rows)} rows, expected >= {MIN_ROWS}')
    slugs = [row['slug'] for row in rows]
    if len(slugs) != len(set(slugs)):
        sys.exit('check: duplicate slugs')
    go_rows = [row for row in rows if row.get('go_model')]
    if len(go_rows) < MIN_GO_ROWS:
        sys.exit(f'check: only {len(go_rows)} Go rows, expected >= {MIN_GO_ROWS}')
    for row in rows:
        for key in ('slug', 'name', 'vendor', 'intelligence_index'):
            if not row.get(key):
                sys.exit(f"check: {row.get('slug') or '?'} missing {key}")
        if row.get('cost_original') is None:
            sys.exit(f"check: {row['slug']} missing cost_original")
        if row['intelligence_index'] <= 0:
            sys.exit(f"check: {row['slug']} has a non-positive Intelligence Index")
        if row['cost_original'] < 0:
            sys.exit(f"check: {row['slug']} has a negative cost")
        if row.get('go_model') and row.get('cost_go') is None:
            sys.exit(f"check: {row['slug']} is on Go but has no cost_go")
        rating = row.get('webdev_rating')
        if rating is not None:
            # LMArena recalibrates its scale periodically; this is a join
            # sanity check, not a claim about the expected rating band.
            if not 800 <= rating <= 2600:
                sys.exit(f"check: {row['slug']} has an implausible WebDev rating {rating}")
            if not row.get('webdev_model'):
                sys.exit(f"check: {row['slug']} has a WebDev rating but no arena model")
    webdev = [row for row in rows if row.get('webdev_rating') is not None]
    if data.get('webdev_date'):
        if len(webdev) < 20:
            sys.exit(f'check: only {len(webdev)} rows joined WebDev, expected >= 20')
        if not any(row.get('go_model') for row in webdev):
            sys.exit('check: no Go row has a WebDev rating')
    print(f"check: {len(rows)} rows, {len(go_rows)} Go, {len({r['go_model'] for r in go_rows})} Go products, "
          f"{len(webdev)} WebDev-rated")


if __name__ == '__main__':
    main()
