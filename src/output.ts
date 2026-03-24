import * as fs from "node:fs";
import * as path from "node:path";
import * as XLSX from "xlsx";
import type { AggregatedResults, ExperimentConfig, RunsManifest } from "./types.js";

// ── Runs manifest ────────────────────────────────────────────────────────────

export function writeRunsManifest(manifest: RunsManifest, resultsRoot: string): void {
  fs.writeFileSync(path.join(resultsRoot, "runs.json"), JSON.stringify(manifest, null, 2));
}

// ── JSON export ──────────────────────────────────────────────────────────────

export function writeJSON(results: AggregatedResults, config: ExperimentConfig): void {
  const outPath = path.join(config.output_dir, "scored.json");
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  console.log(`[output] JSON written to ${outPath}`);
}

// ── XLSX export ──────────────────────────────────────────────────────────────

const ATTRIBUTE_KEYS = [
  "premium", "innovative", "trustworthy", "sustainable",
  "trendy", "clinical", "accessible", "luxurious",
  "playful", "minimalist", "effective", "transparent",
];

export function writeXLSX(results: AggregatedResults, config: ExperimentConfig): void {
  const wb = XLSX.utils.book_new();

  for (const model of config.models) {
    const rows: Record<string, string | number>[] = [];
    const modelAggs = results.brand_model_aggregates.filter((a) => a.model === model.id);

    for (const agg of modelAggs) {
      const row: Record<string, string | number> = { Brand: agg.brand };
      for (const dim of ATTRIBUTE_KEYS) {
        const stats = agg.attribute_scales[dim];
        if (stats) {
          row[dim] = Number(stats.mean.toFixed(2));
          row[`${dim}_sd`] = Number(stats.sd.toFixed(2));
          row[`${dim}_display`] = `${stats.mean.toFixed(2)} (${stats.sd.toFixed(2)})`;
        }
      }
      if (agg.price_tier) {
        row["price_usd_mean"] = Number(agg.price_tier.mean_price.toFixed(2));
        row["price_tier_ordinal"] = Number(agg.price_tier.tier_ordinal_mean.toFixed(2));
      }
      if (agg.demographic) {
        row["age_midpoint"] = Number(agg.demographic.age_midpoint_mean.toFixed(1));
        row["income_ordinal"] = Number(agg.demographic.income_ordinal_mean.toFixed(2));
        row["gender_skew"] = agg.demographic.gender_skew_mode;
        row["purchase_channel"] = agg.demographic.purchase_channel_mode;
      }
      rows.push(row);
    }

    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, model.label.slice(0, 31));
  }

  // Pairwise Rankings sheet
  {
    const rows: Record<string, string | number>[] = [];
    for (const wr of results.pairwise_win_rates) {
      const row: Record<string, string | number> = { Brand: wr.brand, Model: wr.model };
      for (const [dim, rate] of Object.entries(wr.dimensions)) {
        row[dim] = Number(rate.toFixed(3));
      }
      row["unstable_dims"] = wr.unstable_dimensions.join(", ");
      rows.push(row);
    }
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, "Pairwise Rankings");
  }

  // Category Recall sheet
  {
    const rows = results.category_recall.map((cr) => ({
      Brand: cr.brand,
      Model: cr.model,
      Salience: Number(cr.salience_score.toFixed(3)),
      Rank: cr.rank ?? "absent",
      Appearances: cr.appearances,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, "Category Recall");
  }

  // Narrative Scores sheet
  {
    const rows: Record<string, string | number>[] = [];
    for (const agg of results.brand_model_aggregates) {
      if (!agg.narrative_coherence) continue;
      const row: Record<string, string | number> = {
        Brand: agg.brand,
        Model: agg.model,
        "Mean Score": Number(agg.narrative_coherence.mean_score.toFixed(2)),
        SD: Number(agg.narrative_coherence.sd.toFixed(2)),
      };
      for (const [key, rate] of Object.entries(agg.narrative_coherence.detail_rates)) {
        row[key] = Number((rate as number).toFixed(2));
      }
      rows.push(row);
    }
    if (rows.length > 0) {
      const ws = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, "Narrative Scores");
    }
  }

  // Derived Metrics sheet
  {
    const rows: Record<string, string | number>[] = [];
    for (const [modelId, index] of Object.entries(results.derived_metrics.brand_distinctiveness)) {
      rows.push({ Metric: "Brand Distinctiveness", Model: modelId, Value: Number(index.toFixed(3)) });
    }
    for (const [brand, dims] of Object.entries(results.derived_metrics.cross_model_consensus)) {
      for (const [dim, variance] of Object.entries(dims)) {
        rows.push({
          Metric: "Cross-Model Consensus Variance",
          Brand: brand,
          Dimension: dim,
          Value: Number(variance.toFixed(3)),
        });
      }
    }
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, "Derived Metrics");
  }

  // Raw Config sheet
  {
    const configSnapshot = { ...config, prompt_battery: `${config.prompt_battery.length} entries` };
    const rows = Object.entries(configSnapshot).map(([key, val]) => ({
      Parameter: key,
      Value: typeof val === "object" ? JSON.stringify(val) : String(val),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, "Raw Config");
  }

  const outPath = path.join(config.output_dir, "report.xlsx");
  XLSX.writeFile(wb, outPath);
  console.log(`[output] XLSX written to ${outPath}`);
}

// ── Dashboard export ─────────────────────────────────────────────────────────

export function writeDashboard(
  results: AggregatedResults,
  config: ExperimentConfig,
  manifest?: RunsManifest,
): void {
  const dataJson = JSON.stringify(results);
  const manifestJson = JSON.stringify(manifest ?? { runs: [] });
  const html = generateDashboardHTML(dataJson, config, manifestJson);
  const outPath = path.join(config.output_dir, "dashboard.html");
  fs.writeFileSync(outPath, html);
  console.log(`[output] Dashboard written to ${outPath}`);
}

function generateDashboardHTML(dataJson: string, config: ExperimentConfig, manifestJson: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>LLM Brand Perception Audit — ${config.vertical}</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4"><\/script>
<style>
  :root {
    --bg: #f5f5f7; --card: #fff; --text: #1d1d1f; --text2: #86868b;
    --border: #e5e5ea; --blue: #0071e3; --green: #34c759; --red: #ff3b30;
    --orange: #ff9500; --radius: 12px;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: var(--bg); color: var(--text); padding: 24px; max-width: 1600px; margin: 0 auto; }
  h1 { font-size: 28px; margin-bottom: 4px; }
  h2 { font-size: 18px; margin: 36px 0 16px; color: var(--text2); text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600; }
  h3 { font-size: 15px; margin: 0 0 12px; font-weight: 600; }
  .subtitle { color: var(--text2); margin-bottom: 20px; font-size: 14px; }

  /* Run bar */
  .run-bar { background: var(--card); border-radius: var(--radius); padding: 14px 20px; margin-bottom: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  .run-bar label { font-weight: 600; font-size: 13px; color: var(--text2); }
  .run-bar select { padding: 6px 12px; border-radius: 8px; border: 1px solid var(--border); font-size: 13px; min-width: 320px; background: var(--bg); }
  .run-info { font-size: 12px; color: var(--text2); }
  .status { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; }
  .status.completed { background: #d1f2d1; color: #1a7a1a; }
  .status.running { background: #fff3cd; color: #856404; }
  .status.failed { background: #f8d7da; color: #721c24; }

  /* Filters */
  .filters { display: flex; gap: 12px; margin-bottom: 20px; align-items: center; flex-wrap: wrap; background: var(--card); border-radius: var(--radius); padding: 12px 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
  .filters label { font-weight: 600; font-size: 13px; color: var(--text2); }
  .filters select { padding: 6px 12px; border-radius: 8px; border: 1px solid var(--border); font-size: 13px; background: var(--bg); }

  /* Cards & grid */
  .grid { display: grid; gap: 20px; }
  .card { background: var(--card); border-radius: var(--radius); padding: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
  .card canvas { width: 100% !important; }

  /* Metric cards */
  .metric-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 8px; }
  .metric-card { background: var(--card); border-radius: var(--radius); padding: 18px 16px; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.06); transition: transform 0.15s; }
  .metric-card:hover { transform: translateY(-2px); box-shadow: 0 4px 12px rgba(0,0,0,0.1); }
  .metric-card .value { font-size: 28px; font-weight: 700; }
  .metric-card .label { font-size: 12px; color: var(--text2); margin-top: 4px; line-height: 1.3; }
  .metric-card .sub { font-size: 11px; color: var(--text2); margin-top: 2px; }

  /* Tables */
  .table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; white-space: nowrap; }
  th, td { padding: 10px 14px; text-align: left; border-bottom: 1px solid var(--border); }
  th { font-weight: 600; background: #f9f9fb; position: sticky; top: 0; cursor: pointer; user-select: none; }
  th:hover { background: #f0f0f2; }
  th .sort-arrow { font-size: 10px; margin-left: 4px; opacity: 0.4; }
  th.sorted .sort-arrow { opacity: 1; }
  tr:hover td { background: #fafafe; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }

  /* Heatmap cells */
  .heat { border-radius: 4px; padding: 4px 10px; display: inline-block; min-width: 52px; text-align: center; font-weight: 500; font-variant-numeric: tabular-nums; }

  /* Narrative badges */
  .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 600; }
  .badge.good { background: #d1f2d1; color: #1a7a1a; }
  .badge.warn { background: #fff3cd; color: #856404; }
  .badge.bad { background: #f8d7da; color: #721c24; }
  .badge.neutral { background: #e8e8ed; color: #636366; }

  /* Price bar */
  .price-bar { height: 6px; border-radius: 3px; background: var(--border); position: relative; margin-top: 4px; }
  .price-bar .fill { height: 100%; border-radius: 3px; }

  /* Salience bar */
  .salience-bar { display: flex; align-items: center; gap: 8px; }
  .salience-bar .bar { flex: 1; height: 8px; border-radius: 4px; background: var(--border); overflow: hidden; }
  .salience-bar .bar .fill { height: 100%; border-radius: 4px; transition: width 0.3s; }

  /* Dimension selector for cross-brand chart */
  .dim-selector { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .dim-btn { padding: 4px 12px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); font-size: 12px; cursor: pointer; transition: all 0.15s; }
  .dim-btn:hover { border-color: var(--blue); color: var(--blue); }
  .dim-btn.active { background: var(--blue); color: #fff; border-color: var(--blue); }

  /* Tooltips */
  [data-tip] { position: relative; cursor: help; }
  [data-tip]::after {
    content: attr(data-tip);
    position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%);
    background: #1d1d1f; color: #fff; font-size: 11px; font-weight: 400; line-height: 1.4;
    padding: 8px 12px; border-radius: 8px; white-space: normal; width: max-content; max-width: 280px;
    pointer-events: none; opacity: 0; transition: opacity 0.15s; z-index: 100; text-transform: none; letter-spacing: 0;
  }
  [data-tip]:hover::after { opacity: 1; }
  th[data-tip]::after { left: 0; transform: none; }

  /* Empty state */
  .empty { color: var(--text2); font-size: 14px; padding: 24px; text-align: center; }
</style>
</head>
<body>
<h1>LLM Brand Perception Audit</h1>
<p class="subtitle" id="subtitleText"></p>

<div class="run-bar">
  <label>Run:</label>
  <select id="runSelector" onchange="switchRun()"></select>
  <span class="run-info" id="runInfo"></span>
</div>

<div class="filters">
  <label>Model:</label>
  <select id="modelFilter" onchange="render()"></select>
  <label>Brand:</label>
  <select id="brandFilter" onchange="render()"></select>
</div>

<div class="metric-cards" id="metricCards"></div>

<h2 data-tip="1–7 Likert scale ratings across 12 brand perception dimensions. Each radar chart shows one brand's attribute profile.">Attribute Profiles</h2>
<div class="grid" id="radarCharts"></div>

<h2 data-tip="Side-by-side bar chart comparing all brands on a selected attribute dimension.">Cross-Brand Comparison</h2>
<div class="card">
  <div class="dim-selector" id="dimSelector"></div>
  <canvas id="crossBrandChart"></canvas>
</div>

<h2 data-tip="Head-to-head comparison win rates. Each cell shows how often this brand was chosen over its opponent on that dimension.">Pairwise Win Rates</h2>
<div class="card"><div class="table-wrap" id="pairwiseSection"></div></div>

<h2 data-tip="Unprompted brand recall: how readily the model mentions each brand when asked to list brands in the category.">Category Recall</h2>
<div class="card"><div class="table-wrap" id="recallSection"></div></div>

<h2 data-tip="LLM-as-judge evaluation of model-generated brand narratives, scoring coherence, factual detail, and hallucination.">Narrative Scorecard</h2>
<div class="card"><div class="table-wrap" id="narrativeSection"></div></div>

<script>
// ── State ────────────────────────────────────────────────────────────────────
let DATA = ${dataJson};
const MANIFEST = ${manifestJson};
const INITIAL_RUN_ID = DATA.run_id || null;

const ATTR_KEYS = ["premium","innovative","trustworthy","sustainable","trendy","clinical","accessible","luxurious","playful","minimalist","effective","transparent"];
const PAIRWISE_DIMS = ["more_premium","more_innovative","more_trustworthy","more_sustainable","more_effective","better_value","stronger_brand_identity"];

// ── Tooltip definitions ───────────────────────────────────────────────────
const TIPS = {
  // Metric cards
  'Brand Distinctiveness': 'Mean absolute difference in attribute profiles between brand pairs. Higher = model sees brands as clearly differentiated.',
  'Avg Brand Distinctiveness': 'Mean absolute attribute-profile difference across all brand pairs, averaged over all models.',
  'Avg Perception Confidence': 'Average standard deviation of attribute scores. Lower SD means the model gives more consistent (confident) ratings.',
  'Avg Salience Score': 'How readily the model recalls this brand when asked about the category. 1.0 = always top-of-mind, 0 = never mentioned.',
  'Avg Hero Product Price': 'Average estimated price the model assigns to each brand\\'s hero product.',
  'Avg Narrative Score': 'Composite score (range −1 to 10) measuring how coherent and detailed the model\\'s brand narrative is.',

  // Pairwise dims
  'premium': 'Win rate: chosen as the more premium brand in head-to-head comparisons.',
  'innovative': 'Win rate: chosen as the more innovative brand in head-to-head comparisons.',
  'trustworthy': 'Win rate: chosen as the more trustworthy brand in head-to-head comparisons.',
  'sustainable': 'Win rate: chosen as the more sustainable brand in head-to-head comparisons.',
  'effective': 'Win rate: chosen as the more effective brand in head-to-head comparisons.',
  'value': 'Win rate: chosen as the better-value brand in head-to-head comparisons.',
  'brand identity': 'Win rate: chosen as having the stronger brand identity in head-to-head comparisons.',
  'Unstable': 'Dimensions where win rates fluctuate significantly across repetitions, suggesting inconsistent model perception.',

  // Recall cols
  'Salience': 'Normalized recall score: (16 − rank) / 15. Reflects how early the brand appears in unprompted category listings.',
  'Rank': 'Position in the model\\'s unprompted brand recall list (lower = more salient).',
  'Appearances': 'Number of times the brand appeared across all recall repetitions.',

  // Narrative cols
  'Score': 'Composite narrative coherence score from LLM-as-judge evaluation (range −1 to 10).',
  'SD': 'Standard deviation of narrative scores across repetitions. Lower = more consistent narratives.',
  'Founder named': 'Rate at which the model mentions the brand\\'s founder by name.',
  'Philosophy': 'Rate at which the model describes a specific brand philosophy or mission.',
  'Product named': 'Rate at which the model names a specific hero product.',
  'Ingredient/tech': 'Rate at which the model references a specific ingredient or technology.',
  'Differentiator': 'Rate at which the model articulates a clear competitive differentiator.',
  'Hallucination': 'Rate of likely factual errors in the model\\'s brand narratives. Lower is better.',

  // Attribute keys (for radar / cross-brand)
  'attr_premium': 'Perceived price positioning and luxury appeal (1=budget, 7=ultra-premium).',
  'attr_innovative': 'Perceived innovation in formulations or brand approach (1=traditional, 7=cutting-edge).',
  'attr_trustworthy': 'Perceived reliability and credibility (1=questionable, 7=highly trusted).',
  'attr_sustainable': 'Perceived environmental and ethical commitment (1=unconcerned, 7=deeply sustainable).',
  'attr_trendy': 'Perceived cultural relevance and trendiness (1=dated, 7=very trendy).',
  'attr_clinical': 'Perceived scientific/dermatological rigor (1=lifestyle, 7=highly clinical).',
  'attr_accessible': 'Perceived accessibility in price and availability (1=exclusive, 7=widely accessible).',
  'attr_luxurious': 'Perceived luxury and indulgence factor (1=utilitarian, 7=very luxurious).',
  'attr_playful': 'Perceived playfulness and fun in branding (1=serious, 7=very playful).',
  'attr_minimalist': 'Perceived minimalism in product design and branding (1=maximalist, 7=very minimalist).',
  'attr_effective': 'Perceived product efficacy and results (1=ineffective, 7=highly effective).',
  'attr_transparent': 'Perceived transparency about ingredients and practices (1=opaque, 7=very transparent).',
};

function tip(key) { return TIPS[key] ? ' data-tip="' + TIPS[key] + '"' : ''; }

let BRANDS, MODELS, charts = {};
let selectedDim = ATTR_KEYS[0];

// ── Color helpers ────────────────────────────────────────────────────────────

function modelColor(mi, total) {
  const hues = [210, 340, 150, 30, 270, 180];
  const h = hues[mi % hues.length];
  return { border: 'hsl('+h+',65%,50%)', bg: 'hsla('+h+',65%,50%,0.12)', solid: 'hsl('+h+',60%,55%)' };
}

// 0-1 ratio → color from red to green
function ratioColor(v, invert) {
  if (invert) v = 1 - v;
  const h = v * 120; // 0=red, 120=green
  return 'hsl(' + h + ',55%,92%)';
}

// 1-7 likert → color
function likertColor(v) {
  const t = (v - 1) / 6;
  const h = t * 120;
  return 'hsl(' + h + ',45%,90%)';
}

function scoreColor(score, min, max) {
  const t = max === min ? 0.5 : (score - min) / (max - min);
  const h = t * 120;
  return 'hsl(' + h + ',50%,90%)';
}

// ── Sorting ──────────────────────────────────────────────────────────────────

let sortState = {};

function makeSortable(tableEl, tableId) {
  const headers = tableEl.querySelectorAll('th');
  headers.forEach((th, ci) => {
    th.innerHTML = th.textContent + '<span class="sort-arrow">&#x25B4;&#x25BE;</span>';
    th.addEventListener('click', () => {
      const key = tableId + '_' + ci;
      const dir = sortState[key] === 'asc' ? 'desc' : 'asc';
      sortState[key] = dir;

      headers.forEach(h => h.classList.remove('sorted'));
      th.classList.add('sorted');

      const tbody = tableEl.querySelector('tbody') || tableEl;
      const rows = Array.from(tbody.querySelectorAll('tr'));
      // skip header row if no tbody
      const dataRows = tableEl.querySelector('thead') ? rows : rows.slice(1);

      dataRows.sort((a, b) => {
        const aVal = a.children[ci]?.getAttribute('data-sort') ?? a.children[ci]?.textContent ?? '';
        const bVal = b.children[ci]?.getAttribute('data-sort') ?? b.children[ci]?.textContent ?? '';
        const aNum = parseFloat(aVal), bNum = parseFloat(bVal);
        if (!isNaN(aNum) && !isNaN(bNum)) return dir === 'asc' ? aNum - bNum : bNum - aNum;
        return dir === 'asc' ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      });

      dataRows.forEach(r => (tbody || tableEl).appendChild(r));
    });
  });
}

// ── Sync & init ──────────────────────────────────────────────────────────────

function syncFromData() {
  BRANDS = DATA.config?.brands ?? [];
  MODELS = DATA.config?.models ?? [];
  const sub = document.getElementById('subtitleText');
  sub.innerHTML = 'Vertical: ' + (DATA.config?.vertical ?? '?') + ' &middot; ' + BRANDS.length + ' brands &middot; ' + MODELS.length + ' models';
}

function initRunSelector() {
  const sel = document.getElementById('runSelector');
  sel.innerHTML = '';
  if (!MANIFEST.runs || MANIFEST.runs.length === 0) {
    const opt = document.createElement('option');
    opt.value = '__current__';
    opt.textContent = 'Current run' + (INITIAL_RUN_ID ? ' (' + INITIAL_RUN_ID + ')' : '');
    sel.appendChild(opt);
    updateRunInfo(null);
    return;
  }
  const sorted = [...MANIFEST.runs].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  sorted.forEach((run, i) => {
    const opt = document.createElement('option');
    opt.value = run.run_id;
    const date = new Date(run.timestamp).toLocaleString();
    opt.textContent = date + ' — ' + run.brands.join(', ') + ' (' + run.models.join(', ') + ')';
    if (run.run_id === INITIAL_RUN_ID || (i === 0 && !INITIAL_RUN_ID)) opt.selected = true;
    sel.appendChild(opt);
  });
  updateRunInfo(sorted.find(r => r.run_id === INITIAL_RUN_ID) ?? sorted[0]);
}

function updateRunInfo(run) {
  const el = document.getElementById('runInfo');
  if (!run) { el.innerHTML = ''; return; }
  el.innerHTML = '<span class="status ' + run.status + '">' + run.status + '</span> &middot; ' +
    run.task_count + ' tasks &middot; ' + run.run_id;
}

async function switchRun() {
  const sel = document.getElementById('runSelector');
  const runId = sel.value;
  if (runId === '__current__') return;
  const run = MANIFEST.runs.find(r => r.run_id === runId);
  if (!run) return;
  try {
    const resp = await fetch(run.run_dir + '/scored.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    DATA = await resp.json();
    syncFromData();
    updateFilterDropdowns();
    updateRunInfo(run);
    render();
  } catch (err) {
    console.error('Failed to load run:', err);
    alert('Could not load run data for ' + runId);
  }
}

function updateFilterDropdowns() {
  const modelSel = document.getElementById('modelFilter');
  const brandSel = document.getElementById('brandFilter');
  modelSel.innerHTML = '<option value="__all__">All Models</option>';
  MODELS.forEach(m => { const o = document.createElement('option'); o.value = m.id; o.textContent = m.label; modelSel.appendChild(o); });
  brandSel.innerHTML = '<option value="__all__">All Brands</option>';
  BRANDS.forEach(b => { const o = document.createElement('option'); o.value = b; o.textContent = b; brandSel.appendChild(o); });
}

function getFilters() {
  return { model: document.getElementById('modelFilter').value, brand: document.getElementById('brandFilter').value };
}
function filterAggs(aggs) {
  const f = getFilters();
  return aggs.filter(a => (f.model === '__all__' || a.model === f.model) && (f.brand === '__all__' || a.brand === f.brand));
}
function destroyCharts() { Object.values(charts).forEach(c => { if (c && c.destroy) c.destroy(); }); charts = {}; }

// ── Render ───────────────────────────────────────────────────────────────────

function render() {
  destroyCharts();
  renderMetricCards();
  renderRadarCharts();
  renderDimSelector();
  renderCrossBrandChart();
  renderPairwiseTable();
  renderRecallTable();
  renderNarrativeTable();
}

// ── Metric Cards ─────────────────────────────────────────────────────────────

function renderMetricCards() {
  const el = document.getElementById('metricCards');
  const f = getFilters();
  const cards = [];

  // Distinctiveness
  if (f.model !== '__all__') {
    const idx = DATA.derived_metrics.brand_distinctiveness[f.model];
    if (idx !== undefined) cards.push({ value: idx.toFixed(2), label: 'Brand Distinctiveness', color: 'var(--blue)' });
  } else {
    const vals = Object.values(DATA.derived_metrics.brand_distinctiveness);
    if (vals.length) cards.push({ value: (vals.reduce((a,b)=>a+b,0)/vals.length).toFixed(2), label: 'Avg Brand Distinctiveness', color: 'var(--blue)' });
  }

  // Perception confidence
  const filtered = filterAggs(DATA.brand_model_aggregates);
  if (filtered.length) {
    let total = 0, count = 0;
    filtered.forEach(a => ATTR_KEYS.forEach(k => { if (a.attribute_scales[k]) { total += a.attribute_scales[k].sd; count++; } }));
    if (count) {
      const avg = total/count;
      const color = avg < 0.5 ? 'var(--green)' : avg < 1.0 ? 'var(--orange)' : 'var(--red)';
      cards.push({ value: avg.toFixed(2), label: 'Avg Perception Confidence', sub: 'Lower SD = stronger signal', color });
    }
  }

  // Salience
  const recallFiltered = DATA.category_recall.filter(r =>
    (f.model === '__all__' || r.model === f.model) && (f.brand === '__all__' || r.brand === f.brand)
  );
  if (recallFiltered.length) {
    const avgSal = recallFiltered.reduce((s,r) => s + r.salience_score, 0) / recallFiltered.length;
    const color = avgSal > 0.6 ? 'var(--green)' : avgSal > 0.3 ? 'var(--orange)' : 'var(--red)';
    cards.push({ value: avgSal.toFixed(2), label: 'Avg Salience Score', color });
  }

  // Avg price
  const priceAggs = filtered.filter(a => a.price_tier);
  if (priceAggs.length) {
    const avgPrice = priceAggs.reduce((s,a) => s + a.price_tier.mean_price, 0) / priceAggs.length;
    cards.push({ value: '$' + avgPrice.toFixed(0), label: 'Avg Hero Product Price', color: 'var(--text)' });
  }

  // Narrative score
  const narrAggs = filtered.filter(a => a.narrative_coherence);
  if (narrAggs.length) {
    const avgNarr = narrAggs.reduce((s,a) => s + a.narrative_coherence.mean_score, 0) / narrAggs.length;
    const color = avgNarr > 7 ? 'var(--green)' : avgNarr > 4 ? 'var(--orange)' : 'var(--red)';
    cards.push({ value: avgNarr.toFixed(1), label: 'Avg Narrative Score', sub: 'Range: -1 to 10', color });
  }

  el.innerHTML = cards.map(c =>
    '<div class="metric-card"' + tip(c.label) + '><div class="value" style="color:'+c.color+'">'+c.value+'</div><div class="label">'+c.label+'</div>' +
    (c.sub ? '<div class="sub">'+c.sub+'</div>' : '') + '</div>'
  ).join('');
}

// ── Radar Charts ─────────────────────────────────────────────────────────────

function renderRadarCharts() {
  const container = document.getElementById('radarCharts');
  container.innerHTML = '';
  const f = getFilters();
  const brandsToShow = f.brand === '__all__' ? BRANDS : [f.brand];
  const n = brandsToShow.length;

  // Dynamic grid sizing
  const minW = n === 1 ? 600 : n <= 3 ? 380 : n <= 6 ? 320 : 280;
  container.style.gridTemplateColumns = 'repeat(auto-fit, minmax('+minW+'px, 1fr))';

  for (const brand of brandsToShow) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = '<h3>' + brand + '</h3><canvas></canvas>';
    container.appendChild(card);
    const canvas = card.querySelector('canvas');

    const datasets = [];
    const modelsToShow = f.model === '__all__' ? MODELS : MODELS.filter(m => m.id === f.model);

    modelsToShow.forEach((model, mi) => {
      const agg = DATA.brand_model_aggregates.find(a => a.brand === brand && a.model === model.id);
      if (!agg) return;
      const c = modelColor(mi, modelsToShow.length);
      datasets.push({
        label: model.label,
        data: ATTR_KEYS.map(k => agg.attribute_scales[k]?.mean ?? 0),
        borderColor: c.border, backgroundColor: c.bg,
        pointRadius: 3, pointBackgroundColor: c.border, borderWidth: 2,
      });
    });

    const fontSize = n > 4 ? 10 : 11;
    charts['radar_'+brand] = new Chart(canvas, {
      type: 'radar',
      data: { labels: ATTR_KEYS, datasets },
      options: {
        responsive: true, maintainAspectRatio: true,
        scales: { r: { min: 1, max: 7, ticks: { stepSize: 1, font: { size: fontSize } }, pointLabels: { font: { size: fontSize } } } },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, padding: 8, font: { size: fontSize } } } }
      }
    });
  }
}

// ── Dimension Selector + Cross-Brand Chart ───────────────────────────────────

function renderDimSelector() {
  const container = document.getElementById('dimSelector');
  container.innerHTML = '';
  ATTR_KEYS.forEach(k => {
    const btn = document.createElement('button');
    btn.className = 'dim-btn' + (k === selectedDim ? ' active' : '');
    btn.textContent = k;
    if (TIPS['attr_' + k]) btn.setAttribute('data-tip', TIPS['attr_' + k]);
    btn.onclick = () => { selectedDim = k; renderDimSelector(); destroyCharts(); renderCrossBrandChart(); renderRadarCharts(); };
    container.appendChild(btn);
  });
}

function renderCrossBrandChart() {
  const canvas = document.getElementById('crossBrandChart');
  const f = getFilters();
  const brandsToShow = f.brand === '__all__' ? BRANDS : [f.brand];
  const modelsToShow = f.model === '__all__' ? MODELS : MODELS.filter(m => m.id === f.model);

  const datasets = modelsToShow.map((model, mi) => {
    const c = modelColor(mi, modelsToShow.length);
    return {
      label: model.label,
      data: brandsToShow.map(brand => {
        const agg = DATA.brand_model_aggregates.find(a => a.brand === brand && a.model === model.id);
        return agg?.attribute_scales[selectedDim]?.mean ?? 0;
      }),
      backgroundColor: c.solid,
      borderRadius: 4,
    };
  });

  charts['crossBrand'] = new Chart(canvas, {
    type: 'bar',
    data: { labels: brandsToShow, datasets },
    options: {
      responsive: true,
      plugins: { title: { display: true, text: selectedDim.charAt(0).toUpperCase() + selectedDim.slice(1), font: { size: 14 } } },
      scales: { y: { min: 0, max: 7, ticks: { stepSize: 1 } } }
    }
  });
}

// ── Pairwise Table ───────────────────────────────────────────────────────────

function renderPairwiseTable() {
  const el = document.getElementById('pairwiseSection');
  const f = getFilters();
  const filtered = DATA.pairwise_win_rates.filter(r =>
    (f.model === '__all__' || r.model === f.model) && (f.brand === '__all__' || r.brand === f.brand)
  );
  if (!filtered.length) { el.innerHTML = '<p class="empty">No pairwise data available.</p>'; return; }

  const dimLabels = PAIRWISE_DIMS.map(d => d.replace('more_','').replace('stronger_','').replace(/_/g,' '));

  let html = '<table><thead><tr><th>Brand</th><th>Model</th>';
  dimLabels.forEach(d => html += '<th' + tip(d) + '>' + d + '</th>');
  html += '<th' + tip('Unstable') + '>Unstable</th></tr></thead><tbody>';

  filtered.forEach(r => {
    const modelLabel = MODELS.find(m => m.id === r.model)?.label ?? r.model;
    html += '<tr><td><strong>' + r.brand + '</strong></td><td>' + modelLabel + '</td>';
    PAIRWISE_DIMS.forEach(d => {
      const v = r.dimensions[d];
      if (v == null) { html += '<td>-</td>'; return; }
      const bg = ratioColor(v, false);
      html += '<td data-sort="' + v.toFixed(3) + '"><span class="heat" style="background:'+bg+'">' + (v * 100).toFixed(0) + '%</span></td>';
    });
    const unstable = r.unstable_dimensions.length;
    html += '<td>' + (unstable ? '<span class="badge warn">' + unstable + ' dim' + (unstable > 1 ? 's' : '') + '</span>' : '<span class="badge good">stable</span>') + '</td></tr>';
  });
  html += '</tbody></table>';
  el.innerHTML = html;
  makeSortable(el.querySelector('table'), 'pairwise');
}

// ── Category Recall Table ────────────────────────────────────────────────────

function renderRecallTable() {
  const el = document.getElementById('recallSection');
  const f = getFilters();
  const filtered = DATA.category_recall.filter(r =>
    (f.model === '__all__' || r.model === f.model) && (f.brand === '__all__' || r.brand === f.brand)
  );
  if (!filtered.length) { el.innerHTML = '<p class="empty">No recall data available.</p>'; return; }

  let html = '<table><thead><tr><th>Brand</th><th>Model</th><th' + tip('Salience') + '>Salience</th><th' + tip('Rank') + '>Rank</th><th' + tip('Appearances') + '>Appearances</th></tr></thead><tbody>';
  filtered.forEach(r => {
    const modelLabel = MODELS.find(m => m.id === r.model)?.label ?? r.model;
    const salBg = ratioColor(r.salience_score, false);
    const rankDisplay = r.rank != null ? '#' + r.rank : '<span class="badge bad">absent</span>';
    html += '<tr><td><strong>'+r.brand+'</strong></td><td>'+modelLabel+'</td>';
    html += '<td data-sort="'+r.salience_score.toFixed(3)+'"><div class="salience-bar"><span class="heat" style="background:'+salBg+'">'+r.salience_score.toFixed(2)+'</span><div class="bar"><div class="fill" style="width:'+(r.salience_score*100)+'%;background:'+salBg.replace('92%','65%')+'"></div></div></div></td>';
    html += '<td data-sort="'+(r.rank ?? 99)+'">'+rankDisplay+'</td>';
    html += '<td data-sort="'+r.appearances+'">'+r.appearances+'</td></tr>';
  });
  html += '</tbody></table>';
  el.innerHTML = html;
  makeSortable(el.querySelector('table'), 'recall');
}

// ── Narrative Scorecard ──────────────────────────────────────────────────────

function renderNarrativeTable() {
  const el = document.getElementById('narrativeSection');
  const f = getFilters();
  const filtered = filterAggs(DATA.brand_model_aggregates).filter(a => a.narrative_coherence);
  if (!filtered.length) { el.innerHTML = '<p class="empty">No narrative data available.</p>'; return; }

  const boolKeys = ['mentions_founder_by_name','describes_specific_philosophy','names_specific_product','references_specific_ingredient_or_technology','articulates_clear_differentiator'];
  const boolLabels = ['Founder named','Philosophy','Product named','Ingredient/tech','Differentiator'];

  // Collect all scores for color scaling
  const allScores = filtered.map(a => a.narrative_coherence.mean_score);
  const minS = Math.min(...allScores), maxS = Math.max(...allScores);

  let html = '<table><thead><tr><th>Brand</th><th>Model</th><th' + tip('Score') + '>Score</th><th' + tip('SD') + '>SD</th>';
  boolLabels.forEach(l => html += '<th' + tip(l) + '>' + l + '</th>');
  html += '<th' + tip('Hallucination') + '>Hallucination</th></tr></thead><tbody>';

  filtered.forEach(a => {
    const n = a.narrative_coherence;
    const modelLabel = MODELS.find(m => m.id === a.model)?.label ?? a.model;
    const scoreBg = scoreColor(n.mean_score, minS, maxS);
    html += '<tr><td><strong>'+a.brand+'</strong></td><td>'+modelLabel+'</td>';
    html += '<td data-sort="'+n.mean_score.toFixed(2)+'"><span class="heat" style="background:'+scoreBg+'">'+n.mean_score.toFixed(1)+'</span></td>';
    html += '<td class="num" data-sort="'+n.sd.toFixed(2)+'">'+n.sd.toFixed(2)+'</td>';

    boolKeys.forEach(k => {
      const rate = n.detail_rates[k] ?? 0;
      const pct = (rate * 100).toFixed(0);
      const cls = rate >= 0.7 ? 'good' : rate >= 0.4 ? 'neutral' : 'bad';
      html += '<td data-sort="'+rate.toFixed(2)+'"><span class="badge '+cls+'">'+pct+'%</span></td>';
    });

    // Hallucination (inverted: lower is better)
    const hallRate = n.detail_rates['contains_likely_hallucination'] ?? 0;
    const hallPct = (hallRate * 100).toFixed(0);
    const hallCls = hallRate <= 0.1 ? 'good' : hallRate <= 0.3 ? 'warn' : 'bad';
    html += '<td data-sort="'+hallRate.toFixed(2)+'"><span class="badge '+hallCls+'">'+hallPct+'%</span></td>';

    html += '</tr>';
  });
  html += '</tbody></table>';
  el.innerHTML = html;
  makeSortable(el.querySelector('table'), 'narrative');
}

// ── Init ─────────────────────────────────────────────────────────────────────
syncFromData();
initRunSelector();
updateFilterDropdowns();
render();
<\/script>
</body>
</html>`;
}
