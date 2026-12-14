// Tầng giao tiếp LLM đa backend + tự động chọn model phù hợp nếu máy clone chỉ có model nhẹ (vd qwen2.5:3b)
// + thu thập độ đo hiệu năng sinh văn bản (TTFT, Tokens/s, Prompt Eval)
const PROVIDER = (process.env.LLM_PROVIDER || "ollama").toLowerCase();
const HOST = process.env.OLLAMA_HOST || "http://localhost:11434";
const CONFIGURED_MODEL = process.env.OLLAMA_MODEL || process.env.LLM_MODEL || "qwen2.5:7b";
const EMBED_MODEL = process.env.OLLAMA_EMBED_MODEL || "bge-m3";

const OPENAI_BASE = (process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
const OPENAI_KEY = process.env.LLM_API_KEY || "";

const KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || "30m";
const MAX_TOKENS = Number(process.env.OLLAMA_MAX_TOKENS || 180);
const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX || 2048);

const CHAT_OPTIONS = {
  num_ctx: NUM_CTX,
  num_predict: MAX_TOKENS,
  temperature: 0.2,
  top_p: 0.85,
  repeat_penalty: 1.12,
};

let activeChatModel = CONFIGURED_MODEL;
let modelResolved = false;

async function resolveOllamaModel(forceRefresh = false) {
  if (PROVIDER !== "ollama") return CONFIGURED_MODEL;
  if (modelResolved && !forceRefresh) return activeChatModel;
  try {
    const r = await fetch(HOST + "/api/tags", { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return activeChatModel;
    const data = await r.json();
    const names = (data.models || []).map((m) => m.name).filter(Boolean);
    if (!names.length) return activeChatModel;

    // Nếu model cấu hình sẵn đã có trên máy -> dùng ngay
    const hasExact = names.find((n) => n === CONFIGURED_MODEL || n === `${CONFIGURED_MODEL}:latest`);
    if (hasExact) {
      activeChatModel = hasExact;
      modelResolved = true;
      return activeChatModel;
    }

    // Thứ tự ưu tiên tự động dự phòng cho máy mới clone (máy yếu có thể chỉ tải qwen2.5:3b hoặc model tiếng Việt khác)
    const preferred = [
      "thanhhoa-bot:latest",
      "thanhhoa-bot",
      "qwen2.5:7b",
      "qwen2.5:3b",
      "qwen2.5:1.5b",
    ];
    for (const p of preferred) {
      if (names.includes(p)) {
        activeChatModel = p;
        modelResolved = true;
        console.log(`[Ollama] Chưa có "${CONFIGURED_MODEL}", tự động dùng model sẵn có: ${activeChatModel}`);
        return activeChatModel;
      }
    }

    // Tìm model chat phổ biến bất kỳ (loại trừ model chỉ dùng cho embedding)
    const fallback = names.find((n) => !/bge-m3|embed|nomic|minilm/i.test(n));
    if (fallback) {
      activeChatModel = fallback;
      modelResolved = true;
      console.log(`[Ollama] Tự động chọn model sẵn có trên máy: ${activeChatModel}`);
    }
  } catch { /* Ollama chưa bật hoặc timeout -> giữ nguyên CONFIGURED_MODEL */ }
  return activeChatModel;
}

async function post(path, body, timeoutMs = 90000) {
  const r = await fetch(HOST + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`Ollama ${path} lỗi ${r.status}: ${await r.text()}`);
  return r.json();
}

function parseOllamaStats(j) {
  const evalCount = Number(j.eval_count || 0);
  const evalNs = Number(j.eval_duration || 0);
  const promptCount = Number(j.prompt_eval_count || 0);
  const promptNs = Number(j.prompt_eval_duration || 0);
  const evalMs = evalNs > 0 ? Math.round(evalNs / 1e6) : 0;
  const promptEvalMs = promptNs > 0 ? Math.round(promptNs / 1e6) : 0;
  const tokPerSec = evalNs > 0 && evalCount > 0 ? Number((evalCount / (evalNs / 1e9)).toFixed(2)) : 0;
  return {
    provider: "ollama",
    model: activeChatModel,
    promptTokens: promptCount,
    outputTokens: evalCount,
    promptEvalMs,
    evalMs,
    tokPerSec,
  };
}

// texts: string[] -> number[][]
async function embed(texts, timeoutMs = 15000) {
  const out = [];
  for (let i = 0; i < texts.length; i += 16) {
    const data = await post(
      "/api/embed",
      { model: EMBED_MODEL, input: texts.slice(i, i + 16), keep_alive: KEEP_ALIVE },
      timeoutMs
    );
    out.push(...data.embeddings);
  }
  return out;
}

async function chatWithStats(messages) {
  const model = await resolveOllamaModel();
  if (PROVIDER === "openai_compatible") {
    const t0 = performance.now();
    const r = await fetch(`${OPENAI_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(OPENAI_KEY ? { Authorization: `Bearer ${OPENAI_KEY}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: MAX_TOKENS,
        temperature: CHAT_OPTIONS.temperature,
        top_p: CHAT_OPTIONS.top_p,
      }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) throw new Error(`LLM API lỗi ${r.status}: ${await r.text()}`);
    const data = await r.json();
    const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
    const totalMs = Math.round(performance.now() - t0);
    const outTok = Number((data.usage && data.usage.completion_tokens) || Math.ceil(text.length / 4));
    const inTok = Number((data.usage && data.usage.prompt_tokens) || 0);
    return {
      text,
      stats: {
        provider: PROVIDER,
        model,
        promptTokens: inTok,
        outputTokens: outTok,
        promptEvalMs: 0,
        evalMs: totalMs,
        tokPerSec: totalMs > 0 ? Number(((outTok * 1000) / totalMs).toFixed(2)) : 0,
      },
    };
  }

  const data = await post("/api/chat", {
    model, messages, stream: false, keep_alive: KEEP_ALIVE, options: CHAT_OPTIONS,
  });
  return { text: data.message.content, stats: parseOllamaStats(data) };
}

async function chat(messages) {
  const { text } = await chatWithStats(messages);
  return text;
}

// Trả lời dạng streaming + báo lại thống kê hiệu năng qua onStats khi hoàn tất
async function* chatStream(messages, signal, onStats) {
  const model = await resolveOllamaModel();
  if (PROVIDER === "openai_compatible") {
    const t0 = performance.now();
    const r = await fetch(`${OPENAI_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(OPENAI_KEY ? { Authorization: `Bearer ${OPENAI_KEY}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: MAX_TOKENS,
        temperature: CHAT_OPTIONS.temperature,
        top_p: CHAT_OPTIONS.top_p,
        stream: true,
      }),
      signal,
    });
    if (!r.ok) throw new Error(`LLM API stream lỗi ${r.status}: ${await r.text()}`);
    const dec = new TextDecoder();
    let buf = "";
    let charCount = 0;
    for await (const part of r.body) {
      buf += dec.decode(part, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const j = JSON.parse(payload);
          const delta = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (delta) {
            charCount += delta.length;
            yield delta;
          }
        } catch { /* bỏ qua dòng không hoàn chỉnh */ }
      }
    }
    if (onStats) {
      const evalMs = Math.round(performance.now() - t0);
      const estTok = Math.max(1, Math.ceil(charCount / 4));
      onStats({
        provider: PROVIDER,
        model,
        promptTokens: 0,
        outputTokens: estTok,
        promptEvalMs: 0,
        evalMs,
        tokPerSec: evalMs > 0 ? Number(((estTok * 1000) / evalMs).toFixed(2)) : 0,
      });
    }
    return;
  }

  const r = await fetch(HOST + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, stream: true, keep_alive: KEEP_ALIVE, options: CHAT_OPTIONS }),
    signal,
  });
  if (!r.ok) throw new Error(`Ollama /api/chat lỗi ${r.status}: ${await r.text()}`);
  const dec = new TextDecoder();
  let buf = "";
  for await (const part of r.body) {
    buf += dec.decode(part, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const j = JSON.parse(line);
      if (j.message && j.message.content) yield j.message.content;
      if (j.done && onStats) onStats(parseOllamaStats(j));
    }
  }
}

async function warmup({ withEmbed = false } = {}) {
  if (PROVIDER !== "ollama") return null;
  const model = await resolveOllamaModel(true);
  if (withEmbed) {
    try { await embed(["khởi động"], 30000); } catch { /* bỏ qua nếu embed chậm */ }
  }
  await post("/api/chat", {
    model, stream: false, keep_alive: KEEP_ALIVE,
    messages: [{ role: "user", content: "ok" }], options: { num_ctx: NUM_CTX, num_predict: 1 },
  }, 120000);
  return model;
}

module.exports = {
  embed,
  chat,
  chatWithStats,
  chatStream,
  warmup,
  resolveOllamaModel,
  get LLM_INFO() {
    return { provider: PROVIDER, model: activeChatModel, embedModel: EMBED_MODEL, numCtx: NUM_CTX, maxTokens: MAX_TOKENS };
  },
};
