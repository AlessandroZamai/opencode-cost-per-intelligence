/* OpenCode Go × Artificial Analysis — cost per intelligence.
   Vanilla JS, no chart library: one SVG scatter, one table, one snapshot slider. */

const NS = 'http://www.w3.org/2000/svg';
const PLAN_PRICE = 10;
const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

/* Vendor palette. Muted on purpose: the chart is about position, not color. */
const PALETTE = {
  OpenAI: '#6ec6ae', Anthropic: '#d0916f', Google: '#7e9cd8', DeepSeek: '#a982d6',
  Zhipu: '#c779be', Alibaba: '#d47a97', Mistral: '#c8ab74', xAI: '#6fa8cc',
  Moonshot: '#79c98d', IBM: '#8585d8', NVIDIA: '#9ccc72', MiniMax: '#b379cf',
  Xiaomi: '#d07b72', Cohere: '#63c6c1', LiquidAI: '#cd6fae', Tencent: '#9879d3',
  StepFun: '#73c976', Upstage: '#aac372', Baidu: '#c9c26b', ReflectionAI: '#d3cd6a',
  Muse: '#d1748a', Inkling: '#6fbac9', LongCat: '#a2a2a2', Other: '#8d939c'
};

const state = {
  filter: 'go',
  effort: 'all',
  score: 'ii',
  price: 'go',
  discount: true,
  labels: true,
  selected: null,
  search: '',
  sortKey: 'cost',
  sortAsc: true,
  hiddenVendors: new Set(),
  hiddenModels: new Set()
};

let data = null;
let latest = null;
let historyEntries = [];
let historyIndex = -1;
let historyToken = 0;

const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat('en-US');

/* ---------- formatting ---------- */

function trimZeros(text) {
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

function money(value) {
  if (value == null || !isFinite(value)) return '—';
  if (value === 0) return '$0';
  if (value >= 100) return '$' + value.toFixed(0);
  if (value >= 10) return '$' + value.toFixed(1);
  if (value >= 1) return '$' + trimZeros(value.toFixed(2));
  if (value >= 0.01) return '$' + trimZeros(value.toFixed(3));
  if (value >= 0.001) return '$' + trimZeros(value.toFixed(4));
  return '$' + trimZeros(value.toPrecision(2));
}

function axisMoney(value) {
  if (value >= 1) return '$' + +value.toPrecision(2);
  return '$' + +value.toPrecision(1);
}

function num(value, digits = 1) {
  return value == null || !isFinite(value) ? '—' : value.toFixed(digits);
}

function int(value) {
  return value == null || !isFinite(value) ? '—' : nf.format(Math.round(value));
}

function shortName(name) {
  const text = String(name || '')
    .replace(/\s*·\s*Contributor\s*$/i, '')
    .replace(/\s+Contributor\s*$/i, '');
  const contributor = /contributor/i.test(name || '') ? ' ·Contrib' : '';
  const match = /^(.*?)\s*\(([^)]*)\)/.exec(text);
  if (!match) return text + contributor;
  const tag = match[2].split(',')[0].trim();
  return /^(low|medium|high|xhigh|max|non-reasoning)$/i.test(tag)
    ? `${match[1].trim()} ·${tag}${contributor}`
    : text;
}

function vendorColor(vendor) {
  return PALETTE[vendor] || PALETTE.Other;
}

/* ---------- effort variants ---------- */

/* Effort variants share a base name and differ only by a trailing tag:
   "GPT-6 Luna (High)" is a separate AA measurement of GPT-6 Luna. */
const EFFORT_RANK = {
  none: 0, 'non-reasoning': 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6,
  reasoning: -1, thinking: -1
};

function effortOf(name) {
  const match = /\(([^)]*)\)\s*$/.exec(String(name || ''));
  if (!match) return null;
  const tag = match[1].split(',')[0].trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(EFFORT_RANK, tag) ? tag : null;
}

function effortFamily(name) {
  const text = String(name || '');
  return effortOf(text) ? text.replace(/\s*\([^)]*\)\s*$/, '').trim() : text;
}

function keepHighestEffort(rows) {
  // Highest is judged per family inside the current view, so each lens keeps
  // its own best variant. Untagged models are not variants and always stay.
  const best = new Map();
  for (const row of rows) {
    const effort = effortOf(row.name);
    if (!effort) continue;
    const family = effortFamily(row.name);
    const rank = EFFORT_RANK[effort];
    if (!best.has(family) || rank > best.get(family)) best.set(family, rank);
  }
  return rows.filter((row) => {
    const effort = effortOf(row.name);
    return !effort || EFFORT_RANK[effort] === best.get(effortFamily(row.name));
  });
}

/* ---------- data access ---------- */

function discountAvailable() {
  return !!(data && data.rows.some(
    (row) => row.cost_go != null && row.cost_go_discounted != null
      && row.cost_go_discounted < row.cost_go - 1e-12
  ));
}

function discountOn() {
  return state.discount && state.price === 'go' && discountAvailable();
}

function costOf(row) {
  if (state.price === 'original') return row.cost_original;
  if (row.cost_go == null) return row.cost_original;
  return discountOn() && row.cost_go_discounted != null ? row.cost_go_discounted : row.cost_go;
}

function scoreOf(row) {
  return state.score === 'webdev' ? row.webdev_rating : row.intelligence_index;
}

function hasWebdev() {
  return !!(data && data.rows.some((row) => Number.isFinite(row.webdev_rating)));
}

function tasksFor(row) {
  const cost = costOf(row);
  if (cost === 0) return Infinity;
  return cost > 0 && isFinite(cost) ? PLAN_PRICE / cost : null;
}

function capacityText(value) {
  if (value === Infinity) return '∞';
  if (value == null || !isFinite(value)) return '—';
  if (value < 1) return '<1';
  return int(value);
}

function sourceRows() {
  if (!data) return [];
  let rows = state.score === 'webdev'
    ? data.rows.filter((row) => Number.isFinite(row.webdev_rating))
    : data.rows.slice();
  if (state.filter === 'go') rows = rows.filter((row) => row.go_model);
  else if (state.filter === 'aa') rows = rows.filter((row) => !row.go_model);
  if (state.price === 'original' && state.filter === 'all') {
    rows = rows.filter((row) => !row.go_free);
  }
  if (state.effort === 'highest') rows = keepHighestEffort(rows);
  else if (state.effort !== 'all') {
    rows = rows.filter((row) => effortOf(row.name) === state.effort);
  }
  return rows;
}

function visibleRows() {
  return sourceRows().filter(
    (row) => !state.hiddenModels.has(row.slug) && !state.hiddenVendors.has(row.vendor)
  );
}

function tableRows() {
  const rows = visibleRows();
  const query = state.search.trim().toLowerCase();
  if (!query) return rows;
  return rows.filter((row) =>
    row.name.toLowerCase().includes(query)
    || row.slug.toLowerCase().includes(query)
    || row.vendor.toLowerCase().includes(query)
    || (row.go_model || '').toLowerCase().includes(query)
  );
}

function pareto(rows) {
  const sorted = rows
    // A borrowed rating is the family's measurement, not this effort
    // variant's; keep it off the frontier or the cheapest low-effort row
    // would inherit the best variant's score.
    .filter((row) => !(state.score === 'webdev' && row.webdev_borrowed))
    .filter((row) => isFinite(costOf(row)) && costOf(row) >= 0 && isFinite(scoreOf(row)))
    .sort((a, b) => costOf(a) - costOf(b) || scoreOf(b) - scoreOf(a));
  const frontier = [];
  let best = -Infinity;
  for (const row of sorted) {
    if (scoreOf(row) > best) {
      frontier.push(row);
      best = scoreOf(row);
    }
  }
  return frontier;
}

/* ---------- badges and stats ---------- */

function updateMeta() {
  $('iiVersion').textContent = data.intelligence_index_version ?? '—';
  $('snapshotDate').textContent = data.snapshot_date || '—';
  $('buildDate').textContent = data.build_date || '—';
  const badge = $('webdevBadge');
  badge.hidden = !data.webdev_date;
  if (data.webdev_date) $('webdevDate').textContent = data.webdev_date;
}

function updateStats() {
  const webdev = state.score === 'webdev';
  // The stat cards describe the lens that is on screen, so they match the
  // dots and table rows beside them.
  const rows = webdev ? data.rows.filter((row) => isFinite(row.webdev_rating)) : data.rows;
  $('statModels').textContent = rows.length;
  $('statGo').textContent = new Set(rows.filter((row) => row.go_model).map((row) => row.go_model)).size;
  const paid = rows
    .filter((row) => row.go_model && isFinite(costOf(row)) && costOf(row) > 0)
    .sort((a, b) => costOf(a) - costOf(b));
  const cheapest = paid[0];
  $('statCheap').textContent = cheapest ? money(costOf(cheapest)) : '—';
  $('statSmartLabel').textContent = webdev ? 'Best front-end on Go' : 'Smartest on Go';
  if (webdev) {
    const rated = rows.filter((row) => row.go_model && isFinite(row.webdev_rating));
    const measured = rated.filter((row) => !row.webdev_borrowed);
    const best = (measured.length ? measured : rated)
      .slice().sort((a, b) => b.webdev_rating - a.webdev_rating)[0];
    $('statSmart').textContent = best ? num(best.webdev_rating) : '—';
    $('statSmart').title = best
      ? `${best.name} · ${best.webdev_model}${best.webdev_borrowed ? ' · family proxy' : ''}`
      : '';
  } else {
    const smartest = rows.filter((row) => row.go_model)
      .slice().sort((a, b) => b.intelligence_index - a.intelligence_index)[0];
    $('statSmart').textContent = smartest ? smartest.intelligence_index.toFixed(1) : '—';
    $('statSmart').title = '';
  }
}

/* ---------- controls ---------- */

function setSwitch(sw, index) {
  sw.dataset.index = String(index);
  sw.querySelectorAll('[data-price], [data-filter], [data-discount], [data-score]').forEach((button, i) => {
    const on = i === index;
    button.classList.toggle('is-on', on);
    button.setAttribute('aria-pressed', String(on));
  });
}

function syncScore() {
  const available = hasWebdev();
  if (!available && state.score === 'webdev') {
    state.score = 'ii';
    if (state.sortKey === 'webdev') {
      state.sortKey = 'point';
      state.sortAsc = true;
    }
  }
  const sw = $('scoreSwitch');
  sw.hidden = !available;
  sw.querySelectorAll('[data-score]').forEach((button) => {
    button.disabled = !available;
  });
  setSwitch(sw, state.score === 'webdev' ? 1 : 0);

  const webdev = state.score === 'webdev';
  document.body.classList.toggle('score-webdev', webdev);
  $('chartTitle').textContent = webdev
    ? 'Front-end rating vs. cost per task'
    : 'Intelligence vs. cost per task';
  $('tableTitle').textContent = webdev ? 'Front-end models' : 'Models by cost per task';
  $('chart').setAttribute('aria-label', webdev
    ? 'Scatter plot of LMArena WebDev rating against cost per task'
    : 'Scatter plot of model intelligence against cost per task');
  $('table').setAttribute('aria-label', webdev
    ? 'Front-end models by WebDev rating and cost per task'
    : 'Models by cost per task');
  const point = $('pointHeader');
  point.dataset.sort = webdev ? 'webdev' : 'point';
  point.textContent = webdev ? 'WebDev' : '$ / point';
  point.title = webdev
    ? 'LMArena WebDev (Code Arena) rating; HTML and React averaged. * = family proxy for an unmeasured effort'
    : 'Cost per Intelligence Index point';
  $('chartHint').textContent = webdev
    ? 'Dot color = vendor · dot size = output speed · hollow dot = family proxy · click a dot to pin it'
    : 'Dot color = vendor · dot size = output speed · click a dot to pin it';
}

function syncControls() {
  setSwitch($('priceSwitch'), state.price === 'go' ? 0 : 1);
  setSwitch($('filterSwitch'), { all: 0, go: 1, aa: 2 }[state.filter]);
  $('effortSelect').value = state.effort;
  const discountSwitch = $('discountSwitch');
  const reason = state.price === 'original'
    ? 'Discount applies to Go price only'
    : state.filter === 'aa'
      ? 'AA provider models have no Go discount'
      : !discountAvailable()
        ? 'No Go discount in this snapshot'
        : 'Discount scales Go price by its token price relative to AA list prices';
  const disabled = state.price !== 'go' || state.filter === 'aa' || !discountAvailable();
  discountSwitch.classList.toggle('is-disabled', disabled);
  discountSwitch.title = reason;
  setSwitch(discountSwitch, state.discount ? 0 : 1);
  discountSwitch.querySelectorAll('[data-discount]').forEach((button) => {
    button.disabled = disabled;
    button.title = reason;
  });
  $('labelsToggle').checked = state.labels;
  $('costHeader').textContent = state.price === 'go' ? 'Cost / task' : 'AA cost / task';
}

function renderVendorChips() {
  const counts = new Map();
  for (const row of sourceRows()) counts.set(row.vendor, (counts.get(row.vendor) || 0) + 1);
  const vendors = [...counts.keys()].sort((a, b) => a.localeCompare(b));
  const host = $('vendorChips');
  host.replaceChildren();
  for (const vendor of vendors) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.dataset.vendor = vendor;
    button.title = `Show or hide ${vendor}`;
    button.setAttribute('aria-pressed', String(!state.hiddenVendors.has(vendor)));
    const dot = document.createElement('span');
    dot.className = 'chip-dot';
    dot.style.background = vendorColor(vendor);
    button.append(dot, document.createTextNode(vendor));
    if (state.hiddenVendors.has(vendor)) button.classList.add('is-off');
    button.addEventListener('click', () => {
      if (state.hiddenVendors.has(vendor)) state.hiddenVendors.delete(vendor);
      else state.hiddenVendors.add(vendor);
      button.classList.toggle('is-off', state.hiddenVendors.has(vendor));
      button.setAttribute('aria-pressed', String(!state.hiddenVendors.has(vendor)));
      renderChart();
      drawTable();
    });
    host.append(button);
  }
}

/* ---------- chart ---------- */

const MEASURE = document.createElement('canvas').getContext('2d');
const LABEL_FONT = `500 10px ${MONO}`;

function svgEl(tag, attrs = {}, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (parent) parent.append(node);
  return node;
}

function textWidth(text) {
  MEASURE.font = LABEL_FONT;
  return MEASURE.measureText(text).width;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function chartBounds() {
  const view = sourceRows();
  const all = data.rows.map(costOf).filter((v) => v > 0 && isFinite(v));
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const paidLo = Math.pow(10, Math.floor(Math.log10(lo)));
  // Use the score/filter view, not the visible rows: toggling a vendor chip
  // or hiding a model must not add or remove the free decade and shift every
  // dot sideways.
  const hasFree = view.some((row) => costOf(row) === 0);
  const xLo = hasFree ? paidLo / 10 : paidLo;
  // Front-end ratings cluster in a narrow band; scale to the score/filter view
  // so the plot stays readable without jumping when a chip is toggled.
  const source = state.score === 'webdev'
    ? view.filter((row) => isFinite(row.webdev_rating))
    : data.rows;
  const values = source
    .map((row) => (state.score === 'webdev' ? row.webdev_rating : row.intelligence_index))
    .filter(isFinite);
  let yLo = 0;
  let yHi = 10;
  let yStep = 10;
  if (state.score === 'webdev') {
    yLo = Math.max(0, Math.floor((Math.min(...values) - 30) / 100) * 100);
    yHi = Math.ceil((Math.max(...values) + 30) / 100) * 100;
    yStep = yHi - yLo >= 400 ? 100 : 50;
  } else {
    yHi = Math.ceil((Math.max(...values) + 4) / 10) * 10;
  }
  return {
    xLo,
    paidLo,
    hasFree,
    freeX: hasFree ? xLo * Math.sqrt(10) : null,
    xHi: Math.pow(10, Math.ceil(Math.log10(hi))),
    yLo,
    yHi,
    yStep
  };
}

function drawChart() {
  const wrap = $('chartWrap');
  const svg = $('chart');
  const rows = visibleRows();
  const W = Math.max(320, wrap.clientWidth);
  const H = Math.max(300, wrap.clientHeight);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', String(W));
  svg.setAttribute('height', String(H));
  while (svg.firstChild) svg.removeChild(svg.firstChild);

  $('chartEmpty').hidden = rows.length > 0;
  $('chartEmpty').textContent = state.score === 'webdev'
    ? 'No front-end ratings match this view'
    : 'No models match this view';
  if (!rows.length) return;

  const bounds = chartBounds();
  const pad = { top: 18, right: 18, bottom: 42, left: 46 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const logLo = Math.log10(bounds.xLo);
  const logHi = Math.log10(bounds.xHi);
  const px = (value) => {
    if (value === 0) return pad.left + ((Math.log10(bounds.freeX) - logLo) / (logHi - logLo)) * plotW;
    return pad.left + ((Math.log10(value) - logLo) / (logHi - logLo)) * plotW;
  };
  const py = (value) => pad.top + plotH
    - ((value - bounds.yLo) / (bounds.yHi - bounds.yLo)) * plotH;
  const baseline = pad.top + plotH;

  const tips = svgEl('g', {}, svg);

  /* grid + y ticks */
  for (let tick = bounds.yLo; tick <= bounds.yHi + 0.01; tick += bounds.yStep) {
    const y = py(tick);
    svgEl('line', {
      x1: pad.left, x2: W - pad.right, y1: y, y2: y, class: tick === 0 ? 'axis' : 'grid'
    }, svg);
    const label = svgEl('text', {
      x: pad.left - 10, y: y + 3.5, 'text-anchor': 'end', class: 'tick'
    }, svg);
    label.textContent = String(tick);
  }

  /* x ticks */
  for (let decade = Math.round(logLo); decade <= Math.round(logHi); decade += 1) {
    const value = Math.pow(10, decade);
    if (value === bounds.xLo && bounds.hasFree) continue;
    const x = px(value);
    if (x < pad.left - 1 || x > W - pad.right + 1) continue;
    svgEl('line', {
      x1: x, x2: x, y1: pad.top, y2: baseline, class: 'grid'
    }, svg);
    const label = svgEl('text', {
      x, y: baseline + 18, 'text-anchor': 'middle', class: 'tick'
    }, svg);
    label.textContent = axisMoney(value);
  }

  /* free lane */
  if (bounds.hasFree) {
    const payX = px(bounds.paidLo);
    const freeX = px(0);
    svgEl('line', {
      x1: payX, x2: payX, y1: pad.top, y2: baseline, class: 'free-rule'
    }, svg);
    const free = svgEl('text', {
      x: freeX, y: pad.top + 14, 'text-anchor': 'middle', class: 'free-label'
    }, svg);
    free.textContent = 'FREE';
  }

  const xTitle = svgEl('text', {
    x: W - pad.right, y: baseline + 36, 'text-anchor': 'end', class: 'axis-title'
  }, svg);
  xTitle.textContent = `COST / TASK ($) · ${state.price === 'go' ? 'GO' : 'ORIGINAL'}`;
  const yTitle = svgEl('text', {
    x: pad.left, y: pad.top - 6, class: 'axis-title'
  }, svg);
  yTitle.textContent = state.score === 'webdev' ? 'WEBDEV ARENA RATING' : 'INTELLIGENCE INDEX';

  /* frontier */
  const frontier = pareto(rows);
  const paidFrontier = frontier.filter((row) => costOf(row) > 0);
  if (paidFrontier.length > 1) {
    let path = `M ${px(costOf(paidFrontier[0]))} ${py(scoreOf(paidFrontier[0]))}`;
    for (let i = 1; i < paidFrontier.length; i += 1) {
      const row = paidFrontier[i];
      path += ` H ${px(costOf(row))} V ${py(scoreOf(row))}`;
    }
    svgEl('path', { d: path, class: 'frontier', fill: 'none' }, svg);
  }

  /* dots */
  const dotLayer = svgEl('g', {}, svg);
  const dots = [];
  for (const row of rows) {
    const cx = px(costOf(row));
    const cy = py(scoreOf(row));
    const speed = row.output_tps || 60;
    const radius = 3.2 + Math.min(3.6, Math.max(0, (speed - 30) / 110));
    const proxy = state.score === 'webdev' && row.webdev_borrowed;
    const attrs = {
      cx, cy, r: radius,
      fill: proxy ? 'none' : vendorColor(row.vendor),
      class: 'dot' + (proxy ? ' is-proxy' : '') + (row.slug === state.selected ? ' is-selected' : '')
    };
    if (proxy) {
      attrs.stroke = vendorColor(row.vendor);
      attrs['stroke-width'] = 1.4;
    }
    const dot = svgEl('circle', attrs, dotLayer);
    dot.dataset.slug = row.slug;
    dot.addEventListener('pointerenter', (event) => showTooltip(row, event));
    dot.addEventListener('pointermove', (event) => moveTooltip(event));
    dot.addEventListener('pointerleave', hideTooltip);
    dot.addEventListener('click', (event) => {
      event.stopPropagation();
      select(row.slug, 'chart');
    });
    dots.push({ row, x: cx, y: cy, r: radius });
  }

  svg.onclick = () => {
    if (state.selected) select(state.selected, 'chart');
  };

  /* labels */
  if (state.labels) drawLabels(svg, rows, dots, bounds, pad, plotW, plotH, W, H);
  if (state.selected) {
    const hit = dots.find((dot) => dot.row.slug === state.selected);
    if (hit) {
      svgEl('circle', {
        cx: hit.x, cy: hit.y, r: hit.r + 4, class: 'selected-ring'
      }, svg);
    }
  }
}

function labelPriority(rows) {
  const out = [];
  const seen = new Set();
  const add = (row) => {
    if (row && !seen.has(row.slug)) {
      seen.add(row.slug);
      out.push(row);
    }
  };
  add(rows.find((row) => row.slug === state.selected));
  add(rows.filter((row) => row.go_free)[0]);
  const paid = rows.filter((row) => costOf(row) > 0 && isFinite(costOf(row)));
  add(paid.slice().sort((a, b) => costOf(a) / scoreOf(a) - costOf(b) / scoreOf(b))[0]);
  add(rows.slice().sort((a, b) => scoreOf(b) - scoreOf(a))[0]);
  add(paid.slice().sort((a, b) => costOf(a) - costOf(b))[0]);
  add(paid.slice().sort((a, b) => costOf(b) - costOf(a))[0]);
  const frontier = pareto(rows);
  const step = Math.max(1, Math.ceil(frontier.length / 6));
  for (let i = 0; i < frontier.length; i += step) add(frontier[i]);
  add(frontier[frontier.length - 1]);
  // Vendor leaders and the overall top of the scale fill the upper band.
  const leaders = new Map();
  for (const row of rows) {
    const current = leaders.get(row.vendor);
    if (!current || scoreOf(row) > scoreOf(current)) leaders.set(row.vendor, row);
  }
  [...leaders.values()]
    .sort((a, b) => scoreOf(b) - scoreOf(a))
    .slice(0, 6)
    .forEach(add);
  rows.slice().sort((a, b) => scoreOf(b) - scoreOf(a))
    .slice(0, 8)
    .forEach(add);
  return out;
}

function drawLabels(svg, rows, dots, bounds, pad, plotW, plotH, W, H) {
  const area = { left: pad.left + 2, right: W - pad.right - 2, top: pad.top + 2, bottom: pad.top + plotH - 2 };
  const placed = [];
  const labeled = new Set();
  let cands = labelPriority(rows);
  if (W < 600) {
    // One label per model family on a phone; four effort variants of the same
    // name would cover the plot.
    const families = new Set();
    cands = cands.filter((row) => {
      const family = row.name.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s*·.*$/, '');
      if (families.has(family)) return false;
      families.add(family);
      return true;
    });
  }
  MEASURE.font = LABEL_FONT;
  const limit = W < 600 ? 6 : 18;
  const secondPass = W < 600 ? 5 : 12;
  const maxTextWidth = W < 600 ? (area.right - area.left) * 0.46 : Infinity;

  const attempt = (row, allowDotHits) => {
    if (labeled.has(row.slug)) return false;
    const dot = dots.find((item) => item.row.slug === row.slug);
    if (!dot) return false;
    let text = shortName(row.label || row.name);
    while (text.length > 4 && textWidth(text) > maxTextWidth) {
      text = `${text.slice(0, -2).trimEnd()}…`;
    }
    const width = textWidth(text) + 10;
    const height = 15;
    const offset = dot.r + 5;
    const wide = offset + 9;
    const options = [
      [offset, -height / 2], [-offset - width, -height / 2],
      [-width / 2, -offset - height], [-width / 2, offset],
      [offset, -offset - height], [-offset - width, -offset - height],
      [offset, offset], [-offset - width, offset],
      [wide, -height / 2 - 10], [-wide - width, -height / 2 - 10],
      [wide, -height / 2 + 10], [-wide - width, -height / 2 + 10]
    ];
    for (const [dx, dy] of options) {
      const candidate = { x: dot.x + dx, y: dot.y + dy, w: width, h: height };
      if (candidate.x < area.left || candidate.x + candidate.w > area.right) continue;
      if (candidate.y < area.top || candidate.y + candidate.h > area.bottom) continue;
      const hitsLabel = placed.some((other) =>
        candidate.x < other.x + other.w + 3 && candidate.x + candidate.w + 3 > other.x
        && candidate.y < other.y + other.h + 2 && candidate.y + candidate.h + 2 > other.y);
      if (hitsLabel) continue;
      const hitsDot = !allowDotHits && dots.some((other) =>
        other.row.slug !== row.slug
        && candidate.x < other.x + other.r + 2 && candidate.x + candidate.w + 2 > other.x
        && candidate.y < other.y + other.r + 2 && candidate.y + candidate.h + 2 > other.y);
      if (hitsDot) continue;
      placed.push(candidate);
      labeled.add(row.slug);
      const group = svgEl('g', {}, svg);
      svgEl('rect', {
        x: candidate.x, y: candidate.y, width: candidate.w, height: candidate.h, rx: 3, class: 'label-box'
      }, group);
      const label = svgEl('text', {
        x: candidate.x + 5, y: candidate.y + candidate.h / 2 + 3.5, class: 'label-text'
      }, group);
      label.textContent = text;
      return true;
    }
    return false;
  };

  for (const row of cands) {
    if (placed.length >= limit) break;
    attempt(row, false);
  }
  // Crowded views get a second pass: labels may sit over a dot, never over
  // another label. Two or three extra names beat a chart with no names.
  if (placed.length < secondPass) {
    for (const row of cands) {
      if (placed.length >= secondPass) break;
      attempt(row, true);
    }
  }
}

/* ---------- tooltip ---------- */

function showTooltip(row, event) {
  const tooltip = $('tooltip');
  tooltip.replaceChildren();
  const title = document.createElement('strong');
  title.textContent = row.name;
  const vendor = document.createElement('span');
  vendor.className = 'tooltip-vendor';
  vendor.textContent = row.vendor;
  tooltip.append(title, vendor);
  const costLine = [
    state.price === 'go' && row.cost_go != null ? 'Go cost / task' : 'AA cost / task',
    money(costOf(row))
  ];
  let lines;
  if (state.score === 'webdev') {
    lines = [['WebDev rating', num(row.webdev_rating) + (row.webdev_borrowed ? '*' : '')]];
    if (row.webdev_model) {
      lines.push([
        'Arena row',
        row.webdev_model + (row.webdev_borrowed ? ' · family proxy' : '')
      ]);
    }
    if (row.webdev_html != null || row.webdev_react != null) {
      lines.push([
        'HTML / React',
        `${row.webdev_html == null ? '—' : num(row.webdev_html)} / ${row.webdev_react == null ? '—' : num(row.webdev_react)}`
      ]);
    }
    lines.push(['Intelligence', num(row.intelligence_index)], costLine);
  } else {
    lines = [
      ['Intelligence', num(row.intelligence_index)],
      costLine,
      ['$ / point', money(costOf(row) / row.intelligence_index)]
    ];
  }
  if (row.go_model) {
    lines.push(['Go allowance', row.go_monthly_limit ? `$${int(row.go_monthly_limit)} / mo` : 'free tier']);
    if (row.go_limited_regions) lines.push(['Regions', 'limited']);
  }
  const tasks = tasksFor(row);
  lines.push(['Tasks per $10', capacityText(tasks)]);
  for (const [key, value] of lines) {
    const line = document.createElement('span');
    line.className = 'tooltip-line';
    const left = document.createElement('i');
    left.textContent = key;
    const right = document.createElement('b');
    right.textContent = value;
    line.append(left, right);
    tooltip.append(line);
  }
  tooltip.hidden = false;
  moveTooltip(event);
}

function moveTooltip(event) {
  const tooltip = $('tooltip');
  const wrap = $('chartWrap').getBoundingClientRect();
  const x = event.clientX - wrap.left;
  const y = event.clientY - wrap.top;
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  const left = x + 14 + width > wrap.width ? x - width - 14 : x + 14;
  const top = Math.min(Math.max(6, y - height / 2), wrap.height - height - 6);
  tooltip.style.transform = `translate(${Math.max(4, left)}px, ${top}px)`;
}

function hideTooltip() {
  $('tooltip').hidden = true;
}

/* ---------- table ---------- */

function sortValue(row, key) {
  switch (key) {
    case 'name': return row.name.toLowerCase();
    case 'vendor': return row.vendor.toLowerCase();
    case 'ii': return row.intelligence_index;
    case 'webdev': return row.webdev_rating;
    case 'point': return costOf(row) / row.intelligence_index;
    case 'tasks': return tasksFor(row) ?? -1;
    default: return costOf(row);
  }
}

function sortedRows() {
  const rows = tableRows();
  const key = state.sortKey;
  rows.sort((a, b) => {
    const av = sortValue(a, key);
    const bv = sortValue(b, key);
    if (av === bv) return scoreOf(b) - scoreOf(a);
    return (av < bv ? -1 : 1) * (state.sortAsc ? 1 : -1);
  });
  return rows;
}

function tag(text, className, title) {
  const span = document.createElement('span');
  span.className = `tag ${className || ''}`.trim();
  span.textContent = text;
  if (title) span.title = title;
  return span;
}

function drawTable() {
  const body = $('table').querySelector('tbody');
  body.replaceChildren();
  const rows = sortedRows();
  const shown = rows.length;
  const total = sourceRows().length;
  const frontierSlugs = new Set(pareto(visibleRows()).map((row) => row.slug));
  $('searchCount').textContent = state.search
    ? `${shown} of ${total}`
    : (state.hiddenModels.size || state.hiddenVendors.size ? `${shown} of ${total}` : '');

  rows.forEach((row, index) => {
    const tr = document.createElement('tr');
    tr.dataset.slug = row.slug;
    if (row.slug === state.selected) tr.classList.add('is-selected');
    if (frontierSlugs.has(row.slug)) tr.classList.add('is-frontier');

    const rank = document.createElement('td');
    rank.className = 'num rank';
    rank.textContent = String(index + 1);
    if (frontierSlugs.has(row.slug)) {
      const mark = document.createElement('span');
      mark.className = 'frontier-mark';
      mark.textContent = '◆';
      mark.setAttribute('aria-hidden', 'true');
      mark.title = 'Pareto frontier';
      const spoken = document.createElement('span');
      spoken.className = 'sr-only';
      spoken.textContent = ' Pareto frontier';
      rank.append(' ', mark, spoken);
    }

    const name = document.createElement('td');
    name.className = 'model';
    name.title = row.name;
    const dot = document.createElement('span');
    dot.className = 'row-dot';
    dot.style.background = vendorColor(row.vendor);
    name.append(dot);
    const label = document.createElement('span');
    label.textContent = row.name;
    name.append(label);
    if (row.go_model) {
      name.append(tag(row.go_free ? 'Free' : row.go_contributor ? 'Contrib' : 'Go', 'tag-go',
        row.go_free ? 'Free tier on Go' : `Allowance $${int(row.go_monthly_limit)} / mo`));
    }
    if (row.go_limited_regions) name.append(tag('Limited regions', 'tag-quiet'));

    const vendor = document.createElement('td');
    vendor.className = 'vendor';
    vendor.textContent = row.vendor;

    const ii = document.createElement('td');
    ii.className = 'num';
    ii.textContent = num(row.intelligence_index);

    const cost = document.createElement('td');
    cost.className = 'num cost';
    cost.textContent = money(costOf(row));
    if (row.slug === state.selected) cost.classList.add('is-selected');

    const point = document.createElement('td');
    point.className = 'num';
    if (state.score === 'webdev') {
      point.textContent = num(row.webdev_rating) + (row.webdev_borrowed ? '*' : '');
      point.title = row.webdev_borrowed
        ? `${row.webdev_model} · family proxy (arena has no row for this effort)`
        : row.webdev_model || '';
    } else {
      point.textContent = money(costOf(row) / row.intelligence_index);
    }

    const tasks = document.createElement('td');
    tasks.className = 'num';
    const capacity = tasksFor(row);
    tasks.textContent = capacityText(capacity);

    const hide = document.createElement('td');
    hide.className = 'hide-col';
    const hideButton = document.createElement('button');
    hideButton.type = 'button';
    hideButton.className = 'hide-button';
    hideButton.textContent = '×';
    hideButton.title = 'Hide this model';
    hideButton.setAttribute('aria-label', `Hide ${row.name}`);
    hideButton.addEventListener('click', (event) => {
      event.stopPropagation();
      const nextRow = tr.nextElementSibling || tr.previousElementSibling;
      const focusSlug = nextRow ? nextRow.dataset.slug : null;
      state.hiddenModels.add(row.slug);
      if (state.selected === row.slug) state.selected = null;
      renderChart();
      drawTable();
      syncHiddenNote();
      if (focusSlug) {
        const target = document.querySelector(
          `#table tbody tr[data-slug="${CSS.escape(focusSlug)}"] .hide-button`
        );
        if (target) target.focus();
      } else {
        $('search').focus();
      }
    });
    hide.append(hideButton);

    tr.append(rank, name, vendor, ii, cost, point, tasks, hide);
    tr.addEventListener('click', () => select(row.slug, 'table'));
    body.append(tr);
  });

  syncHiddenNote();
  document.querySelectorAll('#table th[data-sort]').forEach((th) => {
    const active = th.dataset.sort === state.sortKey;
    th.classList.toggle('is-sorted', active);
    if (th.dataset.sort !== 'rank') {
      th.setAttribute('aria-sort', active ? (state.sortAsc ? 'ascending' : 'descending') : 'none');
    }
  });
}

function syncHiddenNote() {
  const note = $('hiddenNote');
  const hiddenModels = state.hiddenModels.size;
  const hiddenVendors = state.hiddenVendors.size;
  const hidden = hiddenModels + hiddenVendors;
  note.hidden = hidden === 0;
  note.replaceChildren();
  if (!hidden) return;
  const parts = [];
  if (hiddenModels) parts.push(`${hiddenModels} model${hiddenModels === 1 ? '' : 's'}`);
  if (hiddenVendors) parts.push(`${hiddenVendors} vendor${hiddenVendors === 1 ? '' : 's'}`);
  note.append(document.createTextNode(`${parts.join(' · ')} hidden`));
  const restore = document.createElement('button');
  restore.type = 'button';
  restore.className = 'ghost';
  restore.textContent = 'Show all';
  restore.addEventListener('click', () => {
    state.hiddenModels.clear();
    state.hiddenVendors.clear();
    renderVendorChips();
    renderChart();
    drawTable();
  });
  note.append(restore);
}

function select(slug, from) {
  state.selected = state.selected === slug ? null : slug;
  renderChart();
  drawTable();
  hideTooltip();
  if (state.selected && from === 'chart') {
    const row = [...document.querySelectorAll('#table tbody tr')]
      .find((tr) => tr.dataset.slug === state.selected);
    if (row) row.scrollIntoView({ block: 'nearest' });
  }
}

/* ---------- render ---------- */

function renderChart() {
  drawChart();
}

function renderAll() {
  syncScore();
  updateMeta();
  updateStats();
  renderVendorChips();
  syncControls();
  renderChart();
  drawTable();
}

/* ---------- history ---------- */

function historyLabel(index) {
  const entry = historyEntries[index];
  const latestEntry = index === historyEntries.length - 1;
  const label = $('historyLabel');
  label.textContent = latestEntry ? 'Latest' : `Viewing ${entry.date}`;
  label.classList.toggle('is-viewing', !latestEntry);
  $('historyLatest').disabled = latestEntry;
  $('historyRange').setAttribute('aria-valuetext', entry ? entry.date : '');
  $('historyChanges').textContent = entry && entry.changes && entry.changes.length
    ? entry.changes.join(' · ')
    : '';
}

async function viewHistory(index) {
  const entry = historyEntries[index];
  if (!entry) return;
  const token = ++historyToken;
  if (index === historyEntries.length - 1) {
    data = latest;
    historyIndex = index;
    historyLabel(index);
    renderAll();
    return;
  }
  try {
    const response = await fetch(`data/history/${encodeURIComponent(entry.date)}.json`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const snapshot = await response.json();
    if (token !== historyToken) return;
    data = snapshot;
    state.selected = null;
    historyIndex = index;
    historyLabel(index);
    renderAll();
  } catch (error) {
    console.warn('History snapshot failed:', error);
    $('historyRange').value = String(historyIndex);
    historyLabel(historyIndex);
  }
}

async function initHistory() {
  try {
    const response = await fetch('data/history/index.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const index = await response.json();
    historyEntries = Array.isArray(index.entries) ? index.entries : [];
  } catch (error) {
    return;
  }
  if (historyEntries.length < 2) return;
  const panel = $('historyPanel');
  panel.hidden = false;
  const range = $('historyRange');
  range.max = String(historyEntries.length - 1);
  range.value = range.max;
  historyIndex = historyEntries.length - 1;
  $('historyFirst').textContent = historyEntries[0].date;
  $('historyLast').textContent = historyEntries[historyEntries.length - 1].date;
  historyLabel(historyIndex);
  let timer = 0;
  range.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => viewHistory(Number(range.value)), 120);
  });
  range.addEventListener('change', () => viewHistory(Number(range.value)));
  $('historyLatest').addEventListener('click', () => {
    range.value = range.max;
    viewHistory(historyEntries.length - 1);
  });
}

/* ---------- boot ---------- */

function wireControls() {
  $('priceSwitch').addEventListener('click', (event) => {
    const button = event.target.closest('[data-price]');
    if (!button) return;
    state.price = button.dataset.price;
    renderAll();
  });
  $('filterSwitch').addEventListener('click', (event) => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    state.filter = button.dataset.filter;
    renderAll();
  });
  $('effortSelect').addEventListener('change', (event) => {
    state.effort = event.target.value;
    renderAll();
  });
  $('scoreSwitch').addEventListener('click', (event) => {
    const button = event.target.closest('[data-score]');
    if (!button || button.disabled || button.dataset.score === state.score) return;
    state.score = button.dataset.score;
    if (state.score === 'webdev'
      && (state.sortKey === 'point' || state.sortKey === 'cost' || state.sortKey === 'ii')) {
      state.sortKey = 'webdev';
      state.sortAsc = false;
    } else if (state.score === 'ii' && state.sortKey === 'webdev') {
      state.sortKey = 'cost';
      state.sortAsc = true;
    }
    renderAll();
  });
  $('discountSwitch').addEventListener('click', (event) => {
    const button = event.target.closest('[data-discount]');
    if (!button || button.disabled) return;
    state.discount = button.dataset.discount === 'on';
    syncControls();
    renderChart();
    drawTable();
  });
  $('labelsToggle').addEventListener('change', (event) => {
    state.labels = event.target.checked;
    renderChart();
  });
  $('vendorsNone').addEventListener('click', () => {
    for (const row of sourceRows()) state.hiddenVendors.add(row.vendor);
    renderVendorChips();
    renderChart();
    drawTable();
  });
  $('vendorsAll').addEventListener('click', () => {
    state.hiddenVendors.clear();
    state.hiddenModels.clear();
    renderVendorChips();
    renderChart();
    drawTable();
  });
  $('search').addEventListener('input', (event) => {
    state.search = event.target.value;
    drawTable();
  });
  document.querySelectorAll('#table th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (key === 'rank') return;
      if (state.sortKey === key) state.sortAsc = !state.sortAsc;
      else {
        state.sortKey = key;
        state.sortAsc = key !== 'ii' && key !== 'webdev';
      }
      drawTable();
    });
    if (th.dataset.sort !== 'rank') {
      th.tabIndex = 0;
      th.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          th.click();
        }
      });
    }
  });
  document.querySelectorAll('.switch').forEach((sw) => {
    sw.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const options = [...sw.querySelectorAll('button:not(:disabled)')];
      const current = Math.max(0, options.findIndex((button) => button.classList.contains('is-on')));
      const next = options[(current + (event.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length];
      if (next) next.click();
    });
  });
  new ResizeObserver(() => renderChart()).observe($('chartWrap'));
}

async function boot() {
  try {
    const response = await fetch('data/merged.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
  } catch (error) {
    const main = document.querySelector('main');
    const message = document.createElement('p');
    message.className = 'load-error';
    message.textContent = `Could not load data/merged.json — ${error.message}`;
    main.prepend(message);
    return;
  }
  latest = data;
  wireControls();
  renderAll();
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => renderChart());
  }
  initHistory();
}

boot();
