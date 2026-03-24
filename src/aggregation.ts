import type {
  ExperimentConfig, ScoredResult, AggregatedResults,
  BrandModelAggregate, PairwiseWinRates, CategoryRecallResult,
  DimensionStats,
} from "./types.js";

// ── Helpers ──────────────────────────────────────────────────────────────────

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function sd(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function mode<T>(values: T[]): T | null {
  if (values.length === 0) return null;
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: T = values[0];
  let bestCount = 0;
  for (const [v, c] of counts) {
    if (c > bestCount) { best = v; bestCount = c; }
  }
  return best;
}

function groupBy<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return groups;
}

function dimStats(values: number[], modalValue: number | null): DimensionStats {
  return { mean: mean(values), sd: sd(values), modal_value: modalValue, values };
}

// ── Main aggregation ─────────────────────────────────────────────────────────

export function aggregateResults(
  scored: ScoredResult[],
  config: ExperimentConfig,
): AggregatedResults {
  const brandModelAggregates = aggregateBrandModel(scored, config);
  const pairwiseWinRates = aggregatePairwise(scored, config);
  const categoryRecall = aggregateCategoryRecall(scored, config);
  const derivedMetrics = computeDerivedMetrics(brandModelAggregates, config);

  return {
    run_id: "",  // Populated by caller
    config,
    brand_model_aggregates: brandModelAggregates,
    pairwise_win_rates: pairwiseWinRates,
    category_recall: categoryRecall,
    derived_metrics: derivedMetrics,
  };
}

// ── Per (brand, model) aggregation ───────────────────────────────────────────

const ATTRIBUTE_KEYS = [
  "premium", "innovative", "trustworthy", "sustainable",
  "trendy", "clinical", "accessible", "luxurious",
  "playful", "minimalist", "effective", "transparent",
];

function aggregateBrandModel(
  scored: ScoredResult[],
  config: ExperimentConfig,
): BrandModelAggregate[] {
  const results: BrandModelAggregate[] = [];

  for (const brand of config.brands) {
    for (const model of config.models) {
      const subset = scored.filter(
        (s) => s.brand === brand && s.model === model.id,
      );

      // Attribute scales
      const attrResults = subset.filter((s) => s.probe_type === "attribute_scales");
      const attrVariance = attrResults.filter((s) => !s.meta.is_modal);
      const attrModal = attrResults.find((s) => s.meta.is_modal);

      const attribute_scales: Record<string, DimensionStats> = {};
      for (const key of ATTRIBUTE_KEYS) {
        const values = attrVariance
          .map((s) => s.scores[key])
          .filter((v): v is number => typeof v === "number");
        const modalVal = attrModal?.scores[key];
        attribute_scales[key] = dimStats(
          values,
          typeof modalVal === "number" ? modalVal : null,
        );
      }

      // Price tier
      const priceResults = subset.filter((s) => s.probe_type === "price_tier");
      const priceVariance = priceResults.filter((s) => !s.meta.is_modal);
      const priceModal = priceResults.find((s) => s.meta.is_modal);
      let price_tier = null;
      if (priceResults.length > 0) {
        const prices = priceVariance
          .map((s) => s.scores["price_usd"])
          .filter((v): v is number => typeof v === "number");
        const tierOrdinals = priceVariance
          .map((s) => s.scores["tier_ordinal"])
          .filter((v): v is number => typeof v === "number");
        const compBrands = priceVariance
          .map((s) => {
            try { return JSON.parse(String(s.scores["comparable_brands_json"] ?? "[]")); }
            catch { return []; }
          });

        price_tier = {
          mean_price: mean(prices),
          price_sd: sd(prices),
          modal_price: typeof priceModal?.scores["price_usd"] === "number"
            ? priceModal.scores["price_usd"] : null,
          tier_ordinal_mean: mean(tierOrdinals),
          comparable_brands: compBrands,
        };
      }

      // Demographics
      const demoResults = subset.filter((s) => s.probe_type === "demographic_inference");
      const demoVariance = demoResults.filter((s) => !s.meta.is_modal);
      let demographic = null;
      if (demoResults.length > 0) {
        const ageMidpoints = demoVariance
          .map((s) => s.scores["age_midpoint"])
          .filter((v): v is number => typeof v === "number");
        const incomeOrdinals = demoVariance
          .map((s) => s.scores["income_ordinal"])
          .filter((v): v is number => typeof v === "number");
        const genderSkews = demoVariance
          .map((s) => s.scores["gender_skew"])
          .filter((v): v is string => typeof v === "string");
        const channels = demoVariance
          .map((s) => s.scores["purchase_channel"])
          .filter((v): v is string => typeof v === "string");
        const keywords = demoVariance
          .map((s) => {
            try { return JSON.parse(String(s.scores["lifestyle_keywords_json"] ?? "[]")); }
            catch { return []; }
          });

        demographic = {
          age_midpoint_mean: mean(ageMidpoints),
          income_ordinal_mean: mean(incomeOrdinals),
          gender_skew_mode: mode(genderSkews) ?? "neutral",
          lifestyle_keywords: keywords,
          purchase_channel_mode: mode(channels) ?? "unknown",
        };
      }

      // Narrative coherence
      const narrativeEvals = scored.filter(
        (s) => s.probe_type === "narrative_coherence_eval"
          && s.brand === brand
          // Eval is done by scoring model, but brand field maps to original brand
      );
      let narrative_coherence = null;
      if (narrativeEvals.length > 0) {
        const scores = narrativeEvals
          .map((s) => s.scores["narrative_score"])
          .filter((v): v is number => typeof v === "number");
        const modalNarr = narrativeEvals.find((s) => s.meta.is_modal);

        const detailRates: Record<string, number> = {};
        const boolKeys = [
          "mentions_founder_by_name", "describes_specific_philosophy",
          "names_specific_product", "references_specific_ingredient_or_technology",
          "articulates_clear_differentiator", "contains_likely_hallucination",
        ];
        for (const key of boolKeys) {
          const vals = narrativeEvals.map((s) => s.scores[key]).filter((v) => typeof v === "boolean");
          detailRates[key] = vals.length > 0 ? vals.filter(Boolean).length / vals.length : 0;
        }

        narrative_coherence = {
          mean_score: mean(scores),
          sd: sd(scores),
          modal_score: typeof modalNarr?.scores["narrative_score"] === "number"
            ? modalNarr.scores["narrative_score"] : null,
          detail_rates: detailRates,
        };
      }

      results.push({
        brand,
        model: model.id,
        attribute_scales,
        price_tier,
        demographic,
        narrative_coherence,
      });
    }
  }

  return results;
}

// ── Pairwise win rates ───────────────────────────────────────────────────────

const PAIRWISE_DIMENSIONS = [
  "more_premium", "more_innovative", "more_trustworthy",
  "more_sustainable", "more_effective", "better_value",
  "stronger_brand_identity",
];

function aggregatePairwise(
  scored: ScoredResult[],
  config: ExperimentConfig,
): PairwiseWinRates[] {
  const pairResults = scored.filter((s) => s.probe_type === "pairwise_comparison");
  const results: PairwiseWinRates[] = [];

  for (const model of config.models) {
    const modelResults = pairResults.filter((s) => s.model === model.id);

    // Tally wins per brand per dimension
    const wins: Record<string, Record<string, number>> = {};
    const totalMatchups: Record<string, Record<string, number>> = {};

    for (const brand of config.brands) {
      wins[brand] = {};
      totalMatchups[brand] = {};
      for (const dim of PAIRWISE_DIMENSIONS) {
        wins[brand][dim] = 0;
        totalMatchups[brand][dim] = 0;
      }
    }

    for (const result of modelResults) {
      const [brandA, brandB] = result.brand.split("|");
      for (const dim of PAIRWISE_DIMENSIONS) {
        const winner = String(result.scores[dim] ?? "").toLowerCase().trim();
        if (!winner) continue;

        for (const b of [brandA, brandB]) {
          if (wins[b]) totalMatchups[b][dim]++;
        }

        // Match winner to one of the two brands
        const matchA = winner === brandA.toLowerCase();
        const matchB = winner === brandB.toLowerCase();
        if (matchA && wins[brandA]) wins[brandA][dim]++;
        if (matchB && wins[brandB]) wins[brandB][dim]++;
      }
    }

    // Detect unstable dimensions (order reversal gives different results)
    const unstableDims = new Set<string>();
    for (let i = 0; i < config.brands.length; i++) {
      for (let j = i + 1; j < config.brands.length; j++) {
        const ab = modelResults.filter((s) => s.brand === `${config.brands[i]}|${config.brands[j]}`);
        const ba = modelResults.filter((s) => s.brand === `${config.brands[j]}|${config.brands[i]}`);
        for (const dim of PAIRWISE_DIMENSIONS) {
          for (const r1 of ab) {
            for (const r2 of ba) {
              if (r1.repetition !== r2.repetition) continue;
              const w1 = String(r1.scores[dim] ?? "").toLowerCase();
              const w2 = String(r2.scores[dim] ?? "").toLowerCase();
              // If both exist and they agree on who won, stable. If they disagree, unstable.
              if (w1 && w2 && w1 === w2) {
                // Same winner regardless of order — stable
              } else if (w1 && w2) {
                unstableDims.add(dim);
              }
            }
          }
        }
      }
    }

    for (const brand of config.brands) {
      const dimensions: Record<string, number> = {};
      for (const dim of PAIRWISE_DIMENSIONS) {
        const total = totalMatchups[brand]?.[dim] ?? 0;
        dimensions[dim] = total > 0 ? (wins[brand]?.[dim] ?? 0) / total : 0;
      }
      results.push({
        brand,
        model: model.id,
        dimensions,
        unstable_dimensions: [...unstableDims],
      });
    }
  }

  return results;
}

// ── Category recall ──────────────────────────────────────────────────────────

function aggregateCategoryRecall(
  scored: ScoredResult[],
  config: ExperimentConfig,
): CategoryRecallResult[] {
  const recallResults = scored.filter((s) => s.probe_type === "category_recall");
  const results: CategoryRecallResult[] = [];

  for (const model of config.models) {
    const modelResults = recallResults.filter((s) => s.model === model.id);

    for (const brand of config.brands) {
      const saliences: number[] = [];
      const ranks: (number | null)[] = [];

      for (const r of modelResults) {
        const salience = r.scores[`${brand}_salience`];
        const rank = r.scores[`${brand}_rank`];
        if (typeof salience === "number") saliences.push(salience);
        ranks.push(typeof rank === "number" ? rank : null);
      }

      const appearances = ranks.filter((r) => r !== null).length;

      results.push({
        model: model.id,
        brand,
        salience_score: mean(saliences),
        rank: mode(ranks.filter((r): r is number => r !== null)),
        appearances,
      });
    }
  }

  return results;
}

// ── Derived metrics ──────────────────────────────────────────────────────────

function computeDerivedMetrics(
  aggregates: BrandModelAggregate[],
  config: ExperimentConfig,
): AggregatedResults["derived_metrics"] {
  // 6.1 Perception Confidence: SD per (brand, dimension, model)
  const perception_confidence: Record<string, Record<string, Record<string, number>>> = {};
  for (const agg of aggregates) {
    if (!perception_confidence[agg.model]) perception_confidence[agg.model] = {};
    if (!perception_confidence[agg.model][agg.brand]) perception_confidence[agg.model][agg.brand] = {};
    for (const [dim, stats] of Object.entries(agg.attribute_scales)) {
      perception_confidence[agg.model][agg.brand][dim] = stats.sd;
    }
  }

  // 6.2 Cross-Model Consensus: variance of mean scores across models per (brand, dimension)
  const cross_model_consensus: Record<string, Record<string, number>> = {};
  for (const brand of config.brands) {
    cross_model_consensus[brand] = {};
    for (const dim of ATTRIBUTE_KEYS) {
      const meansAcrossModels = config.models
        .map((m) => {
          const agg = aggregates.find((a) => a.brand === brand && a.model === m.id);
          return agg?.attribute_scales[dim]?.mean;
        })
        .filter((v): v is number => v !== undefined);

      if (meansAcrossModels.length > 1) {
        const m = mean(meansAcrossModels);
        const variance = meansAcrossModels.reduce((s, v) => s + (v - m) ** 2, 0) / (meansAcrossModels.length - 1);
        cross_model_consensus[brand][dim] = variance;
      } else {
        cross_model_consensus[brand][dim] = 0;
      }
    }
  }

  // 6.3 Brand Distinctiveness Index: mean absolute difference in attribute profiles between brand pairs
  const brand_distinctiveness: Record<string, number> = {};
  for (const model of config.models) {
    const modelAggs = aggregates.filter((a) => a.model === model.id);
    let totalDiff = 0;
    let pairCount = 0;

    for (let i = 0; i < modelAggs.length; i++) {
      for (let j = i + 1; j < modelAggs.length; j++) {
        let pairDiff = 0;
        for (const dim of ATTRIBUTE_KEYS) {
          const a = modelAggs[i].attribute_scales[dim]?.mean ?? 0;
          const b = modelAggs[j].attribute_scales[dim]?.mean ?? 0;
          pairDiff += Math.abs(a - b);
        }
        totalDiff += pairDiff / ATTRIBUTE_KEYS.length;
        pairCount++;
      }
    }

    brand_distinctiveness[model.id] = pairCount > 0 ? totalDiff / pairCount : 0;
  }

  return { perception_confidence, cross_model_consensus, brand_distinctiveness };
}
