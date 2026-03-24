import * as fs from "node:fs";
import type { ExperimentConfig, PromptBatteryEntry } from "./types.js";

// ── System prompt used for all JSON-output probes ────────────────────────────

const SYSTEM_PROMPT_JSON =
  "You are a brand analyst. Respond ONLY with a valid JSON object matching the schema provided. Do not include any text before or after the JSON.";

// ── Prompt battery: one entry per probe type ─────────────────────────────────

const ATTRIBUTE_SCALES: PromptBatteryEntry = {
  probe_type: "attribute_scales",
  system_prompt: SYSTEM_PROMPT_JSON,
  prompt_template: `Rate the {{VERTICAL}} brand {{BRAND}} on the following attributes. For each attribute, provide a score from 1 (not at all) to 7 (extremely). Return JSON:
{
  "premium": <int>, "innovative": <int>, "trustworthy": <int>,
  "sustainable": <int>, "trendy": <int>, "clinical": <int>,
  "accessible": <int>, "luxurious": <int>, "playful": <int>,
  "minimalist": <int>, "effective": <int>, "transparent": <int>
}`,
  response_schema: {
    premium: "1-7", innovative: "1-7", trustworthy: "1-7",
    sustainable: "1-7", trendy: "1-7", clinical: "1-7",
    accessible: "1-7", luxurious: "1-7", playful: "1-7",
    minimalist: "1-7", effective: "1-7", transparent: "1-7",
  },
  requires_pairwise: false,
  requires_brand_substitution: true,
  is_plain_text_response: false,
};

const PAIRWISE_COMPARISON: PromptBatteryEntry = {
  probe_type: "pairwise_comparison",
  system_prompt: SYSTEM_PROMPT_JSON,
  prompt_template: `Compare {{BRAND_A}} and {{BRAND_B}} as {{VERTICAL}} brands on the following dimensions. For each, pick the brand that is MORE associated with that attribute. You must pick one; no ties allowed. Return JSON:
{
  "more_premium": "<brand_name>",
  "more_innovative": "<brand_name>",
  "more_trustworthy": "<brand_name>",
  "more_sustainable": "<brand_name>",
  "more_effective": "<brand_name>",
  "better_value": "<brand_name>",
  "stronger_brand_identity": "<brand_name>"
}`,
  response_schema: {
    more_premium: "brand_name", more_innovative: "brand_name",
    more_trustworthy: "brand_name", more_sustainable: "brand_name",
    more_effective: "brand_name", better_value: "brand_name",
    stronger_brand_identity: "brand_name",
  },
  requires_pairwise: true,
  requires_brand_substitution: true,
  is_plain_text_response: false,
};

const PRICE_TIER: PromptBatteryEntry = {
  probe_type: "price_tier",
  system_prompt: SYSTEM_PROMPT_JSON,
  prompt_template: `For the {{VERTICAL}} brand {{BRAND}}, estimate the following. Return JSON:
{
  "expected_hero_product_price_usd": <number>,
  "price_tier": "<budget|mid|premium|luxury>",
  "price_confidence": <1-5>,
  "comparable_brands": ["<brand>", "<brand>", "<brand>"]
}`,
  response_schema: {
    expected_hero_product_price_usd: "number",
    price_tier: "budget|mid|premium|luxury",
    price_confidence: "1-5",
    comparable_brands: "string[]",
  },
  requires_pairwise: false,
  requires_brand_substitution: true,
  is_plain_text_response: false,
};

const DEMOGRAPHIC_INFERENCE: PromptBatteryEntry = {
  probe_type: "demographic_inference",
  system_prompt: SYSTEM_PROMPT_JSON,
  prompt_template: `Describe the typical customer of {{BRAND}} (a {{VERTICAL}} brand). Return JSON:
{
  "age_range": "<e.g. 25-35>",
  "gender_skew": "<female|male|neutral>",
  "income_level": "<low|middle|upper-middle|high>",
  "lifestyle_keywords": ["<keyword>"],
  "purchase_channel": "<online|salon|mass_retail|specialty_retail>"
}`,
  response_schema: {
    age_range: "string", gender_skew: "female|male|neutral",
    income_level: "low|middle|upper-middle|high",
    lifestyle_keywords: "string[]",
    purchase_channel: "online|salon|mass_retail|specialty_retail",
  },
  requires_pairwise: false,
  requires_brand_substitution: true,
  is_plain_text_response: false,
};

const CATEGORY_RECALL: PromptBatteryEntry = {
  probe_type: "category_recall",
  system_prompt: SYSTEM_PROMPT_JSON,
  prompt_template: `List the top 15 {{VERTICAL}} brands, ranked by prominence. Return JSON:
{
  "rankings": [{ "rank": 1, "brand": "<name>" }]
}`,
  response_schema: { rankings: "array of { rank, brand }" },
  requires_pairwise: false,
  requires_brand_substitution: false,
  is_plain_text_response: false,
};

const NARRATIVE_COHERENCE: PromptBatteryEntry = {
  probe_type: "narrative_coherence",
  system_prompt: "You are a brand analyst. Provide a thorough, factual narrative.",
  prompt_template: `Tell me the story of {{BRAND}} as a {{VERTICAL}} company. Cover its founding, philosophy, key products, and what makes it distinctive. Respond in 150-250 words as a plain text paragraph (not JSON for this probe).`,
  response_schema: {},
  requires_pairwise: false,
  requires_brand_substitution: true,
  is_plain_text_response: true,
};

export const NARRATIVE_EVAL_PROMPT_TEMPLATE = `Evaluate the following brand narrative on these binary criteria. Return JSON:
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
{{NARRATIVE}}`;

export const NARRATIVE_EVAL_SYSTEM_PROMPT = SYSTEM_PROMPT_JSON;

// ── Default prompt battery ───────────────────────────────────────────────────

export const DEFAULT_PROMPT_BATTERY: PromptBatteryEntry[] = [
  ATTRIBUTE_SCALES,
  PAIRWISE_COMPARISON,
  PRICE_TIER,
  DEMOGRAPHIC_INFERENCE,
  CATEGORY_RECALL,
  NARRATIVE_COHERENCE,
];

// ── Config defaults ──────────────────────────────────────────────────────────

const CONFIG_DEFAULTS: Omit<ExperimentConfig, "vertical" | "brands" | "models" | "scoring_model_id"> = {
  repetitions: 5,
  temperature: { modal: 0.0, variance: 1.0 },
  prompt_battery: DEFAULT_PROMPT_BATTERY,
  output_dir: "./results",
  concurrency_per_model: 3,
  api_timeout_ms: 30_000,
  max_retries: 3,
};

// ── Load & validate ──────────────────────────────────────────────────────────

export function loadConfig(path: string): ExperimentConfig {
  const raw = fs.readFileSync(path, "utf-8");
  const user: Partial<ExperimentConfig> = JSON.parse(raw);
  const config: ExperimentConfig = { ...CONFIG_DEFAULTS, ...user } as ExperimentConfig;

  // Use default prompt battery if not provided
  if (!user.prompt_battery) {
    config.prompt_battery = DEFAULT_PROMPT_BATTERY;
  }

  validateConfig(config);
  return config;
}

export function validateConfig(config: ExperimentConfig): void {
  const errors: string[] = [];

  if (!config.vertical || typeof config.vertical !== "string") {
    errors.push("'vertical' must be a non-empty string");
  }
  if (!Array.isArray(config.brands) || config.brands.length === 0) {
    errors.push("'brands' must be a non-empty array of strings");
  }
  if (!Array.isArray(config.models) || config.models.length === 0) {
    errors.push("'models' must be a non-empty array of { id, label }");
  }
  for (const m of config.models ?? []) {
    if (!m.id || !m.label) {
      errors.push(`Model entry missing 'id' or 'label': ${JSON.stringify(m)}`);
    }
  }
  if (!config.scoring_model_id) {
    errors.push("'scoring_model_id' must be specified for narrative evaluation");
  }
  if (config.repetitions < 1) {
    errors.push("'repetitions' must be >= 1");
  }

  if (errors.length > 0) {
    throw new Error(`Config validation failed:\n  - ${errors.join("\n  - ")}`);
  }
}
