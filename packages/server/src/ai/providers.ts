import { normalizeProviderEndpoint, type AiProviderKind } from '@guildly/shared';

export interface AiStreamRequest {
  provider: AiProviderKind;
  modelName: string;
  apiEndpoint?: string | null;
  apiKey?: string | null;
  systemPrompt: string;
  userPrompt: string;
  toolContext?: string;
}

export interface ProbeProviderResult {
  ok: boolean;
  normalizedEndpoint: string | null;
  models: string[];
  message: string;
}

/**
 * Probes a local, LAN, or cloud AI provider endpoint and returns available models.
 * Designed so admins can enter an Ollama LAN IP (e.g. `192.168.1.50:11434`) and
 * click "Test & Fetch Models" in the Bot Studio UI.
 */
export async function probeAiProvider(input: {
  provider: AiProviderKind;
  apiEndpoint?: string | null;
  apiKey?: string | null;
}): Promise<ProbeProviderResult> {
  const endpoint = normalizeProviderEndpoint(input.provider, input.apiEndpoint);

  if (input.provider === 'builtin') {
    return {
      ok: true,
      normalizedEndpoint: null,
      models: ['guildly-smart-v1'],
      message: 'Built-in sovereign assistant is active (no external server required).',
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    if (input.provider === 'ollama') {
      const base = endpoint ?? 'http://127.0.0.1:11434';
      const res = await fetch(`${base}/api/tags`, {
        signal: controller.signal,
        headers: input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : undefined,
      });
      if (!res.ok) {
        return {
          ok: false,
          normalizedEndpoint: base,
          models: [],
          message: `Ollama responded with HTTP ${res.status} at ${base}`,
        };
      }
      const data = (await res.json()) as { models?: Array<{ name?: string }> };
      const models = (data.models ?? [])
        .map((m) => m.name)
        .filter((n): n is string => Boolean(n));
      return {
        ok: true,
        normalizedEndpoint: base,
        models,
        message:
          models.length > 0
            ? `Connected to Ollama at ${base} (${models.length} model${models.length === 1 ? '' : 's'} found)`
            : `Connected to Ollama at ${base} (no models pulled yet — run "ollama pull llama3.2")`,
      };
    }

    if (input.provider === 'openai-compatible') {
      const base = (endpoint ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
      const modelsUrl = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
      const headers: Record<string, string> = {};
      if (input.apiKey) headers.Authorization = `Bearer ${input.apiKey}`;
      const res = await fetch(modelsUrl, { signal: controller.signal, headers });
      if (!res.ok) {
        return {
          ok: false,
          normalizedEndpoint: base,
          models: [],
          message: `Endpoint responded with HTTP ${res.status} at ${modelsUrl}`,
        };
      }
      const data = (await res.json()) as { data?: Array<{ id?: string }> };
      const models = (data.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => Boolean(id))
        .slice(0, 50);
      return {
        ok: true,
        normalizedEndpoint: base,
        models,
        message: `Connected to OpenAI-compatible host (${models.length} models listed).`,
      };
    }

    if (input.provider === 'anthropic') {
      return {
        ok: Boolean(input.apiKey),
        normalizedEndpoint: endpoint ?? 'https://api.anthropic.com',
        models: ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
        message: input.apiKey
          ? 'Anthropic API key configured.'
          : 'Provide an Anthropic API key to enable Claude models.',
      };
    }

    if (input.provider === 'gemini') {
      return {
        ok: Boolean(input.apiKey),
        normalizedEndpoint: endpoint ?? 'https://generativelanguage.googleapis.com',
        models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
        message: input.apiKey
          ? 'Google Gemini API key configured.'
          : 'Provide a Gemini API key to enable Gemini models.',
      };
    }

    return { ok: false, normalizedEndpoint: endpoint, models: [], message: 'Unknown provider' };
  } catch (err) {
    return {
      ok: false,
      normalizedEndpoint: endpoint,
      models: [],
      message: `Could not reach ${endpoint ?? input.provider}: ${err instanceof Error ? err.message : 'connection failed'}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Streams response chunks from any configured Local, LAN, or Cloud AI provider.
 */
export async function* streamAiCompletion(req: AiStreamRequest): AsyncGenerator<string> {
  const fullSystemPrompt = req.toolContext
    ? `${req.systemPrompt}\n\n--- LIVE GUILD & CHANNEL CONTEXT ---\n${req.toolContext}`
    : req.systemPrompt;

  if (req.provider === 'builtin') {
    yield* streamBuiltinAssistant(req);
    return;
  }

  if (req.provider === 'ollama') {
    yield* streamOllama(req, fullSystemPrompt);
    return;
  }

  if (req.provider === 'openai-compatible') {
    yield* streamOpenAiCompatible(req, fullSystemPrompt);
    return;
  }

  if (req.provider === 'anthropic') {
    yield* streamAnthropic(req, fullSystemPrompt);
    return;
  }

  if (req.provider === 'gemini') {
    yield* streamGemini(req, fullSystemPrompt);
    return;
  }

  yield* streamBuiltinAssistant(req);
}

async function* streamBuiltinAssistant(req: AiStreamRequest): AsyncGenerator<string> {
  const lower = req.userPrompt.toLowerCase();
  let response: string;

  if (req.toolContext?.includes('--- LONG-TERM SEMANTIC MEMORY')) {
    const marker = '--- LONG-TERM SEMANTIC MEMORY';
    const startIdx = req.toolContext.indexOf(marker);
    const memorySection = req.toolContext.slice(startIdx).trim();
    response = `Here is what I found in **Long-Term Semantic Memory**:\n\n${memorySection.slice(0, 1400)}\n\n*Tip: Connect a local/LAN Ollama LLM (e.g. Llama or Qwen) in **AI Bot Studio** to synthesize conversational answers from these memories.*`;
  } else if (lower.includes('channel') || lower.includes('role') || lower.includes('guild')) {
    const overview = (req.toolContext ?? '').trim() || 'No additional guild metadata available.';
    response = `Here is what I see in this sovereign guild:\n\n\`\`\`\n${overview.slice(0, 600)}\n\`\`\`\n\nNeed anything else? Mention me anytime or press \`Ctrl+K\` for quick actions.`;
  } else {
    response = `**Guildly AI** (\`${req.modelName}\`) received your message:\n> ${req.userPrompt.slice(0, 220)}\n\nI am currently running on the **Built-in Sovereign Engine**. Admins can connect me to a **local or LAN Ollama IP** (e.g. \`192.168.1.50:11434\`), **vLLM / LM Studio**, **OpenAI**, **Anthropic**, or **Gemini** anytime from the **AI Bot Studio** in the sidebar!`;
  }

  const words = response.split(/(\s+)/);
  for (let i = 0; i < words.length; i += 3) {
    const chunk = words.slice(i, i + 3).join('');
    if (chunk) {
      yield chunk;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

const AI_STREAM_TIMEOUT_MS = 90_000;

async function fetchAiStream(
  url: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  providerLabel: string,
): Promise<{ body: ReadableStream<Uint8Array>; cleanup: () => void }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_STREAM_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(payload),
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '');
      throw new Error(`${providerLabel} error (${res.status}): ${errText.slice(0, 200)}`);
    }

    return {
      body: res.body,
      cleanup: () => clearTimeout(timer),
    };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

async function* streamOllama(req: AiStreamRequest, systemPrompt: string): AsyncGenerator<string> {
  const base = normalizeProviderEndpoint('ollama', req.apiEndpoint) ?? 'http://127.0.0.1:11434';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;

  const { body, cleanup } = await fetchAiStream(
    `${base}/api/chat`,
    headers,
    {
      model: req.modelName,
      stream: true,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
    },
    `Ollama (${base})`,
  );

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as { message?: { content?: string } };
          if (parsed.message?.content) {
            yield parsed.message.content;
          }
        } catch {
          // Ignore partial JSON line
        }
      }
    }
  } finally {
    cleanup();
    await reader.cancel().catch(() => undefined);
  }
}

async function* streamOpenAiCompatible(
  req: AiStreamRequest,
  systemPrompt: string,
): AsyncGenerator<string> {
  const rawBase =
    normalizeProviderEndpoint('openai-compatible', req.apiEndpoint) ?? 'https://api.openai.com/v1';
  const url = rawBase.endsWith('/chat/completions')
    ? rawBase
    : rawBase.endsWith('/v1')
      ? `${rawBase}/chat/completions`
      : `${rawBase}/v1/chat/completions`;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;

  const { body, cleanup } = await fetchAiStream(
    url,
    headers,
    {
      model: req.modelName,
      stream: true,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
    },
    'OpenAI-compatible',
  );

  try {
    yield* parseSseStream(body, (data) => {
      const parsed = JSON.parse(data) as {
        choices?: Array<{ delta?: { content?: string } }>;
      };
      return parsed.choices?.[0]?.delta?.content ?? null;
    });
  } finally {
    cleanup();
  }
}

async function* streamAnthropic(req: AiStreamRequest, systemPrompt: string): AsyncGenerator<string> {
  const base =
    normalizeProviderEndpoint('anthropic', req.apiEndpoint) ?? 'https://api.anthropic.com';
  const url = base.endsWith('/v1/messages') ? base : `${base}/v1/messages`;

  const { body, cleanup } = await fetchAiStream(
    url,
    {
      'Content-Type': 'application/json',
      'x-api-key': req.apiKey ?? '',
      'anthropic-version': '2023-06-01',
    },
    {
      model: req.modelName,
      max_tokens: 1024,
      system: systemPrompt,
      stream: true,
      messages: [{ role: 'user', content: req.userPrompt }],
    },
    'Anthropic',
  );

  try {
    yield* parseSseStream(body, (data) => {
      const parsed = JSON.parse(data) as {
        type?: string;
        delta?: { type?: string; text?: string };
      };
      if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
        return parsed.delta.text;
      }
      return null;
    });
  } finally {
    cleanup();
  }
}

async function* streamGemini(req: AiStreamRequest, systemPrompt: string): AsyncGenerator<string> {
  const base =
    normalizeProviderEndpoint('gemini', req.apiEndpoint) ??
    'https://generativelanguage.googleapis.com';
  const url = `${base}/v1beta/models/${encodeURIComponent(req.modelName)}:streamGenerateContent?alt=sse`;

  const { body, cleanup } = await fetchAiStream(
    url,
    {
      'Content-Type': 'application/json',
      'x-goog-api-key': req.apiKey ?? '',
    },
    {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: req.userPrompt }] }],
    },
    'Gemini',
  );

  try {
    yield* parseSseStream(body, (data) => {
      const parsed = JSON.parse(data) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return parsed.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
    });
  } finally {
    cleanup();
  }
}

async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  extractDelta: (jsonLine: string) => string | null,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const delta = extractDelta(payload);
          if (delta) yield delta;
        } catch {
          // Ignore non-JSON SSE event
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
