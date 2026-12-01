// Thu thập & thống kê các độ đo kỹ thuật (Telemetry & Evaluation Metrics) của hệ thống Chatbot
const nowIso = () => new Date().toISOString();

function percentile(sortedNums, p) {
  if (!sortedNums.length) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.max(0, Math.ceil((p / 100) * sortedNums.length) - 1));
  return Number(sortedNums[idx].toFixed(2));
}

function avg(nums) {
  if (!nums.length) return 0;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
}

// Kiểm tra hậu xử lý (Grounding Guardrail): đối chiếu các con số tiền tệ trong câu trả lời AI
// xem có khớp với giá bán thật trong database hoặc dữ liệu RAG (vd 500.000đ freeship) hay không
function checkPriceGrounding(replyText, productRows, hits) {
  const txt = String(replyText || "");
  const priceRe = /(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(?:đ|vnd|đồng|dong)(?=$|[\s.,;:!?/)])/gi;
  const matches = [...txt.matchAll(priceRe)];
  if (!matches.length) return true;

  const knownNumbers = new Set([500000, 20000, 25000, 30000, 40000, 150000, 350000]);
  for (const r of productRows || []) {
    knownNumbers.add(Math.round(Number(r.Gia || 0)));
  }
  const hitsText = (hits || []).map((h) => h.text).join(" ");
  for (const hm of hitsText.matchAll(priceRe)) {
    const val = Number(hm[1].replace(/[.,]/g, ""));
    if (Number.isFinite(val)) knownNumbers.add(val);
  }

  for (const m of matches) {
    const val = Number(m[1].replace(/[.,]/g, ""));
    if (Number.isFinite(val) && val >= 1000 && !knownNumbers.has(val)) {
      return false;
    }
  }
  return true;
}

function createMetricsStore(db) {
  const ins = db.prepare(`
    INSERT INTO ChatMetrics (Route, RagStage, RagMs, TtftMs, TotalMs, PromptTokens, OutputTokens, TokPerSec, TopRagScore, Grounded, NgayTao)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function record(entry) {
    try {
      ins.run(
        String(entry.route || "unknown"),
        entry.ragStage || null,
        Number(entry.ragMs || 0),
        Number(entry.ttftMs || 0),
        Number(entry.totalMs || 0),
        Math.round(Number(entry.promptTokens || 0)),
        Math.round(Number(entry.outputTokens || 0)),
        Number(entry.tokPerSec || 0),
        Number(entry.topRagScore || 0),
        entry.grounded === false ? 0 : 1,
        nowIso()
      );
    } catch { /* không làm gián đoạn phản hồi chat */ }
  }

  function summary(limit = 500) {
    const rows = db.prepare("SELECT * FROM ChatMetrics ORDER BY MaLog DESC LIMIT ?").all(limit);
    const total = rows.length;
    const byRoute = { fast: 0, cache: 0, ai: 0, fallback: 0 };
    const allTotalMs = [];
    const fastMs = [];
    const aiTotalMs = [];
    const aiTtftMs = [];
    const aiTokSec = [];
    const ragMs = [];
    const ragScores = [];
    let groundedCount = 0;

    for (const r of rows) {
      byRoute[r.Route] = (byRoute[r.Route] || 0) + 1;
      allTotalMs.push(Number(r.TotalMs || 0));
      if (r.Grounded) groundedCount++;
      if (r.Route === "fast") fastMs.push(Number(r.TotalMs || 0));
      if (r.Route === "ai") {
        aiTotalMs.push(Number(r.TotalMs || 0));
        if (r.TtftMs > 0) aiTtftMs.push(Number(r.TtftMs));
        if (r.TokPerSec > 0) aiTokSec.push(Number(r.TokPerSec));
      }
      if (r.RagMs > 0) ragMs.push(Number(r.RagMs));
      if (r.TopRagScore > 0) ragScores.push(Number(r.TopRagScore));
    }

    const sortedAll = [...allTotalMs].sort((a, b) => a - b);
    const sortedFast = [...fastMs].sort((a, b) => a - b);
    const sortedAi = [...aiTotalMs].sort((a, b) => a - b);

    return {
      sampleSize: total,
      byRoute,
      fastPathHitRate: total ? Number((((byRoute.fast + byRoute.cache) / total) * 100).toFixed(1)) : 0,
      groundingRate: total ? Number(((groundedCount / total) * 100).toFixed(1)) : 100,
      latency: {
        avgMs: avg(allTotalMs),
        p50Ms: percentile(sortedAll, 50),
        p95Ms: percentile(sortedAll, 95),
        fastAvgMs: avg(fastMs),
        fastP95Ms: percentile(sortedFast, 95),
        aiAvgMs: avg(aiTotalMs),
        aiP95Ms: percentile(sortedAi, 95),
      },
      llm: {
        avgTtftMs: avg(aiTtftMs),
        avgTokPerSec: avg(aiTokSec),
      },
      rag: {
        avgSearchMs: avg(ragMs),
        avgTopScore: avg(ragScores),
      },
    };
  }

  return { record, summary };
}

module.exports = { createMetricsStore, checkPriceGrounding, percentile, avg };
