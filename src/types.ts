// ── Probe types ──────────────────────────────────────────────────────────────

export type ProbeType =
  | "attribute_scales"
  | "pairwise_comparison"
  | "price_tier"
  | "demographic_inference"
  | "category_recall"
  | "narrative_coherence"
  | "narrative_coherence_eval";

// ── Config types ─────────────────────────────────────────────────────────────

export interface ModelConfig {
  id: string;
  label: string;
}

export interface TemperatureConfig {
  modal: number;
  variance: number;
}

export interface PromptBatteryEntry {
  probe_type: ProbeType;
  prompt_template: string;
  system_prompt: string;
  response_schema: Record<string, string>;
  requires_pairwise: boolean;
  requires_brand_substitution: boolean;
  is_plain_text_response: boolean;
}

export interface ExperimentConfig {
  vertical: string;
  brands: string[];
  models: ModelConfig[];
  repetitions: number;
  temperature: TemperatureConfig;
  prompt_battery: PromptBatteryEntry[];
  output_dir: string;
  scoring_model_id: string;
  concurrency_per_model: number;
  api_timeout_ms: number;
  max_retries: number;
}

// ── Execution types ──────────────────────────────────────────────────────────

export interface TaskKey {
  probe_type: ProbeType;
  brand: string;           // "BrandA|BrandB" for pairwise
  model: string;
  temperature: number;
  repetition: number;
}

export function serializeTaskKey(k: TaskKey): string {
  return `${k.probe_type}|${k.brand}|${k.model}|${k.temperature}|${k.repetition}`;
}

export interface RawResponseRecord {
  id: string;
  timestamp: string;
  probe_type: ProbeType;
  brand: string;
  model: string;
  temperature: number;
  repetition: number;
  prompt: string;
  raw_response: string;
  parsed_response: Record<string, unknown> | null;
  parse_success: boolean;
  latency_ms: number;
}

export interface ScoredResult extends RawResponseRecord {
  scores: Record<string, number | string | boolean | null>;
  meta: {
    is_modal: boolean;
    variance_group: string;
  };
}

// ── Aggregation types ────────────────────────────────────────────────────────

export interface DimensionStats {
  mean: number;
  sd: number;
  modal_value: number | null;
  values: number[];
}

export interface BrandModelAggregate {
  brand: string;
  model: string;
  attribute_scales: Record<string, DimensionStats>;
  price_tier: {
    mean_price: number;
    price_sd: number;
    modal_price: number | null;
    tier_ordinal_mean: number;
    comparable_brands: string[][];
  } | null;
  demographic: {
    age_midpoint_mean: number;
    income_ordinal_mean: number;
    gender_skew_mode: string;
    lifestyle_keywords: string[][];
    purchase_channel_mode: string;
  } | null;
  narrative_coherence: {
    mean_score: number;
    sd: number;
    modal_score: number | null;
    detail_rates: Record<string, number>;
  } | null;
}

export interface PairwiseWinRates {
  brand: string;
  model: string;
  dimensions: Record<string, number>;  // win rate 0-1 per dimension
  unstable_dimensions: string[];
}

export interface CategoryRecallResult {
  model: string;
  brand: string;
  salience_score: number;         // 0-1
  rank: number | null;            // null if absent
  appearances: number;            // out of total reps
}

export interface AggregatedResults {
  run_id: string;
  config: ExperimentConfig;
  brand_model_aggregates: BrandModelAggregate[];
  pairwise_win_rates: PairwiseWinRates[];
  category_recall: CategoryRecallResult[];
  derived_metrics: {
    perception_confidence: Record<string, Record<string, Record<string, number>>>;  // model > brand > dimension > SD
    cross_model_consensus: Record<string, Record<string, number>>;  // brand > dimension > variance
    brand_distinctiveness: Record<string, number>;  // model > index
  };
}

// ── Run management ───────────────────────────────────────────────────────────

export interface RunMeta {
  run_id: string;
  timestamp: string;
  vertical: string;
  brands: string[];
  models: string[];     // model labels
  status: "running" | "completed" | "failed";
  task_count: number;
  run_dir: string;       // relative to results root, e.g. "2026-03-10T15-30-00"
}

export interface RunsManifest {
  runs: RunMeta[];
}
