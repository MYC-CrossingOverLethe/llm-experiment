import * as fs from "node:fs";
import * as path from "node:path";
import { loadConfig } from "./config.js";
import { createVertexClient } from "./vertex-client.js";
import { runGeneration } from "./generation.js";
import { scoreResponse } from "./scoring.js";
import { aggregateResults } from "./aggregation.js";
import { writeJSON, writeXLSX, writeDashboard, writeRunsManifest } from "./output.js";
import type { RawResponseRecord, ScoredResult, RunMeta, RunsManifest } from "./types.js";

// ── Run ID generation ────────────────────────────────────────────────────────

function generateRunId(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("Z", "");
}

// ── Runs manifest helpers ────────────────────────────────────────────────────

function loadRunsManifest(resultsDir: string): RunsManifest {
  const manifestPath = path.join(resultsDir, "runs.json");
  if (fs.existsSync(manifestPath)) {
    return JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  }
  return { runs: [] };
}

function saveRunsManifest(resultsDir: string, manifest: RunsManifest): void {
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, "runs.json"), JSON.stringify(manifest, null, 2));
}

// ── Load raw results from JSONL ──────────────────────────────────────────────

function loadRawResults(runDir: string): RawResponseRecord[] {
  const rawPath = path.join(runDir, "raw.jsonl");
  if (!fs.existsSync(rawPath)) {
    throw new Error(`Raw log not found at ${rawPath}. Run generation first.`);
  }
  const lines = fs.readFileSync(rawPath, "utf-8").split("\n").filter(Boolean);
  return lines.map((line) => JSON.parse(line) as RawResponseRecord);
}

// ── CLI argument parsing ─────────────────────────────────────────────────────

interface CliArgs {
  configPath: string;
  skipGeneration: boolean;
  skipDashboard: boolean;
  rerunId: string | null;  // --rerun <run_id> to re-score/re-export an old run
}

function parseArgs(): CliArgs {
  const args = process.argv.slice(2);
  let configPath = "./experiment-config.json";
  let skipGeneration = false;
  let skipDashboard = false;
  let rerunId: string | null = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--config" && args[i + 1]) {
      configPath = args[++i];
    } else if (args[i] === "--skip-generation") {
      skipGeneration = true;
    } else if (args[i] === "--skip-dashboard") {
      skipDashboard = true;
    } else if (args[i] === "--rerun" && args[i + 1]) {
      rerunId = args[++i];
      skipGeneration = true; // re-scoring only
    } else if (!args[i].startsWith("--")) {
      configPath = args[i];
    }
  }

  return { configPath, skipGeneration, skipDashboard, rerunId };
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const { configPath, skipGeneration, skipDashboard, rerunId } = parseArgs();

  console.log(`[main] Loading config from ${configPath}`);
  const config = loadConfig(configPath);

  const resultsRoot = config.output_dir;  // e.g. "./results"
  const manifest = loadRunsManifest(resultsRoot);

  // Determine run ID and directory
  let runId: string;
  let runDir: string;

  if (rerunId) {
    // Re-process an existing run
    const existingRun = manifest.runs.find((r) => r.run_id === rerunId);
    if (!existingRun) {
      console.error(`[main] Run ${rerunId} not found. Available runs:`);
      for (const r of manifest.runs) {
        console.error(`  - ${r.run_id} (${r.timestamp}, ${r.status})`);
      }
      process.exit(1);
    }
    runId = existingRun.run_id;
    runDir = path.join(resultsRoot, existingRun.run_dir);
    console.log(`[main] Re-processing run ${runId} from ${runDir}`);
  } else {
    // New run
    runId = generateRunId();
    runDir = path.join(resultsRoot, runId);
    fs.mkdirSync(runDir, { recursive: true });
    console.log(`[main] New run: ${runId}`);
  }

  console.log(
    `[main] Audit: ${config.brands.length} brands x ${config.models.length} models x ${config.prompt_battery.length} probes`,
  );
  console.log(`[main] Vertical: ${config.vertical}`);
  console.log(`[main] Brands: ${config.brands.join(", ")}`);
  console.log(`[main] Models: ${config.models.map((m) => m.label).join(", ")}`);
  console.log(`[main] Run dir: ${runDir}`);

  // Register run in manifest
  if (!rerunId) {
    const runMeta: RunMeta = {
      run_id: runId,
      timestamp: new Date().toISOString(),
      vertical: config.vertical,
      brands: config.brands,
      models: config.models.map((m) => m.label),
      status: "running",
      task_count: 0,
      run_dir: runId,
    };
    manifest.runs.push(runMeta);
    saveRunsManifest(resultsRoot, manifest);
  }

  try {
    // Stage 1: Generation
    if (!skipGeneration) {
      console.log("\n[main] === Stage 1: Generation ===");
      const callLLM = createVertexClient();
      // Pass runDir so raw.jsonl goes in the run directory
      const configWithRunDir = { ...config, output_dir: runDir };
      await runGeneration(configWithRunDir, callLLM);
    } else {
      console.log("\n[main] === Stage 1: Generation (skipped) ===");
    }

    // Stage 2: Scoring
    console.log("\n[main] === Stage 2: Scoring ===");
    const rawResults = loadRawResults(runDir);
    console.log(`[scoring] Processing ${rawResults.length} raw records`);

    const scoredResults: ScoredResult[] = rawResults.map((r) => ({
      ...r,
      scores: scoreResponse(r.probe_type, r.parsed_response, { brands: config.brands }),
      meta: {
        is_modal: r.temperature === config.temperature.modal,
        variance_group: `rep_${r.repetition}`,
      },
    }));

    console.log(`[scoring] Scored ${scoredResults.length} records`);

    // Stage 3: Aggregation
    console.log("\n[main] === Stage 3: Aggregation ===");
    const aggregated = aggregateResults(scoredResults, config);
    // Attach run_id
    aggregated.run_id = runId;
    console.log(`[aggregation] ${aggregated.brand_model_aggregates.length} brand-model aggregates`);
    console.log(`[aggregation] ${aggregated.pairwise_win_rates.length} pairwise win rate entries`);
    console.log(`[aggregation] ${aggregated.category_recall.length} category recall entries`);

    // Stage 4: Output (into run dir)
    console.log("\n[main] === Stage 4: Output ===");
    const outputConfig = { ...config, output_dir: runDir };
    writeJSON(aggregated, outputConfig);
    writeXLSX(aggregated, outputConfig);

    // Update manifest status
    const runEntry = manifest.runs.find((r) => r.run_id === runId);
    if (runEntry) {
      runEntry.status = "completed";
      runEntry.task_count = rawResults.length;
    }
    saveRunsManifest(resultsRoot, manifest);

    // Dashboard goes in results root (not run dir) — it can switch between runs
    if (!skipDashboard) {
      writeRunsManifest(manifest, resultsRoot);
      writeDashboard(aggregated, { ...config, output_dir: resultsRoot }, manifest);
    }

    console.log(`\n[main] Done. Run ${runId} results in ${runDir}/`);
    console.log(`[main] Dashboard at ${resultsRoot}/dashboard.html`);

  } catch (err) {
    // Mark run as failed
    const runEntry = manifest.runs.find((r) => r.run_id === runId);
    if (runEntry) runEntry.status = "failed";
    saveRunsManifest(resultsRoot, manifest);
    throw err;
  }
}

main().catch((err) => {
  console.error("[main] Fatal error:", err);
  process.exit(1);
});
