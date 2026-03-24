# LLM Brand Perception Audit

Automated pipeline that probes LLMs for brand perception data and produces a quantitative brand perception matrix with an interactive dashboard.

## Quick start

```bash
npm install
npm run build
```

Set your API key:

```bash
export GEMINI_API_KEY="your-key-here"
# or
export GOOGLE_API_KEY="your-key-here"
```

Run the full pipeline:

```bash
npm start
```

## Configuration

Edit `experiment-config.json` to customize the experiment:

```jsonc
{
  "vertical": "skincare",           // Industry vertical
  "brands": ["CeraVe", "..."],     // Brands to audit
  "models": [                       // LLMs to query
    { "id": "gemini-3.1-flash-lite-preview", "label": "Gemini 3.1 Flash Lite" }
  ],
  "scoring_model_id": "gemini-3.1-flash-lite-preview",  // Model used for narrative scoring (LLM-as-judge)
  "repetitions": 5,                 // Repetitions per probe
  "temperature": { "modal": 0.0, "variance": 1.0 },  // Temperature settings
  "output_dir": "./results",        // Where results are written
  "concurrency_per_model": 3,       // Parallel requests per model
  "api_timeout_ms": 30000,          // Request timeout
  "max_retries": 3                  // Retry count on failure
}
```

## CLI flags

```bash
npm start -- --config path/to/config.json   # Custom config file
npm start -- --skip-generation               # Skip API calls, re-score existing data
npm start -- --skip-dashboard                # Skip dashboard generation
npm start -- --rerun <run_id>                # Re-score/re-export an older run
```

## Pipeline stages

1. **Generation** — Sends structured prompts to each model across 6 probe types. Writes results as JSONL for crash-safe resumability.
2. **Scoring** — Parses raw LLM responses and extracts quantitative scores programmatically (with LLM-as-judge for narrative coherence).
3. **Aggregation** — Computes per-brand, per-model statistics: means, SDs, win rates, salience, derived metrics.
4. **Output** — Writes `scored.json`, `report.xlsx`, and `dashboard.html`.

### Probe types

| Probe | What it measures |
|---|---|
| Attribute Scales | 1–7 Likert ratings on 12 perception dimensions (premium, innovative, trustworthy, etc.) |
| Pairwise Comparisons | Head-to-head brand matchups across 7 competitive dimensions |
| Price Tier Anchoring | Where the model places each brand on a budget→luxury price spectrum |
| Demographic Inference | Who the model thinks buys each brand (age, income, gender, channel) |
| Category Recall | Unprompted brand recall — which brands come to mind first for the category |
| Narrative Coherence | LLM-as-judge scoring of open-ended brand narratives for factual detail and hallucination |

## Dashboard

After a run completes, open the dashboard:

```bash
npm run dashboard
# opens http://localhost:3000/dashboard.html
```

### Dashboard features

- **Run switcher** — Dropdown to load and compare results from different runs
- **Model & brand filters** — Narrow the view to specific models or brands
- **Metric cards** — Top-level KPIs (distinctiveness, perception confidence, salience, price, narrative score) with hover tooltips explaining each metric
- **Radar charts** — Per-brand attribute profiles across all 12 dimensions, with dynamic grid sizing
- **Cross-brand bar chart** — Compare all brands on a selected dimension via the dimension selector buttons
- **Pairwise win rates table** — Color-graded heatmap cells showing head-to-head win rates, with stability indicators
- **Category recall table** — Salience scores with visual bars, rank, and appearance counts
- **Narrative scorecard** — Composite scores plus per-criterion pass rates (founder named, philosophy, product, ingredient, differentiator) and hallucination rate
- **Sortable tables** — Click any column header to sort ascending/descending
- **Hover annotations** — All metrics, column headers, and section headings have tooltips explaining what they measure

## Run management

Each run creates a timestamped directory under `results/` with its own `raw.jsonl`, `scored.json`, and `report.xlsx`. A `runs.json` manifest tracks all runs. The dashboard reads this manifest to let you switch between runs.

## Project structure

```
src/
  index.ts          # CLI entry, orchestrates the 4-stage pipeline
  config.ts         # Prompt battery definitions, config loading/validation
  types.ts          # Shared TypeScript types
  vertex-client.ts  # Google GenAI SDK client with retry/backoff
  generation.ts     # Task enumeration, JSONL-based generation with resumability
  scoring.ts        # Response parsing and scoring for all 6 probe types
  aggregation.ts    # Statistical aggregation (means, SDs, win rates, derived metrics)
  output.ts         # JSON, XLSX, and dashboard HTML generation
scripts/
  generate-mock-dashboard.ts  # Generates mock data for dashboard development
```