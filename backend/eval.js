// Đánh giá định lượng Chatbot & Hybrid RAG trên bộ Dev (30 mẫu), Blind Test (100 mẫu) hoặc Toàn bộ (130 mẫu)
// Lệnh chạy:
//   npm run eval            -> chạy trên Dev set (30 mẫu)
//   npm run eval:blind      -> chạy trên Blind Test độc lập (100 mẫu) + Ablation Study
//   npm run eval:all        -> chạy trên toàn bộ 130 mẫu (Dev + Blind) + Ablation Study
//   node eval.js --blind --live  -> chạy kèm sinh câu trả lời LLM thật (cần Ollama đang chạy)
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { fastAnswer } = require("./fast");
const rag = require("./rag");
const { chatWithStats } = require("./ollama");
const { checkPriceGrounding, percentile, avg } = require("./metrics");

const norm = (s) => String(s || "")
  .toLowerCase()
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .replace(/đ/g, "d");

const ci95 = (ok, n) => {
  if (!n) return "±0.0%";
  const p = ok / n;
  const margin = 1.96 * Math.sqrt((p * (1 - p)) / n) * 100;
  return `±${margin.toFixed(1)}%`;
};

const f1 = (p, r) => (p + r > 0 ? (2 * p * r) / (p + r) : 0);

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

function buildRagQuery(tc) {
  const history = tc.history || [];
  let ragQuery = tc.query;
  if (tc.query.trim().split(/\s+/).length < 6 && history.length) {
    const prev = [...history].reverse().find((h) => h.role === "user");
    if (prev) ragQuery = `${prev.content} ${tc.query}`;
  }
  return ragQuery;
}

async function runRagConfig(ragCases, productRows, ragOpts) {
  let hitsAt3 = 0, mrrSum = 0, precSum = 0;
  const latencies = [];
  for (const tc of ragCases) {
    const rq = buildRagQuery(tc);
    const t0 = performance.now();
    const hits = await rag.search(rq, 3, productRows, ragOpts);
    latencies.push(performance.now() - t0);
    const target = norm(tc.expectedDocSubstr);
    const matchedIdx = hits.findIndex((h) => norm(h.text).includes(target) || norm(h.source).includes(target));
    const matchedCount = hits.filter((h) => norm(h.text).includes(target) || norm(h.source).includes(target)).length;
    if (matchedIdx >= 0) {
      hitsAt3++;
      mrrSum += 1 / (matchedIdx + 1);
    }
    precSum += matchedCount / Math.max(1, hits.length);
  }
  const n = Math.max(1, ragCases.length);
  const sLat = [...latencies].sort((a, b) => a - b);
  return {
    hitsAt3,
    n: ragCases.length,
    hitRate: `${((hitsAt3 / n) * 100).toFixed(1)}% (${hitsAt3}/${ragCases.length}) ${ci95(hitsAt3, ragCases.length)}`,
    precision3: `${((precSum / n) * 100).toFixed(1)}%`,
    mrr: (mrrSum / n).toFixed(3),
    avgMs: avg(latencies),
    p95Ms: percentile(sLat, 95),
  };
}

async function run() {
  const live = process.argv.includes("--live");
  const isBlind = process.argv.includes("--blind");
  const isAll = process.argv.includes("--all");
  const doAblation = process.argv.includes("--ablation") || isBlind || isAll;

  const devCases = JSON.parse(fs.readFileSync(path.join(__dirname, "dataset", "qa_eval.json"), "utf8"));
  const blindPath = path.join(__dirname, "dataset", "qa_blind_test.json");
  const blindCases = fs.existsSync(blindPath) ? JSON.parse(fs.readFileSync(blindPath, "utf8")) : [];

  let cases = devCases;
  let splitName = `DEV SET (${devCases.length} mẫu)`;
  if (isAll) {
    cases = [...devCases, ...blindCases];
    splitName = `TOÀN BỘ DEV + BLIND (${cases.length} mẫu = ${devCases.length} dev + ${blindCases.length} blind)`;
  } else if (isBlind) {
    cases = blindCases;
    splitName = `BLIND TEST ĐỘC LẬP (${blindCases.length} mẫu)`;
  }

  const productRows = loadProducts();
  console.log(`\n=== ĐÁNH GIÁ HỆ THỐNG CHATBOT — ${splitName} | ${productRows.length} món | mode: ${live ? "LIVE LLM" : "OFFLINE RAG+FAST"} ===\n`);

  // Warm-up 1 lượt tránh sai lệch JIT ở mẫu đầu tiên
  fastAnswer("Xin chào", productRows, {});
  await rag.search("Nem chua", 3, productRows, { useDense: false });

  // Confusion matrix cho bài toán định tuyến (Positive = fast, Negative = rag_ai)
  let tp = 0, fp = 0, fn = 0, tn = 0;
  let fastCases = 0, fastPass = 0;
  let ragCasesList = [], ragHitsAt3 = 0, mrrSum = 0, precAt3Sum = 0;
  let liveAiCases = 0, liveKwPass = 0, liveGrounded = 0;

  const fastLatencies = [];
  const ragLatencies = [];
  const aiLatencies = [];
  const aiTokSecs = [];
  const failures = [];

  for (const tc of cases) {
    const history = tc.history || [];
    const t0 = performance.now();
    const quick = fastAnswer(tc.query, productRows, { history });
    const fastMs = performance.now() - t0;
    const actualRoute = quick ? "fast" : "rag_ai";

    if (tc.expectedRoute === "fast" && actualRoute === "fast") tp++;
    else if (tc.expectedRoute === "rag_ai" && actualRoute === "fast") fp++;
    else if (tc.expectedRoute === "fast" && actualRoute === "rag_ai") fn++;
    else tn++;

    if (actualRoute !== tc.expectedRoute) {
      failures.push(`[Route ${actualRoute === "fast" ? "FP-FalseFast" : "FN-FalseRAG"}] ${tc.id}: expected ${tc.expectedRoute}, got ${actualRoute} ("${tc.query}")`);
    }

    if (tc.expectedRoute === "fast") {
      fastCases++;
      fastLatencies.push(fastMs);
      const ansNorm = norm(quick || "");
      const kwOk = (tc.expectedKeywords || []).every((kw) => ansNorm.includes(norm(kw)));
      if (quick && kwOk) fastPass++;
      else failures.push(`[Fast] ${tc.id}: thiếu từ khóa hoặc không trả lời ("${tc.query}")`);
    }

    if (tc.expectedDocSubstr) {
      ragCasesList.push(tc);
      const rq = buildRagQuery(tc);
      const tr0 = performance.now();
      const hits = await rag.search(rq, 3, productRows, { useDense: live });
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

    if (live && tc.expectedRoute === "rag_ai") {
      liveAiCases++;
      const rq = buildRagQuery(tc);
      const hits = await rag.search(rq, 4, productRows, { useDense: true });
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
      const kws = tc.expectedKeywords || [];
      const kwHit = !kws.length || kws.some((kw) => outNorm.includes(norm(kw)));
      if (kwHit) liveKwPass++;
      if (checkPriceGrounding(text, productRows, hits)) liveGrounded++;
    }
  }

  const routeCorrect = tp + tn;
  const pFast = tp + fp > 0 ? tp / (tp + fp) : 0;
  const rFast = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1Fast = f1(pFast, rFast);
  const pRag = tn + fn > 0 ? tn / (tn + fn) : 0;
  const rRag = tn + fp > 0 ? tn / (tn + fp) : 0;
  const f1Rag = f1(pRag, rRag);
  const macroF1 = (f1Fast + f1Rag) / 2;

  const sFast = [...fastLatencies].sort((a, b) => a - b);
  const sRag = [...ragLatencies].sort((a, b) => a - b);

  console.log("1) Bảng tổng hợp Độ đo Định tuyến, Fast-Path & RAG:");
  console.table([
    { "Chỉ số (Metric)": "Route Accuracy (95% CI)", "Giá trị": `${((routeCorrect / cases.length) * 100).toFixed(1)}% (${routeCorrect}/${cases.length}) ${ci95(routeCorrect, cases.length)}` },
    { "Chỉ số (Metric)": "Macro-F1 (Fast & RAG+AI)", "Giá trị": `${(macroF1 * 100).toFixed(1)}% (Fast F1: ${(f1Fast * 100).toFixed(1)}%, RAG F1: ${(f1Rag * 100).toFixed(1)}%)` },
    { "Chỉ số (Metric)": "Fast Precision / Recall", "Giá trị": `${(pFast * 100).toFixed(1)}% / ${(rFast * 100).toFixed(1)}% (False-Fast FP=${fp}, False-RAG FN=${fn})` },
    { "Chỉ số (Metric)": "Fast-Path Keyword Accuracy", "Giá trị": `${((fastPass / Math.max(1, fastCases)) * 100).toFixed(1)}% (${fastPass}/${fastCases})` },
    { "Chỉ số (Metric)": "Fast-Path Latency (Avg / P50 / P95)", "Giá trị": `${avg(fastLatencies)} ms / ${percentile(sFast, 50)} ms / ${percentile(sFast, 95)} ms` },
    { "Chỉ số (Metric)": "RAG Hit Rate@3 / Recall@3 (95% CI)", "Giá trị": `${((ragHitsAt3 / Math.max(1, ragCasesList.length)) * 100).toFixed(1)}% (${ragHitsAt3}/${ragCasesList.length}) ${ci95(ragHitsAt3, ragCasesList.length)}` },
    { "Chỉ số (Metric)": "RAG Precision@3", "Giá trị": `${((precAt3Sum / Math.max(1, ragCasesList.length)) * 100).toFixed(1)}%` },
    { "Chỉ số (Metric)": "RAG MRR (Mean Reciprocal Rank)", "Giá trị": (mrrSum / Math.max(1, ragCasesList.length)).toFixed(3) },
    { "Chỉ số (Metric)": "RAG Retrieval Latency (Avg / P50 / P95)", "Giá trị": `${avg(ragLatencies)} ms / ${percentile(sRag, 50)} ms / ${percentile(sRag, 95)} ms` },
  ]);

  console.log("2) Confusion Matrix (Định tuyến Fast-Path vs RAG+AI):");
  console.table([
    { "Thực tế \\ Dự đoán": "Expected: fast", "Got: fast": tp, "Got: rag_ai": fn },
    { "Thực tế \\ Dự đoán": "Expected: rag_ai", "Got: fast": fp, "Got: rag_ai": tn },
  ]);

  if (doAblation && ragCasesList.length) {
    console.log("3) Ablation Study — So sánh đối chứng các cấu hình RAG trên cùng tập mẫu:");
    const ab1 = await runRagConfig(ragCasesList, productRows, { useDense: false, disableExpansion: true, disableRerank: true });
    const ab2 = await runRagConfig(ragCasesList, productRows, { useDense: false, disableExpansion: false, disableRerank: true });
    const ab3 = await runRagConfig(ragCasesList, productRows, { useDense: live, disableExpansion: false, disableRerank: false });
    console.table([
      { "Cấu hình RAG": "1. Baseline BM25 thuần", "Hit@3 (95% CI)": ab1.hitRate, "Precision@3": ab1.precision3, "MRR": ab1.mrr, "Avg / P95 (ms)": `${ab1.avgMs} / ${ab1.p95Ms}` },
      { "Cấu hình RAG": "2. BM25 + Query Expansion", "Hit@3 (95% CI)": ab2.hitRate, "Precision@3": ab2.precision3, "MRR": ab2.mrr, "Avg / P95 (ms)": `${ab2.avgMs} / ${ab2.p95Ms}` },
      { "Cấu hình RAG": "3. Full Hybrid (QE + BM25 + RRF + Rerank)", "Hit@3 (95% CI)": ab3.hitRate, "Precision@3": ab3.precision3, "MRR": ab3.mrr, "Avg / P95 (ms)": `${ab3.avgMs} / ${ab3.p95Ms}` },
    ]);
  }

  if (live && liveAiCases > 0) {
    const sAi = [...aiLatencies].sort((a, b) => a - b);
    console.log("4) Kết quả sinh câu trả lời LLM thật (--live):");
    console.table([
      { "Chỉ số Live LLM": "Live LLM Avg / P95 Latency", "Giá trị": `${avg(aiLatencies)} ms / ${percentile(sAi, 95)} ms` },
      { "Chỉ số Live LLM": "Avg Generation Throughput", "Giá trị": `${avg(aiTokSecs)} tokens/s` },
      { "Chỉ số Live LLM": "Keyword Match Rate", "Giá trị": `${((liveKwPass / liveAiCases) * 100).toFixed(1)}% (${liveKwPass}/${liveAiCases})` },
      { "Chỉ số Live LLM": "Price Grounding Rate (Anti-Hallucination)", "Giá trị": `${((liveGrounded / liveAiCases) * 100).toFixed(1)}% (${liveGrounded}/${liveAiCases})` },
    ]);
  }

  if (failures.length) {
    console.log(`\nPhân tích lỗi (${failures.length} mục — giữ nguyên làm căn cứ báo cáo khách quan):`);
    failures.forEach((f) => console.log(" -", f));
  } else {
    console.log("\nTất cả các ca kiểm thử Route, Fast-Path và RAG@3 đều đạt!");
  }
}

run().catch((e) => {
  console.error("Eval lỗi:", e);
  process.exit(1);
});
