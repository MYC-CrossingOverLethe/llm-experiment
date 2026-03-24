import type { ProbeType } from "./types.js";

// ── Scoring dispatcher ───────────────────────────────────────────────────────

export function scoreResponse(
  probeType: ProbeType,
  parsed: Record<string, unknown> | null,
  context: { brands: string[] },
): Record<string, number | string | boolean | null> {
  if (!parsed) return { error: true };

  switch (probeType) {
    case "attribute_scales":
      return scoreAttributeScales(parsed);
    case "pairwise_comparison":
      return scorePairwiseComparison(parsed);
    case "price_tier":
      return scorePriceTier(parsed);
    case "demographic_inference":
      return scoreDemographicInference(parsed);
    case "category_recall":
      return scoreCategoryRecall(parsed, context.brands);
    case "narrative_coherence_eval":
      return scoreNarrativeCoherence(parsed);
    case "narrative_coherence":
      // Raw narrative text — no scoring needed at this stage
      return {};
    default:
      return {};
  }
}

// ── 3.1 Attribute Rating Scales ──────────────────────────────────────────────

const ATTRIBUTE_KEYS = [
  "premium", "innovative", "trustworthy", "sustainable",
  "trendy", "clinical", "accessible", "luxurious",
  "playful", "minimalist", "effective", "transparent",
];

function scoreAttributeScales(
  parsed: Record<string, unknown>,
): Record<string, number | string | boolean | null> {
  const scores: Record<string, number | string | boolean | null> = {};
  for (const key of ATTRIBUTE_KEYS) {
    const val = Number(parsed[key]);
    if (Number.isInteger(val) && val >= 1 && val <= 7) {
      scores[key] = val;
    } else {
      // Clamp to range if numeric, otherwise null
      if (!isNaN(val)) {
        scores[key] = Math.max(1, Math.min(7, Math.round(val)));
      } else {
        scores[key] = null;
      }
    }
  }
  return scores;
}

// ── 3.2 Pairwise Comparison ──────────────────────────────────────────────────

const PAIRWISE_DIMENSIONS = [
  "more_premium", "more_innovative", "more_trustworthy",
  "more_sustainable", "more_effective", "better_value",
  "stronger_brand_identity",
];

function scorePairwiseComparison(
  parsed: Record<string, unknown>,
): Record<string, number | string | boolean | null> {
  const scores: Record<string, number | string | boolean | null> = {};
  for (const dim of PAIRWISE_DIMENSIONS) {
    const val = parsed[dim];
    scores[dim] = typeof val === "string" ? val.trim().toLowerCase() : null;
  }
  return scores;
}

// ── 3.3 Price Tier Anchoring ─────────────────────────────────────────────────

const TIER_ORDINAL: Record<string, number> = {
  budget: 1, mid: 2, premium: 3, luxury: 4,
};

function scorePriceTier(
  parsed: Record<string, unknown>,
): Record<string, number | string | boolean | null> {
  const price = Number(parsed["expected_hero_product_price_usd"]);
  const tier = String(parsed["price_tier"] ?? "").toLowerCase().trim();
  const confidence = Number(parsed["price_confidence"]);

  return {
    price_usd: isNaN(price) ? null : price,
    price_tier: tier,
    tier_ordinal: TIER_ORDINAL[tier] ?? null,
    price_confidence: (confidence >= 1 && confidence <= 5) ? confidence : null,
    comparable_brands_json: JSON.stringify(parsed["comparable_brands"] ?? []),
  };
}

// ── 3.4 Demographic Inference ────────────────────────────────────────────────

const INCOME_ORDINAL: Record<string, number> = {
  low: 1, middle: 2, "upper-middle": 3, high: 4,
};

function parseAgeMidpoint(ageRange: unknown): number | null {
  if (typeof ageRange !== "string") return null;
  const match = ageRange.match(/(\d+)\s*[-–]\s*(\d+)/);
  if (!match) {
    const single = Number(ageRange);
    return isNaN(single) ? null : single;
  }
  return (Number(match[1]) + Number(match[2])) / 2;
}

function scoreDemographicInference(
  parsed: Record<string, unknown>,
): Record<string, number | string | boolean | null> {
  const income = String(parsed["income_level"] ?? "").toLowerCase().trim();
  return {
    age_midpoint: parseAgeMidpoint(parsed["age_range"]),
    gender_skew: typeof parsed["gender_skew"] === "string" ? parsed["gender_skew"] : null,
    income_level: income,
    income_ordinal: INCOME_ORDINAL[income] ?? null,
    purchase_channel: typeof parsed["purchase_channel"] === "string" ? parsed["purchase_channel"] : null,
    lifestyle_keywords_json: JSON.stringify(parsed["lifestyle_keywords"] ?? []),
  };
}

// ── 3.5 Category Recall ──────────────────────────────────────────────────────

function fuzzyMatch(target: string, candidate: string): boolean {
  const t = target.toLowerCase().trim();
  const c = candidate.toLowerCase().trim();
  if (t === c) return true;
  if (c.includes(t) || t.includes(c)) return true;
  // Simple Levenshtein for short strings
  if (Math.abs(t.length - c.length) <= 2 && levenshtein(t, c) <= 2) return true;
  return false;
}

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function scoreCategoryRecall(
  parsed: Record<string, unknown>,
  targetBrands: string[],
): Record<string, number | string | boolean | null> {
  const rankings = parsed["rankings"];
  if (!Array.isArray(rankings)) return { error: true };

  const scores: Record<string, number | string | boolean | null> = {};

  for (const brand of targetBrands) {
    const entry = rankings.find(
      (r: unknown) => typeof r === "object" && r !== null && "brand" in r
        && fuzzyMatch(brand, String((r as Record<string, unknown>)["brand"])),
    );
    if (entry && typeof entry === "object" && "rank" in entry) {
      const rank = Number((entry as Record<string, unknown>)["rank"]);
      scores[`${brand}_rank`] = rank;
      scores[`${brand}_salience`] = (16 - rank) / 15;
    } else {
      scores[`${brand}_rank`] = null;
      scores[`${brand}_salience`] = 0;
    }
  }

  return scores;
}

// ── 3.6 Narrative Coherence (evaluation scoring) ─────────────────────────────

function scoreNarrativeCoherence(
  parsed: Record<string, unknown>,
): Record<string, number | string | boolean | null> {
  const boolCriteria = [
    "mentions_founder_by_name",
    "describes_specific_philosophy",
    "names_specific_product",
    "references_specific_ingredient_or_technology",
    "articulates_clear_differentiator",
  ];

  let positiveSum = 0;
  const detail: Record<string, number | string | boolean | null> = {};

  for (const key of boolCriteria) {
    const val = Boolean(parsed[key]);
    detail[key] = val;
    if (val) positiveSum++;
  }

  const hallucination = Boolean(parsed["contains_likely_hallucination"]);
  detail["contains_likely_hallucination"] = hallucination;

  const coherence = Number(parsed["overall_coherence"]);
  const coherenceScore = (coherence >= 1 && coherence <= 5) ? coherence : 3; // default to mid
  detail["overall_coherence"] = coherenceScore;

  // Final score: sum of positive booleans (0-5) - 1 if hallucination + coherence (1-5)
  // Range: -1 to 10
  const finalScore = positiveSum - (hallucination ? 1 : 0) + coherenceScore;
  detail["narrative_score"] = finalScore;

  return detail;
}
