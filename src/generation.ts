import * as fs from "node:fs";
import * as path from "node:path";
import { v4 as uuidv4 } from "uuid";
import pLimit from "p-limit";
import type { ExperimentConfig, RawResponseRecord, TaskKey, ProbeType } from "./types.js";
import { serializeTaskKey } from "./types.js";
import { NARRATIVE_EVAL_PROMPT_TEMPLATE, NARRATIVE_EVAL_SYSTEM_PROMPT } from "./config.js";
import type { VertexLLMCall } from "./vertex-client.js";

// ── Task generation ──────────────────────────────────────────────────────────

interface GenerationTask {
  key: TaskKey;
  probe_type: ProbeType;
  system_prompt: string;
  user_prompt: string;
  is_plain_text: boolean;
  brand_display: string;
}

function buildTaskList(config: ExperimentConfig): GenerationTask[] {
  const tasks: GenerationTask[] = [];
  const { brands, models, temperature, repetitions, vertical } = config;

  for (const probe of config.prompt_battery) {
    for (const model of models) {
      // Temperatures: one modal (rep 0) + N variance reps
      const tempReps: Array<{ temp: number; rep: number }> = [
        { temp: temperature.modal, rep: 0 },
      ];
      for (let r = 1; r <= repetitions; r++) {
        tempReps.push({ temp: temperature.variance, rep: r });
      }

      if (probe.requires_pairwise) {
        // All ordered pairs (A,B) and (B,A)
        for (let i = 0; i < brands.length; i++) {
          for (let j = 0; j < brands.length; j++) {
            if (i === j) continue;
            const brandA = brands[i];
            const brandB = brands[j];
            const brandKey = `${brandA}|${brandB}`;

            for (const { temp, rep } of tempReps) {
              const userPrompt = probe.prompt_template
                .replace(/\{\{BRAND_A\}\}/g, brandA)
                .replace(/\{\{BRAND_B\}\}/g, brandB)
                .replace(/\{\{VERTICAL\}\}/g, vertical);

              tasks.push({
                key: {
                  probe_type: probe.probe_type,
                  brand: brandKey,
                  model: model.id,
                  temperature: temp,
                  repetition: rep,
                },
                probe_type: probe.probe_type,
                system_prompt: probe.system_prompt,
                user_prompt: userPrompt,
                is_plain_text: probe.is_plain_text_response,
                brand_display: brandKey,
              });
            }
          }
        }
      } else if (!probe.requires_brand_substitution) {
        // Category recall: no brand substitution, one prompt per model
        for (const { temp, rep } of tempReps) {
          const userPrompt = probe.prompt_template
            .replace(/\{\{VERTICAL\}\}/g, vertical);

          tasks.push({
            key: {
              probe_type: probe.probe_type,
              brand: "__ALL__",
              model: model.id,
              temperature: temp,
              repetition: rep,
            },
            probe_type: probe.probe_type,
            system_prompt: probe.system_prompt,
            user_prompt: userPrompt,
            is_plain_text: probe.is_plain_text_response,
            brand_display: "__ALL__",
          });
        }
      } else {
        // Standard per-brand probes
        for (const brand of brands) {
          for (const { temp, rep } of tempReps) {
            const userPrompt = probe.prompt_template
              .replace(/\{\{BRAND\}\}/g, brand)
              .replace(/\{\{VERTICAL\}\}/g, vertical);

            tasks.push({
              key: {
                probe_type: probe.probe_type,
                brand,
                model: model.id,
                temperature: temp,
                repetition: rep,
              },
              probe_type: probe.probe_type,
              system_prompt: probe.system_prompt,
              user_prompt: userPrompt,
              is_plain_text: probe.is_plain_text_response,
              brand_display: brand,
            });
          }
        }
      }
    }
  }

  return tasks;
}

// ── Resumability: load completed keys ────────────────────────────────────────

function loadCompletedKeys(rawLogPath: string): Set<string> {
  const completed = new Set<string>();
  if (!fs.existsSync(rawLogPath)) return completed;

  const lines = fs.readFileSync(rawLogPath, "utf-8").split("\n").filter(Boolean);
  for (const line of lines) {
    try {
      const record: RawResponseRecord = JSON.parse(line);
      const key: TaskKey = {
        probe_type: record.probe_type,
        brand: record.brand,
        model: record.model,
        temperature: record.temperature,
        repetition: record.repetition,
      };
      completed.add(serializeTaskKey(key));
    } catch {
      // Skip malformed lines
    }
  }
  return completed;
}

// ── JSONL append ─────────────────────────────────────────────────────────────

function appendToLog(logPath: string, record: RawResponseRecord): void {
  fs.appendFileSync(logPath, JSON.stringify(record) + "\n");
}

// ── JSON parse helper ────────────────────────────────────────────────────────

function tryParseJSON(text: string): Record<string, unknown> | null {
  // Try direct parse first
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) return parsed;
  } catch { /* continue */ }

  // Try extracting JSON from markdown code blocks
  const codeBlockMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlockMatch) {
    try {
      const parsed = JSON.parse(codeBlockMatch[1].trim());
      if (typeof parsed === "object" && parsed !== null) return parsed;
    } catch { /* continue */ }
  }

  // Try finding first { ... } block
  const braceMatch = text.match(/\{[\s\S]*\}/);
  if (braceMatch) {
    try {
      const parsed = JSON.parse(braceMatch[0]);
      if (typeof parsed === "object" && parsed !== null) return parsed;
    } catch { /* continue */ }
  }

  return null;
}

// ── Main generation runner ───────────────────────────────────────────────────

export async function runGeneration(
  config: ExperimentConfig,
  callLLM: VertexLLMCall,
): Promise<void> {
  const rawLogPath = path.join(config.output_dir, "raw.jsonl");

  // Ensure output dir exists
  fs.mkdirSync(config.output_dir, { recursive: true });

  // Build tasks and filter out completed ones
  const allTasks = buildTaskList(config);
  const completed = loadCompletedKeys(rawLogPath);
  const pendingTasks = allTasks.filter(
    (t) => !completed.has(serializeTaskKey(t.key)),
  );

  console.log(
    `[generation] ${allTasks.length} total tasks, ${completed.size} already completed, ${pendingTasks.length} remaining`,
  );

  if (pendingTasks.length === 0) {
    console.log("[generation] All tasks already completed. Skipping generation.");
    return;
  }

  // Group by model for sequential model execution
  const tasksByModel = new Map<string, GenerationTask[]>();
  for (const task of pendingTasks) {
    const modelId = task.key.model;
    if (!tasksByModel.has(modelId)) tasksByModel.set(modelId, []);
    tasksByModel.get(modelId)!.push(task);
  }

  let totalCompleted = 0;

  for (const [modelId, modelTasks] of tasksByModel) {
    console.log(`[generation] Processing model ${modelId}: ${modelTasks.length} tasks`);
    const limit = pLimit(config.concurrency_per_model);

    const promises = modelTasks.map((task) =>
      limit(async () => {
        const record = await executeTask(task, config, callLLM);
        appendToLog(rawLogPath, record);

        // If narrative_coherence, also run the eval call
        if (task.probe_type === "narrative_coherence" && record.parse_success === false && record.raw_response) {
          // For narrative, the raw_response IS the text (plain text probe)
          await executeNarrativeEval(task, record.raw_response, config, callLLM, rawLogPath);
        } else if (task.probe_type === "narrative_coherence" && record.raw_response) {
          await executeNarrativeEval(task, record.raw_response, config, callLLM, rawLogPath);
        }

        totalCompleted++;
        if (totalCompleted % 10 === 0) {
          console.log(`[generation] Progress: ${totalCompleted}/${pendingTasks.length}`);
        }
      }),
    );

    await Promise.all(promises);
    console.log(`[generation] Model ${modelId} complete`);
  }

  console.log(`[generation] All tasks complete. ${totalCompleted} new results logged.`);
}

// ── Execute a single task ────────────────────────────────────────────────────

async function executeTask(
  task: GenerationTask,
  config: ExperimentConfig,
  callLLM: VertexLLMCall,
): Promise<RawResponseRecord> {
  const startTime = Date.now();
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= config.max_retries; attempt++) {
    try {
      const rawResponse = await callLLM(
        task.key.model,
        { system: task.system_prompt, user: task.user_prompt },
        { temperature: task.key.temperature, timeout_ms: config.api_timeout_ms },
      );

      let parsed: Record<string, unknown> | null = null;
      let parseSuccess = true;

      if (task.is_plain_text) {
        // Plain text response (narrative) — store as-is
        parseSuccess = false; // Not JSON, but intentionally
        parsed = null;
      } else {
        parsed = tryParseJSON(rawResponse);
        parseSuccess = parsed !== null;

        if (!parseSuccess && attempt < config.max_retries) {
          console.warn(
            `[generation] JSON parse failed for ${task.probe_type}/${task.brand_display}, attempt ${attempt + 1}/${config.max_retries + 1}`,
          );
          continue; // Retry
        }
      }

      return {
        id: uuidv4(),
        timestamp: new Date().toISOString(),
        probe_type: task.probe_type,
        brand: task.key.brand,
        model: task.key.model,
        temperature: task.key.temperature,
        repetition: task.key.repetition,
        prompt: task.user_prompt,
        raw_response: rawResponse,
        parsed_response: parsed,
        parse_success: task.is_plain_text ? true : parseSuccess,
        latency_ms: Date.now() - startTime,
      };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      console.error(
        `[generation] Error on ${task.probe_type}/${task.brand_display} attempt ${attempt + 1}: ${lastError.message}`,
      );
    }
  }

  // All retries exhausted — log a failure record
  return {
    id: uuidv4(),
    timestamp: new Date().toISOString(),
    probe_type: task.probe_type,
    brand: task.key.brand,
    model: task.key.model,
    temperature: task.key.temperature,
    repetition: task.key.repetition,
    prompt: task.user_prompt,
    raw_response: lastError?.message ?? "Unknown error",
    parsed_response: null,
    parse_success: false,
    latency_ms: Date.now() - startTime,
  };
}

// ── Narrative evaluation (secondary LLM call) ───────────────────────────────

async function executeNarrativeEval(
  originalTask: GenerationTask,
  narrativeText: string,
  config: ExperimentConfig,
  callLLM: VertexLLMCall,
  rawLogPath: string,
): Promise<void> {
  const evalPrompt = NARRATIVE_EVAL_PROMPT_TEMPLATE.replace(
    "{{NARRATIVE}}",
    narrativeText,
  );

  const evalTask: GenerationTask = {
    key: {
      probe_type: "narrative_coherence_eval",
      brand: originalTask.key.brand,
      model: originalTask.key.model,
      temperature: 0, // Always temp 0 for evaluation
      repetition: originalTask.key.repetition,
    },
    probe_type: "narrative_coherence_eval",
    system_prompt: NARRATIVE_EVAL_SYSTEM_PROMPT,
    user_prompt: evalPrompt,
    is_plain_text: false,
    brand_display: originalTask.brand_display,
  };

  // Override model to use the fixed scoring model
  const record = await executeTask(
    { ...evalTask, key: { ...evalTask.key, model: config.scoring_model_id } },
    config,
    callLLM,
  );
  // Store with original model in brand field for traceability
  record.model = config.scoring_model_id;
  appendToLog(rawLogPath, record);
}
