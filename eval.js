// Đánh giá định lượng Chatbot & Hybrid RAG trên bộ dữ liệu backend/dataset/qa_eval.json
// Chạy offline (Fast-path + RAG Retrieval):  npm run eval
// Chạy kèm sinh câu trả lời LLM thật (cần Ollama đang chạy): node eval.js --live
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { fastAnswer } = require("./fast");
const rag = require("./rag");
const { chatWithStats } = require("./ollama");
const { checkPriceGrounding, percentile, avg } = require("./metrics");

const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");

function loadProductsFromIndex() {
  const idxPath = path.join(__dirname, "index.json");
  if (!fs.existsSync(idxPath)) return [];
  const items = JSON.parse(fs.readFileSync(idxPath, "utf8"));
  const rows = [];
  items.filter((it) => it.source === "Sản phẩm").forEach((it, idx) => {
    const t = it.text;
    const mHead = /^(.+?) \(nhóm: ([^)]+)\)\. Giá: (\d+)đ \/ ([^.]+)\./.exec(t);
    const getField = (label) => {
      const m = new RegExp(`${label}: ([^.]+)\\.`).exec(t);
      return m ? m[1].trim() : "";
    };
    const stockM = /Tồn kho: (\d+)/.exec(t);
    rows.push({
      MaMon: idx + 1,
      TenMon: mHead ? mHead[1] : t.split(" (nhóm:")[0],
      NhomMon: mHead ? mHead[2] : "Đặc sản",
      Gia: mHead ? Number(mHead[3]) : 0,
      DonVi: mHead ? mHead[4] : "",
      MoTa: getField("Mô tả"),
      HuongVi: getField("Hương vị"),
      XuatXu: getField("Xuất xứ"),
      CachDung: getField("Cách dùng"),
      BaoQuan: getField("Bảo quản"),
      HanDung: getField("Hạn dùng").replace(/\s*ngày$/, ""),
      LuuYDiUng: getField("Lưu ý dị ứng"),
      HopLamQua: /Hộp làm quà: có/.test(t) ? 1 : 0,
      TonKho: stockM ? Number(stockM[1]) : 10,
      HienThi: 1,
    });
  });
  return rows;
}

function loadProducts() {
  try {
    const { db } = require("./db");
    const rows = db.prepare("SELECT * FROM MonAn WHERE COALESCE(HienThi, 1) = 1 ORDER BY MaMon").all();
    if (rows.length) return rows;
  } catch { /* fallback sang index.json nếu không mở được DB */ }
  return loadProductsFromIndex();
}

async function run() {
  const live = process.argv.includes("--live");
  const datasetPath = path.join(__dirname, "dataset", "qa_eval.json");
  const cases = JSON.parse(fs.readFileSync(datasetPath, "utf8"));
  const productRows = loadProducts();

  console.log(`\n=== ĐÁNH GIÁ HỆ THỐNG CHATBOT (${cases.length} mẫu | ${productRows.length} món | mode: ${live ? "LIVE LLM" : "OFFLINE RAG+FAST"}) ===\n`);

  let routeCorrect = 0;
  let fastCases = 0, fastPass = 0;
  let ragCases = 0, ragHitsAt3 = 0, mrrSum = 0, precAt3Sum = 0;
  let liveAiCases = 0, liveKwPass = 0, liveGrounded = 0;

  const fastLatencies = [];
  const ragLatencies = [];
  const aiLatencies = [];
  const aiTokSecs = [];
  const failures = [];

  for (const tc of cases) {
    const history = tc.history || [];

    // 1) Đánh giá Fast-path
    const t0 = performance.now();
    const quick = fastAnswer(tc.query, productRows, { history });
    const fastMs = performance.now() - t0;
    const actualRoute = quick ? "fast" : "rag_ai";
    if (actualRoute === tc.expectedRoute) routeCorrect++;
    else failures.push(`[Route] ${tc.id}: expected ${tc.expectedRoute}, got ${actualRoute} ("${tc.query}")`);

    if (tc.expectedRoute === "fast") {
      fastCases++;
      fastLatencies.push(fastMs);
      const ansNorm = norm(quick || "");
      const kwOk = (tc.expectedKeywords || []).every((kw) => ansNorm.includes(norm(kw)));
      if (quick && kwOk) fastPass++;
      else failures.push(`[Fast] ${tc.id}: thiếu từ khóa hoặc không trả lời ("${tc.query}")`);
    }

    // 2) Đánh giá RAG Retrieval cho mọi câu có expectedDocSubstr
    if (tc.expectedDocSubstr) {
      ragCases++;
      let ragQuery = tc.query;
      if (tc.query.trim().split(/\s+/).length < 6 && history.length) {
        const prev = [...history].reverse().find((h) => h.role === "user");
        if (prev) ragQuery = `${prev.content} ${tc.query}`;
      }
      const tr0 = performance.now();
      const hits = await rag.search(ragQuery, 3, productRows, { useDense: live });
      ragLatencies.push(performance.now() - tr0);

      const target = norm(tc.expectedDocSubstr);
      const matchedIdx = hits.findIndex((h) => norm(h.text).includes(target) || norm(h.source).includes(target));
      const matchedCount = hits.filter((h) => norm(h.text).includes(target) || norm(h.source).includes(target)).length;
      if (matchedIdx >= 0) {
        ragHitsAt3++;
        mrrSum += 1 / (matchedIdx + 1);
      } else {
        failures.push(`[RAG@3] ${tc.id}: không tìm thấy "${tc.expectedDocSubstr}" trong top 3 (${hits.map((h) => h.source).join(", ")})`);
      }
      precAt3Sum += matchedCount / Math.max(1, hits.length);
    }

    // 3) Đánh giá sinh câu trả lời LLM thật nếu chạy --live
    if (live && tc.expectedRoute === "rag_ai") {
      liveAiCases++;
      let ragQuery = tc.query;
      if (tc.query.trim().split(/\s+/).length < 6 && history.length) {
        const prev = [...history].reverse().find((h) => h.role === "user");
        if (prev) ragQuery = `${prev.content} ${tc.query}`;
      }
      const hits = await rag.search(ragQuery, 4, productRows, { useDense: true });
      const context = hits.map((h, i) => `[${i + 1}] (${h.source}) ${h.text}`).join("\n");
      const msgs = [
        { role: "system", content: "Bạn là trợ lý bán hàng Đặc sản Thanh Hóa. Trả lời tiếng Việt ngắn gọn (2-3 câu), chỉ dùng DỮ LIỆU bên dưới.\n\nDỮ LIỆU:\n" + context },
        ...history,
        { role: "user", content: tc.query },
      ];
      const ta0 = performance.now();
      const { text, stats } = await chatWithStats(msgs);
      aiLatencies.push(performance.now() - ta0);
      if (stats && stats.tokPerSec > 0) aiTokSecs.push(stats.tokPerSec);

      const outNorm = norm(text);
      const kwHit = (tc.expectedKeywords || []).some((kw) => outNorm.includes(norm(kw)));
      if (kwHit) liveKwPass++;
      if (checkPriceGrounding(text, productRows, hits)) liveGrounded++;
    }
  }

  const sFast = [...fastLatencies].sort((a, b) => a - b);
  const sRag = [...ragLatencies].sort((a, b) => a - b);

  console.table([
    { "Chỉ số (Metric)": "Route Accuracy (Fast vs RAG+AI)", "Giá trị": `${((routeCorrect / cases.length) * 100).toFixed(1)}% (${routeCorrect}/${cases.length})` },
    { "Chỉ số (Metric)": "Fast-Path Keyword Accuracy", "Giá trị": `${((fastPass / Math.max(1, fastCases)) * 100).toFixed(1)}% (${fastPass}/${fastCases})` },
    { "Chỉ số (Metric)": "Fast-Path Latency (Avg / P50 / P95)", "Giá trị": `${avg(fastLatencies)} ms / ${percentile(sFast, 50)} ms / ${percentile(sFast, 95)} ms` },
    { "Chỉ số (Metric)": "RAG Hit Rate@3 (Recall@3)", "Giá trị": `${((ragHitsAt3 / Math.max(1, ragCases)) * 100).toFixed(1)}% (${ragHitsAt3}/${ragCases})` },
    { "Chỉ số (Metric)": "RAG Precision@3", "Giá trị": `${((precAt3Sum / Math.max(1, ragCases)) * 100).toFixed(1)}%` },
    { "Chỉ số (Metric)": "RAG MRR (Mean Reciprocal Rank)", "Giá trị": (mrrSum / Math.max(1, ragCases)).toFixed(3) },
    { "Chỉ số (Metric)": "RAG Retrieval Latency (Avg / P50 / P95)", "Giá trị": `${avg(ragLatencies)} ms / ${percentile(sRag, 50)} ms / ${percentile(sRag, 95)} ms` },
  ]);

  if (live && liveAiCases > 0) {
    const sAi = [...aiLatencies].sort((a, b) => a - b);
    console.table([
      { "Chỉ số Live LLM": "Live LLM Avg / P95 Latency", "Giá trị": `${avg(aiLatencies)} ms / ${percentile(sAi, 95)} ms` },
      { "Chỉ số Live LLM": "Avg Generation Throughput", "Giá trị": `${avg(aiTokSecs)} tokens/s` },
      { "Chỉ số Live LLM": "Keyword Match Rate", "Giá trị": `${((liveKwPass / liveAiCases) * 100).toFixed(1)}% (${liveKwPass}/${liveAiCases})` },
      { "Chỉ số Live LLM": "Price Grounding Rate (Anti-Hallucination)", "Giá trị": `${((liveGrounded / liveAiCases) * 100).toFixed(1)}% (${liveGrounded}/${liveAiCases})` },
    ]);
  }

  if (failures.length) {
    console.log("\nCác mục cần chú ý:");
    failures.forEach((f) => console.log(" -", f));
  } else {
    console.log("\nTất cả các ca kiểm thử Route, Fast-Path và RAG@3 đều đạt!");
  }
}

run().catch((e) => {
  console.error("Eval lỗi:", e);
  process.exit(1);
});
