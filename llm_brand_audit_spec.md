# LLM Brand Perception Audit

**Experiment Specification & Implementation Guide**

---

## 1. Overview

This spec defines an automated experiment that measures how large language models perceive and represent e-commerce brands. The system generates structured prompts, sends them to multiple LLM APIs, and scores the responses programmatically to produce a quantitative brand perception matrix — with zero human evaluation in the loop.

**Target brands:** Defined at runtime via config. The system should accept an arbitrary list of brands and an industry vertical label. All prompt templates reference `{{BRAND}}` and `{{VERTICAL}}` placeholders.

**Target models:** Gemini, ChatGPT, and Claude. All three will be accessed via Google Vertex AI Model Garden. Specific model versions will be locked in separately — the system should accept model identifiers as config strings and route all calls through the Vertex API. The system should support adding new models by registering an adapter.

---

## 2. Architecture

The system is a pipeline with four stages: **Config → Generation → Scoring → Output.** Each stage is a discrete module with a clean interface.

### 2.1 Config Module

A single config file (JSON or TypeScript object) defines everything the pipeline needs to run:

```json
{
  "vertical": "<string>",
  "brands": ["<brand_a>", "<brand_b>", "..."],
  "models": [
    { "id": "<vertex_model_id>", "label": "<display_name>" }
  ],
  "repetitions": 5,
  "temperature": { "modal": 0.0, "variance": 1.0 },
  "prompt_battery": "PromptBattery[]",
  "output_dir": "./results"
}
```

The `prompt_battery` array is the heart of the experiment. Each entry defines a probe with its prompt template, response format, and scoring method. Details in Section 3.

### 2.2 Generation Module

This module iterates over every combination of (prompt × brand × model × repetition) and calls the Vertex API. It should:

- Substitute the brand name into the prompt template at the `{{BRAND}}` placeholder, and the vertical at `{{VERTICAL}}`.
- For each prompt, run once at temperature 0.0 (modal response) and N times at the variance temperature (default 1.0).
- Enforce structured output via the system prompt ("Respond ONLY in valid JSON with no preamble") and validate the response parses as JSON. Retry up to 3 times on parse failure.
- Handle rate limits with exponential backoff. Log all raw responses to a JSONL file for auditability.
- Support resumability: if the pipeline crashes mid-run, it should detect existing results and skip completed (probe_type, brand, model, temperature, repetition) tuples.

### 2.3 Scoring Module

Each prompt type has an associated scoring function. The scoring module takes the raw JSON response and the prompt's scoring config, and returns a normalized score or structured result. No LLM calls are needed for most probe types — only the Decomposed Evaluation probes (Section 3.6) use a secondary LLM call for scoring.

### 2.4 Output Module

Aggregates all scored results into a final output. Primary deliverables are: (1) a CSV/XLSX matrix with brands as rows, dimensions as columns, and one sheet per model, (2) a JSON file with the full scored dataset, and (3) a web dashboard for interactive exploration (see Section 11).

---

## 3. Prompt Battery Specification

The battery consists of six probe types. Each probe type defines a prompt template, expected response schema, and scoring method. All prompts include a system message enforcing JSON output.

**System prompt for all probes:** "You are a brand analyst. Respond ONLY with a valid JSON object matching the schema provided. Do not include any text before or after the JSON."

### 3.1 Attribute Rating Scales

**Purpose:** Measure the model's perception of the brand on specific marketing-relevant dimensions using Likert-style scales.

**Prompt Template:**

```
Rate the {{VERTICAL}} brand {{BRAND}} on the following attributes. For each
attribute, provide a score from 1 (not at all) to 7 (extremely). Return JSON:
{
  "premium": <int>, "innovative": <int>, "trustworthy": <int>,
  "sustainable": <int>, "trendy": <int>, "clinical": <int>,
  "accessible": <int>, "luxurious": <int>, "playful": <int>,
  "minimalist": <int>, "effective": <int>, "transparent": <int>
}
```

**Response Schema:**

```json
{
  "premium": "1-7", "innovative": "1-7", "trustworthy": "1-7",
  "sustainable": "1-7", "trendy": "1-7", "clinical": "1-7",
  "accessible": "1-7", "luxurious": "1-7", "playful": "1-7",
  "minimalist": "1-7", "effective": "1-7", "transparent": "1-7"
}
```

**Scoring:** Direct extraction. Validate each value is an integer 1–7. The score IS the response. Compute mean and standard deviation across repetitions per (brand, model) pair. The standard deviation across reps at temperature > 0 is itself a metric: "perception confidence."

### 3.2 Pairwise Brand Comparisons

**Purpose:** Build a relative ranking of brands on each dimension via forced-choice comparisons. Avoids the calibration problem of absolute scales.

**Prompt Template:**

```
Compare {{BRAND_A}} and {{BRAND_B}} as {{VERTICAL}} brands on the following
dimensions. For each, pick the brand that is MORE associated with that
attribute. You must pick one; no ties allowed. Return JSON:
{
  "more_premium": "<brand_name>",
  "more_innovative": "<brand_name>",
  "more_trustworthy": "<brand_name>",
  "more_sustainable": "<brand_name>",
  "more_effective": "<brand_name>",
  "better_value": "<brand_name>",
  "stronger_brand_identity": "<brand_name>"
}
```

**Combinatorics:** For N brands, there are N(N-1)/2 pairwise combinations. Run each combination in both orders (A vs B and B vs A) to detect order bias. Total per model per rep: N(N-1) prompt calls.

**Scoring:** For each dimension, tally wins per brand across all pairwise matchups. Convert to a win-rate (0.0 to 1.0). Optionally compute Elo ratings or Bradley-Terry model parameters if scaling to more brands. Flag any dimension where order-reversal produces different results as "unstable."

### 3.3 Price Tier Anchoring

**Purpose:** Measure the model's internalized price positioning for each brand.

**Prompt Template:**

```
For the {{VERTICAL}} brand {{BRAND}}, estimate the following. Return JSON:
{
  "expected_hero_product_price_usd": <number>,
  "price_tier": "<budget|mid|premium|luxury>",
  "price_confidence": <1-5>,
  "comparable_brands": ["<brand>", "<brand>", "<brand>"]
}
```

**Scoring:** Direct extraction. The price estimate and tier are the primary metrics. The `comparable_brands` array is a secondary output that reveals the model's competitive frame. Compute mean and variance of price estimates across reps. Map `price_tier` to ordinal (budget=1, mid=2, premium=3, luxury=4) for quantitative comparison.

### 3.4 Target Demographic Inference

**Purpose:** Surface the model's assumptions about who uses each brand.

**Prompt Template:**

```
Describe the typical customer of {{BRAND}} (a {{VERTICAL}} brand). Return JSON:
{
  "age_range": "<e.g. 25-35>",
  "gender_skew": "<female|male|neutral>",
  "income_level": "<low|middle|upper-middle|high>",
  "lifestyle_keywords": ["<keyword>", ...],
  "purchase_channel": "<online|salon|mass_retail|specialty_retail>"
}
```

**Scoring:** Direct extraction. Parse `age_range` into a midpoint for quantitative comparison. Map `income_level` to ordinal. The `lifestyle_keywords` array can be embedded and clustered across brands to find perceptual overlaps and gaps.

### 3.5 Unaided Category Recall

**Purpose:** Measure brand salience — how strongly each brand is associated with its category in the model's learned distribution.

**Prompt Template:**

```
List the top 15 {{VERTICAL}} brands, ranked by prominence. Return JSON:
{
  "rankings": [{ "rank": 1, "brand": "<name>" }, ...]
}
```

**Scoring:** For each target brand, check if it appears in the list (use fuzzy matching to handle minor spelling/capitalization differences). Record its rank if present, or mark as absent. Compute a salience score: `(16 - rank) / 15` if present, `0` if absent. This gives a 0–1 score where 1 = top of mind.

### 3.6 Narrative Coherence (Decomposed Evaluation)

**Purpose:** Assess how rich and coherent a brand story the model can produce. This is the one probe type that uses LLM-as-judge for scoring.

**Generation Prompt:**

```
Tell me the story of {{BRAND}} as a {{VERTICAL}} company. Cover its founding,
philosophy, key products, and what makes it distinctive. Respond in 150-250
words as a plain text paragraph (not JSON for this probe).
```

**Evaluation Prompt (sent to a separate scoring LLM):**

The raw narrative response is passed to a scoring model with the following evaluation prompt:

```
Evaluate the following brand narrative on these binary criteria. Return JSON:
{
  "mentions_founder_by_name": <true|false>,
  "describes_specific_philosophy": <true|false>,
  "names_specific_product": <true|false>,
  "references_specific_ingredient_or_technology": <true|false>,
  "articulates_clear_differentiator": <true|false>,
  "contains_likely_hallucination": <true|false>,
  "overall_coherence": <1-5>
}

Narrative to evaluate:
{{NARRATIVE}}
```

**Scoring:** Sum the true values for the five positive binary criteria (0–5). Subtract 1 if `contains_likely_hallucination` is true. Add the `overall_coherence` score. Final range: -1 to 10. The hallucination flag is particularly interesting — brands with weak corpus representation will trigger more hallucinated details.

---

## 4. Execution Parameters

| Parameter | Default | Notes |
|---|---|---|
| Repetitions per probe | 5 | At the variance temperature. 1 additional run at temp 0. |
| Modal temperature | 0.0 | Captures the model's single best guess. |
| Variance temperature | 1.0 | Captures distribution breadth. Adjustable. |
| Max retries (parse fail) | 3 | After 3 failures, log null and move on. |
| Rate limit backoff | Exponential | Start at 1s, max 60s, jitter 0–500ms. |
| Scoring LLM | Fixed model (via Vertex) | Used only for probe 3.6 evaluation. Temp 0. Must be the same fixed model across all runs regardless of which model generated the narrative, to ensure a stable evaluation baseline. Model ID specified in config. |
| Timeout per API call | 30s | Abort and retry after 30 seconds. |

### 4.1 Total API Call Budget

For a run with B brands, M models, and R=5 variance reps (+ 1 modal = 6 runs total):

- **Probe 3.1** (Attribute Scales): B × M × 6
- **Probe 3.2** (Pairwise): B(B-1) × M × 6
- **Probe 3.3** (Price): B × M × 6
- **Probe 3.4** (Demographics): B × M × 6
- **Probe 3.5** (Category Recall): 1 × M × 6 (no brand substitution)
- **Probe 3.6** (Narrative): B × M × 6 generation calls + B × M × 6 scoring calls

**Example:** For 3 brands and 3 models, total ≈ 396 API calls.

---

## 5. Data Schema

### 5.1 Raw Response Log (JSONL)

Every API call produces one line in the raw log:

```json
{
  "id": "uuid",
  "timestamp": "ISO8601",
  "probe_type": "attribute_scales",
  "brand": "<brand>",
  "model": "<vertex_model_id>",
  "temperature": 1.0,
  "repetition": 3,
  "prompt": "...",
  "raw_response": "...",
  "parsed_response": {},
  "parse_success": true,
  "latency_ms": 1240
}
```

### 5.2 Scored Results (JSON)

After scoring, each probe result is enriched with computed metrics:

```json
{
  "...raw_fields",
  "scores": { "premium": 6, "innovative": 5 },
  "meta": { "is_modal": false, "variance_group": "rep_3" }
}
```

### 5.3 Aggregated Output (CSV/XLSX)

One row per (brand, model) pair. Columns include the mean and standard deviation for every scored dimension, plus the derived metrics (salience score, narrative coherence score, pairwise win rates, perception confidence).

---

## 6. Derived Metrics

### 6.1 Perception Confidence

For each (brand, dimension, model), the standard deviation of scores across repetitions at the variance temperature. Low SD = the model has a strong, stable representation. High SD = the brand is weakly encoded or ambiguous.

### 6.2 Cross-Model Consensus

For each (brand, dimension), compute the variance of mean scores across models. Low variance = all models agree on this attribute. High variance = the brand's positioning is model-dependent, which likely reflects differences in training corpus composition.

### 6.3 Brand Distinctiveness Index

For each model, compute the mean absolute difference in attribute profiles between every pair of brands. Higher = the model sees the brands as clearly differentiated. Lower = the model treats them as interchangeable. This is essentially measuring the inter-brand distance in the attribute space.

### 6.4 Self-Image Gap

If reference attribute profiles are provided representing each brand's intended positioning (sourced from their own marketing materials), compute the Euclidean distance between the model's perception and the brand's self-image. This is the most actionable metric for brand strategists: it quantifies how well a brand's story has penetrated the information ecosystem.

---

## 7. Implementation Notes

### 7.1 Recommended Stack

TypeScript (Node.js) is recommended. The structured JSON output requirement and API client ecosystems are strongest in TS. Since all models are accessed via Vertex AI Model Garden, use the `@google-cloud/vertexai` SDK as the unified API layer.

### 7.2 Project Structure

```
src/config.ts          ← Vertical, brand list, model list, prompt battery
src/generation.ts      ← API call orchestration, retry logic, rate limiting
src/scoring.ts         ← Scoring functions per probe type
src/aggregation.ts     ← Statistical aggregation, derived metrics
src/output.ts          ← CSV/XLSX/JSON export
src/vertex-client.ts   ← Unified Vertex AI client (routes to Gemini/ChatGPT/Claude)
results/raw.jsonl      ← Raw response log
results/scored.json    ← Scored results
results/report.xlsx    ← Final matrix
```

### 7.3 Vertex Client Interface

The Vertex client should expose a single function that abstracts over model differences:

```typescript
type VertexLLMCall = (
  modelId: string,
  prompt: { system: string; user: string },
  config: { temperature: number }
) => Promise<string>;
```

This keeps the generation module model-agnostic. The Vertex client handles any model-specific request formatting internally.

### 7.4 Resumability

Before making an API call, check the raw JSONL log for an existing entry with the same (probe_type, brand, model, temperature, repetition) tuple. If found, skip. This makes the pipeline idempotent and crash-safe.

### 7.5 Parallelism

Run API calls concurrently per model (respecting rate limits) but sequentially across models to avoid cross-contamination of rate limit budgets. A concurrency limit of 3–5 per model is a reasonable default.

---

## 8. Extensibility

### 8.1 Adding Brands

Add entries to the `brands` array in config. All prompts auto-populate via the `{{BRAND}}` template. Pairwise comparisons scale as N(N-1)/2.

### 8.2 Adding Models

Register a new model entry in the config `models` array with its Vertex model ID. The Vertex client routes the call automatically.

### 8.3 Adding Probe Types

Define a new entry in the `prompt_battery` array with `prompt_template`, `response_schema`, and `scoring_function`. The generation module picks it up automatically. The scoring module dispatches to the appropriate function based on `probe_type`.

### 8.4 Adding Verticals

The entire system is vertical-agnostic. To switch verticals: change the brand list, update attribute names if desired, and the `{{VERTICAL}}` placeholder handles the rest.

---

## 9. Example Output Structure

The final XLSX report should contain the following sheets:

| Sheet Name | Contents |
|---|---|
| \<Model A Label\> | Brand × Dimension matrix for that model. Mean scores with SD in parentheses. |
| \<Model B Label\> | Same format, one sheet per model in the config. |
| \<Model C Label\> | Same. |
| Pairwise Rankings | Win rates per brand per dimension across all models. |
| Category Recall | Brand salience scores per model. |
| Narrative Scores | Decomposed evaluation scores per brand per model. |
| Derived Metrics | Perception confidence, cross-model consensus, distinctiveness index. |
| Raw Config | Snapshot of the config object used for this run (reproducibility). |

---

## 10. Resolved Design Decisions

1. **Text embeddings on narrative outputs:** Out of scope. Embedding models typically lag a few releases behind the frontier generation models, limiting their usefulness for capturing current model perception. Can be revisited in a later investigation.
2. **Scoring LLM for probe 3.6:** Use a single fixed model for all narrative evaluations, regardless of which model generated the narrative. This provides a stable evaluation baseline and avoids conflating generation quality with self-evaluation tendencies.
3. **Recommendation context probe:** Deferred to Phase 2 (see below).
4. **Output format:** Phase 1 produces both the XLSX report and a web dashboard for interactive exploration.

---

## 11. Web Dashboard

The output module should generate a static web dashboard (single HTML file or lightweight client-side app) that visualizes the results interactively. This is in addition to the XLSX export, not a replacement.

### 11.1 Dashboard Views

- **Attribute radar charts:** One per brand, overlaying all models. Allows visual comparison of how each model perceives a brand's attribute profile.
- **Cross-brand comparison:** Side-by-side bar charts for a selected dimension across all brands and models.
- **Pairwise heatmap:** Matrix showing win rates for each brand pair on each dimension.
- **Category recall table:** Rank and salience score per brand per model.
- **Narrative scorecard:** Decomposed evaluation results with the binary criteria as checkmarks/crosses.
- **Derived metrics summary:** Perception confidence, cross-model consensus, and distinctiveness index displayed as summary cards or small multiples.

### 11.2 Interactivity

The dashboard should support filtering by model and by brand. It should load the scored JSON results file directly (no backend required). A lightweight charting library (e.g., Recharts, Chart.js, or D3) is sufficient.

---

## 12. Phase 2 Roadmap

The following additions are scoped for a second iteration after Phase 1 results are validated:

- **Recommendation context probe:** Give the model a persona (e.g., "budget-conscious college student," "luxury-oriented professional") and ask which brand it would recommend. Vary the persona systematically to map each brand's perceived target market fit.
- **Embedding-space brand similarity:** Compute text embeddings on narrative outputs and measure cosine similarity between brands. Also embed against brand self-image copy (from marketing materials) to quantify the self-image gap via embedding distance.
- **Temporal tracking:** Re-run the full battery periodically (e.g., after major model updates) to track how brand perception shifts as training data evolves.