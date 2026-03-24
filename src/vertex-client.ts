import { GoogleGenAI } from "@google/genai";

// ── Types ────────────────────────────────────────────────────────────────────

export interface LLMPrompt {
  system: string;
  user: string;
}

export interface LLMCallConfig {
  temperature: number;
  timeout_ms?: number;
  max_output_tokens?: number;
}

export type VertexLLMCall = (
  modelId: string,
  prompt: LLMPrompt,
  config: LLMCallConfig,
) => Promise<string>;

// ── Backoff helper ───────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffDelay(attempt: number): number {
  const base = Math.min(1000 * Math.pow(2, attempt), 60_000);
  const jitter = Math.random() * 500;
  return base + jitter;
}

function isRetryable(err: unknown): boolean {
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes("429") || msg.includes("rate limit") || msg.includes("resource_exhausted")) return true;
    if (msg.includes("500") || msg.includes("502") || msg.includes("503") || msg.includes("504")) return true;
    if (msg.includes("timeout") || msg.includes("econnreset") || msg.includes("econnrefused")) return true;
  }
  return false;
}

// ── Client factory ───────────────────────────────────────────────────────────

export function createVertexClient(): VertexLLMCall {
  const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;

  if (!apiKey) {
    throw new Error("GEMINI_API_KEY (or GOOGLE_API_KEY) environment variable must be set");
  }

  const ai = new GoogleGenAI({ apiKey });

  const callLLM: VertexLLMCall = async (modelId, prompt, config) => {
    const timeoutMs = config.timeout_ms ?? 30_000;
    const maxRetries = 5;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const result = await Promise.race([
          ai.models.generateContent({
            model: modelId,
            contents: prompt.user,
            config: {
              systemInstruction: prompt.system,
              temperature: config.temperature,
              maxOutputTokens: config.max_output_tokens ?? 2048,
            },
          }),
          sleep(timeoutMs).then(() => {
            throw new Error(`Timeout after ${timeoutMs}ms`);
          }),
        ]);

        const text = result.text;
        if (!text) {
          throw new Error("Empty response from model");
        }
        return text;
      } catch (err) {
        if (attempt < maxRetries && isRetryable(err)) {
          const delay = backoffDelay(attempt);
          console.warn(
            `[genai] Retryable error on attempt ${attempt + 1}/${maxRetries + 1} for ${modelId}, retrying in ${Math.round(delay)}ms: ${(err as Error).message}`,
          );
          await sleep(delay);
          continue;
        }
        throw err;
      }
    }

    throw new Error("Unreachable");
  };

  return callLLM;
}
