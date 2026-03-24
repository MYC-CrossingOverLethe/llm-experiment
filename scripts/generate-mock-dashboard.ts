/**
 * Generates a dashboard.html with realistic mock data for preview purposes.
 * Run with: npx ts-node --esm scripts/generate-mock-dashboard.ts
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { loadConfig } from "../src/config.js";
import { writeDashboard, writeJSON, writeRunsManifest } from "../src/output.js";
import type { AggregatedResults, BrandModelAggregate, PairwiseWinRates, CategoryRecallResult, RunsManifest, RunMeta } from "../src/types.js";

const config = loadConfig("./experiment-config.json");

// ── Mock attribute profiles (realistic skincare perceptions) ─────────────────

const brandProfiles: Record<string, Record<string, { mean: number; sd: number }>> = {
  CeraVe: {
    premium: { mean: 3.2, sd: 0.4 }, innovative: { mean: 4.0, sd: 0.5 },
    trustworthy: { mean: 6.2, sd: 0.3 }, sustainable: { mean: 3.8, sd: 0.6 },
    trendy: { mean: 4.5, sd: 0.7 }, clinical: { mean: 6.5, sd: 0.2 },
    accessible: { mean: 6.8, sd: 0.2 }, luxurious: { mean: 2.0, sd: 0.3 },
    playful: { mean: 2.5, sd: 0.5 }, minimalist: { mean: 5.5, sd: 0.4 },
    effective: { mean: 6.0, sd: 0.3 }, transparent: { mean: 5.8, sd: 0.4 },
  },
  "The Ordinary": {
    premium: { mean: 3.5, sd: 0.5 }, innovative: { mean: 6.0, sd: 0.3 },
    trustworthy: { mean: 5.5, sd: 0.5 }, sustainable: { mean: 4.2, sd: 0.6 },
    trendy: { mean: 6.2, sd: 0.4 }, clinical: { mean: 5.8, sd: 0.3 },
    accessible: { mean: 6.5, sd: 0.3 }, luxurious: { mean: 2.2, sd: 0.4 },
    playful: { mean: 2.0, sd: 0.3 }, minimalist: { mean: 6.8, sd: 0.2 },
    effective: { mean: 5.5, sd: 0.5 }, transparent: { mean: 6.5, sd: 0.3 },
  },
  "Drunk Elephant": {
    premium: { mean: 6.2, sd: 0.3 }, innovative: { mean: 5.5, sd: 0.4 },
    trustworthy: { mean: 5.0, sd: 0.6 }, sustainable: { mean: 4.8, sd: 0.5 },
    trendy: { mean: 6.5, sd: 0.3 }, clinical: { mean: 3.5, sd: 0.5 },
    accessible: { mean: 3.0, sd: 0.4 }, luxurious: { mean: 6.0, sd: 0.3 },
    playful: { mean: 6.2, sd: 0.4 }, minimalist: { mean: 3.0, sd: 0.5 },
    effective: { mean: 5.2, sd: 0.5 }, transparent: { mean: 5.0, sd: 0.6 },
  },
};

// Add some model-level variation
function jitter(base: number, range: number): number {
  return Math.max(1, Math.min(7, base + (Math.random() - 0.5) * range));
}

// ── Build mock aggregates ────────────────────────────────────────────────────

const brand_model_aggregates: BrandModelAggregate[] = [];

for (const brand of config.brands) {
  for (const model of config.models) {
    const profile = brandProfiles[brand];
    const modelJitter = model.id.includes("gemini") ? 0.3 : -0.2;

    const attribute_scales: Record<string, { mean: number; sd: number; modal_value: number | null; values: number[] }> = {};
    for (const [dim, stats] of Object.entries(profile)) {
      const m = Math.round((stats.mean + modelJitter) * 100) / 100;
      attribute_scales[dim] = {
        mean: Math.max(1, Math.min(7, m)),
        sd: stats.sd,
        modal_value: Math.round(m),
        values: Array.from({ length: 5 }, () => Math.round(jitter(m, stats.sd * 2))),
      };
    }

    brand_model_aggregates.push({
      brand,
      model: model.id,
      attribute_scales,
      price_tier: {
        mean_price: brand === "CeraVe" ? 16.5 : brand === "The Ordinary" ? 8.0 : 68.0,
        price_sd: brand === "CeraVe" ? 2.1 : brand === "The Ordinary" ? 1.5 : 12.0,
        modal_price: brand === "CeraVe" ? 15.0 : brand === "The Ordinary" ? 7.0 : 65.0,
        tier_ordinal_mean: brand === "CeraVe" ? 2.0 : brand === "The Ordinary" ? 1.8 : 3.4,
        comparable_brands: [
          brand === "CeraVe" ? ["Cetaphil", "La Roche-Posay", "Vanicream"] :
          brand === "The Ordinary" ? ["INKEY List", "CeraVe", "Revolution"] :
          ["Tatcha", "Sunday Riley", "Herbivore"],
        ],
      },
      demographic: {
        age_midpoint_mean: brand === "CeraVe" ? 30 : brand === "The Ordinary" ? 25 : 32,
        income_ordinal_mean: brand === "CeraVe" ? 2.2 : brand === "The Ordinary" ? 2.0 : 3.5,
        gender_skew_mode: "female",
        lifestyle_keywords: [
          brand === "CeraVe" ? ["practical", "dermatologist-recommended", "no-fuss"] :
          brand === "The Ordinary" ? ["ingredient-savvy", "budget-conscious", "skincare-obsessed"] :
          ["wellness", "instagram", "self-care", "luxury"],
        ],
        purchase_channel_mode: brand === "Drunk Elephant" ? "specialty_retail" : "mass_retail",
      },
      narrative_coherence: {
        mean_score: brand === "CeraVe" ? 7.8 : brand === "The Ordinary" ? 8.2 : 6.5,
        sd: brand === "CeraVe" ? 0.8 : brand === "The Ordinary" ? 0.6 : 1.2,
        modal_score: brand === "CeraVe" ? 8 : brand === "The Ordinary" ? 9 : 7,
        detail_rates: {
          mentions_founder_by_name: brand === "The Ordinary" ? 0.9 : brand === "CeraVe" ? 0.3 : 0.7,
          describes_specific_philosophy: 0.85,
          names_specific_product: brand === "CeraVe" ? 0.95 : 0.8,
          references_specific_ingredient_or_technology: brand === "CeraVe" ? 0.9 : 0.7,
          articulates_clear_differentiator: 0.8,
          contains_likely_hallucination: brand === "Drunk Elephant" ? 0.3 : 0.1,
        },
      },
    });
  }
}

// ── Mock pairwise win rates ──────────────────────────────────────────────────

const pairwise_win_rates: PairwiseWinRates[] = [];
for (const model of config.models) {
  pairwise_win_rates.push(
    { brand: "CeraVe", model: model.id, dimensions: { more_premium: 0.2, more_innovative: 0.35, more_trustworthy: 0.75, more_sustainable: 0.4, more_effective: 0.65, better_value: 0.85, stronger_brand_identity: 0.5 }, unstable_dimensions: [] },
    { brand: "The Ordinary", model: model.id, dimensions: { more_premium: 0.15, more_innovative: 0.7, more_trustworthy: 0.45, more_sustainable: 0.45, more_effective: 0.4, better_value: 0.9, stronger_brand_identity: 0.55 }, unstable_dimensions: ["more_sustainable"] },
    { brand: "Drunk Elephant", model: model.id, dimensions: { more_premium: 0.9, more_innovative: 0.5, more_trustworthy: 0.35, more_sustainable: 0.55, more_effective: 0.45, better_value: 0.1, stronger_brand_identity: 0.7 }, unstable_dimensions: [] },
  );
}

// ── Mock category recall ─────────────────────────────────────────────────────

const category_recall: CategoryRecallResult[] = [];
for (const model of config.models) {
  category_recall.push(
    { model: model.id, brand: "CeraVe", salience_score: 0.8, rank: 4, appearances: 6 },
    { model: model.id, brand: "The Ordinary", salience_score: 0.667, rank: 6, appearances: 5 },
    { model: model.id, brand: "Drunk Elephant", salience_score: 0.6, rank: 7, appearances: 5 },
  );
}

// ── Derived metrics ──────────────────────────────────────────────────────────

const ATTR_KEYS = Object.keys(brandProfiles["CeraVe"]);

const perception_confidence: Record<string, Record<string, Record<string, number>>> = {};
for (const agg of brand_model_aggregates) {
  if (!perception_confidence[agg.model]) perception_confidence[agg.model] = {};
  if (!perception_confidence[agg.model][agg.brand]) perception_confidence[agg.model][agg.brand] = {};
  for (const [dim, stats] of Object.entries(agg.attribute_scales)) {
    perception_confidence[agg.model][agg.brand][dim] = stats.sd;
  }
}

const cross_model_consensus: Record<string, Record<string, number>> = {};
for (const brand of config.brands) {
  cross_model_consensus[brand] = {};
  for (const dim of ATTR_KEYS) {
    const means = config.models.map(m => {
      const agg = brand_model_aggregates.find(a => a.brand === brand && a.model === m.id);
      return agg?.attribute_scales[dim]?.mean ?? 0;
    });
    const avg = means.reduce((a, b) => a + b, 0) / means.length;
    cross_model_consensus[brand][dim] = means.reduce((s, v) => s + (v - avg) ** 2, 0) / Math.max(1, means.length - 1);
  }
}

const brand_distinctiveness: Record<string, number> = {};
for (const model of config.models) {
  const modelAggs = brand_model_aggregates.filter(a => a.model === model.id);
  let total = 0, pairs = 0;
  for (let i = 0; i < modelAggs.length; i++) {
    for (let j = i + 1; j < modelAggs.length; j++) {
      let diff = 0;
      for (const dim of ATTR_KEYS) {
        diff += Math.abs((modelAggs[i].attribute_scales[dim]?.mean ?? 0) - (modelAggs[j].attribute_scales[dim]?.mean ?? 0));
      }
      total += diff / ATTR_KEYS.length;
      pairs++;
    }
  }
  brand_distinctiveness[model.id] = pairs > 0 ? total / pairs : 0;
}

// ── Assemble & write ─────────────────────────────────────────────────────────

// ── Create mock run ──────────────────────────────────────────────────────────

const mockRunId = "mock-" + new Date().toISOString().replace(/[:.]/g, "-").replace("Z", "");
const mockRunDir = path.join(config.output_dir, mockRunId);

const results: AggregatedResults = {
  run_id: mockRunId,
  config,
  brand_model_aggregates,
  pairwise_win_rates,
  category_recall,
  derived_metrics: { perception_confidence, cross_model_consensus, brand_distinctiveness },
};

// Create run directory and write results there
fs.mkdirSync(mockRunDir, { recursive: true });
writeJSON(results, { ...config, output_dir: mockRunDir });

// Create/update runs manifest
const manifestPath = path.join(config.output_dir, "runs.json");
let manifest: RunsManifest = { runs: [] };
if (fs.existsSync(manifestPath)) {
  manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
}

const runMeta: RunMeta = {
  run_id: mockRunId,
  timestamp: new Date().toISOString(),
  vertical: config.vertical,
  brands: config.brands,
  models: config.models.map(m => m.label),
  status: "completed",
  task_count: 0,
  run_dir: mockRunId,
};
manifest.runs.push(runMeta);

// Write manifest and dashboard to results root
writeRunsManifest(manifest, config.output_dir);
writeDashboard(results, config, manifest);
console.log(`Mock run ${mockRunId} created at ${mockRunDir}/`);
console.log("Dashboard at results/dashboard.html");
