#!/usr/bin/env python3
"""Join Artificial Analysis model scores with OpenCode Go allowances.

Inputs
  data/aa-models.json   Artificial Analysis free-tier snapshot (see fetch_aa.py)
  data/go-models.json   OpenCode Go model list (see fetch_go.py)

Outputs
  data/merged.json      rows for the site, one per scored model variant
  data/history/*.json   one snapshot per changed build
  data/history/index.json
"""

import json
import os
import re
import sys
from datetime import datetime, timezone

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, 'data')
PLAN_PRICE = 10.0
PLAN_NAME = 'Go'
# Cost per task on AA is measured with a token mix. The same mix is used to
# translate Go's per-token prices into the discount ratio.
CACHE, INPUT, OUTPUT = 0.7, 0.2, 0.1

# Go product name -> AA model base name, for models AA lists differently.
ALIASES = {
    'muse spark 1.3 contributor': 'Muse Spark 1.3',
    'muse spark 1.2 contributor': 'Muse Spark 1.2',
    'beam free': 'Beam 1.0',
    'beam contributor': 'Beam 1.0',
    'qwen3.8 flash': 'Qwen3.8-Flash-Next',
    'hy4': 'Tencent Hy4',
}

# Order matters: first match wins.
VENDOR_RULES = [
    ('OpenAI', r'^(gpt-|gpt-oss|o\d)'),
    ('Anthropic', r'^claude'),
    ('Google', r'^(gemini|gemma)'),
    ('DeepSeek', r'^deepseek'),
    ('Zhipu', r'^glm'),
    ('Alibaba', r'^qwen'),
    ('Mistral', r'^mistral'),
    ('xAI', r'^grok'),
    ('Moonshot', r'^(kimi|k2)'),
    ('IBM', r'^granite'),
    ('NVIDIA', r'^nemotron'),
    ('MiniMax', r'^minimax'),
    ('Xiaomi', r'^mimo'),
    ('Cohere', r'^command'),
    ('LiquidAI', r'^lfm'),
    ('Tencent', r'^(tencent\s*)?hy\d'),
    ('StepFun', r'^step'),
    ('Upstage', r'^solar'),
    ('Baidu', r'^ernie'),
    ('ReflectionAI', r'^(beam|reflection)'),
    ('Muse', r'^muse'),
    ('Inkling', r'^inkling'),
    ('LongCat', r'^longcat'),
]
VENDOR_EXCEPTIONS = {
    'quasar-1-2-358b': 'Other',
    'agnes-2-5-pro-theta': 'Other',
    'apodex-1-1': 'Other',
    'ling-3-1-flash-1019': 'Other',
    'north-mini-code': 'Other',
}


def norm(value):
    return re.sub(r'[^a-z0-9]+', '', (value or '').lower())


def base_name(name):
    """'GPT-6 Luna (High)' -> 'GPT-6 Luna'; leaves other parentheticals intact."""
    return re.sub(r'\s*\([^)]*\)\s*$', '', name or '').strip()


def vendor_of(name, slug):
    if slug in VENDOR_EXCEPTIONS:
        return VENDOR_EXCEPTIONS[slug]
    for vendor, pattern in VENDOR_RULES:
        if re.search(pattern, (name or '').lower()):
            return vendor
    return 'Other'


def load(path, fallback=None):
    try:
        with open(path, encoding='utf-8') as handle:
            return json.load(handle)
    except FileNotFoundError:
        if fallback is not None:
            return fallback
        raise


def blended(prices):
    cached, inp, out = prices
    return CACHE * cached + INPUT * inp + OUTPUT * out


def price_ratio(go_model, aa_model):
    """Go's actual token price over the AA list price for the same model."""
    go_cost = (go_model.get('cost') or {}).get('text') or {}
    go_in = ((go_cost.get('input') or {}).get('price'))
    go_out = ((go_cost.get('output') or {}).get('price'))
    go_cache = (((go_cost.get('input') or {}).get('cache') or {}).get('read'))
    if go_cache is None:
        go_cache = go_in
    aa_prices = aa_model.get('pricing') or {}
    aa_in = aa_prices.get('price_1m_input_tokens')
    aa_out = aa_prices.get('price_1m_output_tokens')
    aa_cache = aa_prices.get('price_1m_cache_hit_tokens')
    if aa_cache is None:
        aa_cache = aa_in
    if None in (go_in, go_out, go_cache, aa_in, aa_out, aa_cache):
        return None, None, None
    go_blend = blended((go_cache, go_in, go_out))
    aa_blend = blended((aa_cache, aa_in, aa_out))
    if aa_blend <= 0:
        return None, go_blend, aa_blend
    return go_blend / aa_blend, go_blend, aa_blend


def go_limit(model):
    usage = ((model.get('go') or {}).get('monthly_usage') or {})
    value = usage.get(PLAN_NAME.lower())
    if value is None:
        value = usage.get('go')
    return float(value) if value is not None else None


# LMArena names that differ from AA/Go beyond the effort suffix.
WEBDEV_ALIASES = {
    'beam 1.0': 'beam 1.0 501b a23b',
    'step 5': 'step 5 preview',
    'deepseek v4.1 flash 1017': 'deepseek-v4.1-flash-20261017',
    'deepseek v4.1 flash 1214': 'deepseek-v4.1-flash-20261214',
    'deepseek v4 pro 0813': 'deepseek-v4-pro',
    'tencent hy4': 'hy4',
}
EFFORTS = {'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
           'reasoning', 'non-reasoning', 'thinking'}


def paren_tags(name):
    match = re.search(r'\(([^)]*)\)\s*$', name or '')
    if not match:
        return set()
    return {part.strip().lower() for part in match.group(1).split(',') if part.strip()}


def effort_tags(name):
    return paren_tags(name) & EFFORTS


def qualifier_tags(name):
    return paren_tags(name) - EFFORTS


def arena_key(name):
    return norm(base_name(name))


def webdev_key(name):
    base = base_name(name)
    return norm(WEBDEV_ALIASES.get(base.lower(), base))


def webdev_index(rows):
    """Group arena rows by model family, then by arena model name."""
    index = {}
    for row in rows:
        if row.get('category') not in ('webdev-html', 'webdev-react', 'webdev', 'overall'):
            continue
        family = index.setdefault(arena_key(row['model_name']), {})
        family.setdefault(row['model_name'], {})[row['category']] = row
    return index


def webdev_rating(categories):
    parts = [categories[key] for key in ('webdev-html', 'webdev-react') if key in categories]
    if parts:
        return sum(part['rating'] for part in parts) / len(parts)
    for key in ('webdev', 'overall'):
        if key in categories:
            return categories[key]['rating']
    return None


def webdev_match(name, index):
    family = index.get(webdev_key(name))
    if not family:
        return None
    wanted = effort_tags(name)
    qualifiers = qualifier_tags(name)
    ranked = sorted(family.items(), key=lambda item: webdev_rating(item[1]) or 0, reverse=True)
    chosen = None
    # Keep a version qualifier (`0902`) distinct before falling back to the
    # family, so a labelled snapshot never displays another snapshot's rating.
    if qualifiers:
        chosen = next(
            ((model, cats) for model, cats in ranked if qualifier_tags(model) == qualifiers),
            None,
        )
    if chosen is None and wanted:
        chosen = next(
            ((model, cats) for model, cats in ranked if effort_tags(model) & wanted),
            None,
        )
    if chosen is None:
        chosen = ranked[0]
    model, categories = chosen
    rating = webdev_rating(categories)
    if rating is None:
        return None
    borrowed = bool(wanted) and not (wanted & effort_tags(model))
    date = next((categories[key].get('leaderboard_publish_date')
                  for key in ('webdev', 'overall', 'webdev-html', 'webdev-react')
                  if categories.get(key, {}).get('leaderboard_publish_date')), None)
    return {
        'webdev_rating': round(rating, 1),
        'webdev_model': model,
        'webdev_borrowed': borrowed,
        'webdev_html': round(categories['webdev-html']['rating'], 1) if 'webdev-html' in categories else None,
        'webdev_react': round(categories['webdev-react']['rating'], 1) if 'webdev-react' in categories else None,
        'webdev_date': date,
    }


def is_free(model):
    """Free means no positive allowance and no per-token price.

    Usage alone is not enough: a paid model can arrive with a missing or empty
    allowance while its token price is still set, and pricing that at zero
    would be worse than warning and skipping it.
    """
    usage = (model.get('go') or {}).get('monthly_usage')
    if usage:
        values = [value for value in usage.values() if value is not None]
        if any(float(value) != 0 for value in values):
            return False
    text = (model.get('cost') or {}).get('text') or {}
    prices = [(text.get('input') or {}).get('price'),
              (text.get('output') or {}).get('price')]
    return all(price == 0 for price in prices)


def dedupe_slugs(rows):
    """Keep both rows when two Go products resolve to the same AA base."""
    seen = set()
    for row in rows:
        if row['slug'] in seen:
            suffix = norm(row.get('go_model_id') or 'go')
            candidate = f"{row['slug']}-{suffix}"
            counter = 2
            while candidate in seen:
                candidate = f"{row['slug']}-{suffix}-{counter}"
                counter += 1
            print(f"build: duplicate slug {row['slug']} for {row.get('go_model') or row['name']}, "
                  f'using {candidate}')
            row['slug'] = candidate
        seen.add(row['slug'])
    return rows


def rows_for_go(go_model, aa_models):
    rows = []
    limit = go_limit(go_model)
    flags = go_model.get('go') or {}
    free = is_free(go_model)
    contributor = bool(flags.get('training'))
    for aa in aa_models:
        ratio, go_blend, aa_blend = price_ratio(go_model, aa)
        list_cost = aa['cost_per_task']
        used = list_cost
        if contributor and ratio is not None:
            used = list_cost * ratio
        row = {
            'name': aa['name'],
            'label': aa['name'],
            'slug': aa['slug'],
            'vendor': vendor_of(aa['name'], aa['slug']),
            'intelligence_index': aa['intelligence_index'],
            'aa_cost_per_task': list_cost,
            'go_model': go_model['name'],
            'go_model_id': go_model['id'],
            'go_monthly_limit': limit,
            'go_limited_regions': bool(flags.get('limited_regions')),
            'go_free': free,
            'go_contributor': contributor,
            'go_price_ratio': ratio,
            'go_blended_price': go_blend,
            'aa_blended_price': aa_blend,
            'cost_go': None,
            'cost_go_discounted': None,
            'cost_original': used,
            'output_tps': aa.get('median_output_tokens_per_second'),
            'release_date': aa.get('release_date'),
        }
        if free:
            row['slug'] = f"{aa['slug']}-go-free"
            row['name'] = aa['name']
            row['label'] = f"{base_name(aa['name'])} · Free"
            row['cost_go'] = 0.0
            row['cost_go_discounted'] = 0.0
            row['cost_original'] = 0.0
            row['go_price_ratio'] = 0.0
        elif contributor:
            row['slug'] = f"{aa['slug']}-go-contributor"
            row['label'] = f"{aa['name']} · Contributor"
        if not free and limit:
            row['cost_go'] = used * PLAN_PRICE / limit
            if contributor:
                row['cost_go_discounted'] = row['cost_go']
            elif ratio is not None and 0 < ratio <= 1:
                row['cost_go_discounted'] = row['cost_go'] * ratio
            else:
                row['cost_go_discounted'] = row['cost_go']
        rows.append(row)
    return rows


def aa_rows(aa_models):
    rows = []
    for aa in aa_models:
        rows.append({
            'name': aa['name'],
            'label': aa['name'],
            'slug': aa['slug'],
            'vendor': vendor_of(aa['name'], aa['slug']),
            'intelligence_index': aa['intelligence_index'],
            'aa_cost_per_task': aa['cost_per_task'],
            'go_model': None,
            'go_model_id': None,
            'go_monthly_limit': None,
            'go_limited_regions': None,
            'go_free': False,
            'go_contributor': False,
            'go_price_ratio': None,
            'go_blended_price': None,
            'aa_blended_price': None,
            'cost_go': None,
            'cost_go_discounted': None,
            'cost_original': aa['cost_per_task'],
            'output_tps': aa.get('median_output_tokens_per_second'),
            'release_date': aa.get('release_date'),
        })
    return rows


def fmt(value):
    return f'{value:g}' if isinstance(value, (int, float)) else 'none'


def changes_between(old_rows, new_rows):
    if not old_rows:
        return []
    old = {row['slug']: row for row in old_rows}
    new = {row['slug']: row for row in new_rows}
    changes = []
    added = len(new.keys() - old.keys())
    removed = len(old.keys() - new.keys())
    if added:
        changes.append(f'AA models added: {added}')
    if removed:
        changes.append(f'AA models removed: {removed}')
    for slug, row in new.items():
        previous = old.get(slug)
        if not previous:
            continue
        if previous.get('go_monthly_limit') != row.get('go_monthly_limit'):
            changes.append(
                f"{row['go_model']} limit: {fmt(previous.get('go_monthly_limit'))} → {fmt(row.get('go_monthly_limit'))}"
            )
        elif previous.get('cost_go') != row.get('cost_go') and row.get('go_model'):
            changes.append(f"{row['go_model']} cost changed")
    webdev = sum(
        1 for slug, row in new.items()
        if row.get('webdev_rating') != (old.get(slug) or {}).get('webdev_rating')
    )
    if webdev:
        changes.append(f'WebDev ratings updated: {webdev}')
    return changes


def write_history(merged, today):
    history = os.path.join(DATA, 'history')
    index_path = os.path.join(history, 'index.json')
    os.makedirs(history, exist_ok=True)
    entries = []
    if os.path.exists(index_path):
        entries = load(index_path).get('entries') or []
    latest = entries[-1] if entries else None
    same = False
    if latest:
        latest_path = os.path.join(history, f"{latest['date']}.json")
        if os.path.exists(latest_path):
            previous = load(latest_path)
            same = previous.get('rows') == merged['rows']
    if same:
        # Refresh the build stamp in place; keep one entry per day.
        latest_path = os.path.join(history, f"{latest['date']}.json")
        previous = load(latest_path)
        previous['build_date'] = merged['build_date']
        previous['snapshot_date'] = merged['snapshot_date']
        with open(latest_path, 'w', encoding='utf-8') as handle:
            json.dump(previous, handle, ensure_ascii=False, separators=(',', ':'))
        return False

    path = os.path.join(history, f'{today}.json')
    previous_rows = []
    old_changes = next((entry.get('changes') or [] for entry in entries if entry['date'] == today), [])
    if os.path.exists(path):
        previous_rows = load(path).get('rows') or []
    elif entries:
        previous_path = os.path.join(history, f"{entries[-1]['date']}.json")
        if os.path.exists(previous_path):
            previous_rows = load(previous_path).get('rows') or []
    with open(path, 'w', encoding='utf-8') as handle:
        json.dump(merged, handle, ensure_ascii=False, separators=(',', ':'))
    entry = {
        'date': today,
        'snapshot_date': merged['snapshot_date'],
        'build_date': merged['build_date'],
        # Same-day rebuilds must not drop changes already reported for today.
        'changes': list(dict.fromkeys(old_changes + changes_between(previous_rows, merged['rows']))),
    }
    entries = [e for e in entries if e['date'] != today] + [entry]
    entries.sort(key=lambda e: e['date'])
    with open(index_path, 'w', encoding='utf-8') as handle:
        json.dump({'entries': entries}, handle, ensure_ascii=False, indent=2)
    return True


def main():
    aa = load(os.path.join(DATA, 'aa-models.json'))
    go = load(os.path.join(DATA, 'go-models.json'))
    meta = load(os.path.join(DATA, 'fetched_at.json'), {})
    webdev = load(os.path.join(DATA, 'webdev.json'), {'rows': []})
    arena = webdev_index(webdev.get('rows') or [])

    scored = [
        m for m in aa['models']
        if m.get('intelligence_index') is not None and m.get('cost_per_task') is not None
    ]
    if len(scored) < 100:
        sys.exit(f'aa: only {len(scored)} scored models, refusing to build')

    by_base = {}
    for model in scored:
        by_base.setdefault(norm(base_name(model['name'])), []).append(model)

    # Keep every listed Go product in the loop so an unpriceable one is
    # reported by the guard below instead of disappearing silently.
    go_models = go['data']
    unmatched = []
    rows = []
    matched_slugs = set()
    for model in go_models:
        variants = by_base.get(norm(ALIASES.get(model['name'].lower()) or base_name(model['name'])))
        if not variants:
            unmatched.append(model['name'])
            continue
        # A Go model with no allowance and no free tier would produce a row we
        # cannot price; keep its AA rows instead of failing the build.
        if not go_limit(model) and not is_free(model):
            unmatched.append(model['name'])
            continue
        flags = model.get('go') or {}
        limit = go_limit(model)
        special = bool(flags.get('training')) or limit is None
        # Contributor and free variants sit beside the AA list-price row, not
        # instead of it: the same model is sold two ways and both are useful.
        if not special:
            matched_slugs.update(v['slug'] for v in variants)
        rows.extend(rows_for_go(model, variants))
    rows.extend(aa_rows([m for m in scored if m['slug'] not in matched_slugs]))
    dedupe_slugs(rows)
    for row in rows:
        match = webdev_match(row['name'], arena)
        if match:
            row.update(match)
    rows.sort(key=lambda r: (r['cost_go'] if r.get('cost_go') is not None else r['cost_original']))

    stamps = [value for value in (meta.get('aa'), meta.get('go')) if value]
    snapshot = min(stamps) if stamps else datetime.now(timezone.utc).date().isoformat()
    arena_dates = [row['webdev_date'] for row in rows if row.get('webdev_date')]
    merged = {
        'intelligence_index_version': aa.get('intelligence_index_version'),
        'plan_price': PLAN_PRICE,
        'snapshot_date': snapshot,
        'build_date': datetime.now(timezone.utc).date().isoformat(),
        'webdev_date': max(arena_dates) if arena_dates else None,
        'rows': rows,
    }
    with open(os.path.join(DATA, 'merged.json'), 'w', encoding='utf-8') as handle:
        json.dump(merged, handle, ensure_ascii=False, indent=1)
    today = datetime.now(timezone.utc).date().isoformat()
    changed = write_history(merged, today)
    go_rows = [r for r in rows if r.get('go_model')]
    scored_webdev = [r for r in rows if r.get('webdev_rating') is not None]
    go_webdev = [r for r in scored_webdev if r.get('go_model')]
    print(f"build: {len(rows)} rows ({len(go_rows)} Go, {len(rows) - len(go_rows)} AA), "
          f"{len({r['go_model'] for r in go_rows})} Go products, history {'updated' if changed else 'unchanged'}")
    print(f"build: {len(scored_webdev)} rows with a WebDev rating ({len(go_webdev)} Go), "
          f"arena {merged.get('webdev_date') or '—'}")
    if unmatched:
        print('build: Go products without an AA score: ' + ', '.join(unmatched))


if __name__ == '__main__':
    main()
