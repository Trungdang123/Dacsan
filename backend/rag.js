// Multi-Stage Hybrid RAG Pipeline cho tiếng Việt:
// Stage 1: Chuẩn hóa & mở rộng truy vấn đồng nghĩa tiếng Việt (Query Expansion)
// Stage 2: Truy xuất song song BM25 (k1=1.5, b=0.75) trên dữ liệu sống MonAn + docs/
//          và Dense Vector Cosine (bge-m3 từ index.json khi cần ngữ nghĩa sâu)
// Stage 3: Hợp nhất xếp hạng bằng Reciprocal Rank Fusion (RRF, k=60)
// Stage 4: Reranking theo ngữ cảnh nghiệp vụ (tồn kho, quà biếu, khoảng giá, độ khớp tiêu đề)
const fs = require("fs");
const path = require("path");
const { embed } = require("./ollama");

const INDEX_FILE = path.join(__dirname, "index.json");
const DOCS_DIR = path.join(__dirname, "docs");
let index = null;
let liveDocChunks = null;

const norm = (s) => String(s || "")
  .toLowerCase()
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .replace(/đ/g, "d")
  .replace(/\b(bnhiu|bnh|nhiu)\b/g, "bao nhieu")
  .replace(/\b(ko|k)\b/g, "khong")
  .replace(/\bdc\b/g, "duoc")
  .replace(/\bntn\b/g, "nhu the nao");

const STOP = new Set([
  "thanh", "hoa", "mon", "an", "co", "khong", "gia", "bao", "nhieu", "cho", "hoi",
  "em", "anh", "chi", "shop", "cua", "hang", "la", "gi", "nao", "the", "sao", "nhu",
  "duoc", "khac", "voi", "va", "hay", "hoac", "muon", "mua", "tim", "tu", "van", "goi", "y",
  "toi", "minh", "ban", "nhe", "a", "nha", "ve", "thi", "ma", "de", "khi", "ra", "tai",
]);

// Từ điển mở rộng ngữ nghĩa / từ đồng nghĩa tiếng Việt chuyên miền đặc sản
const SYNONYMS = [
  [/\bship\b|van chuyen|giao hang|freeship|gui di|tinh xa/, "van chuyen giao hang phi ship freeship dong goi thung xop da gel"],
  [/\bcod\b|thanh toan|chuyen khoan|tra tien/, "thanh toan cod chuyen khoan nhan hang"],
  [/doi tra|hoan tien|\bvo\b/, "doi tra hoan tien bao hanh"],
  [/\bhsd\b|han dung|han su dung|de duoc bao lau/, "han dung hsd ngay"],
  [/tu lanh|ngan dong|ngan mat|cap dong/, "bao quan ngan mat ngan dong"],
  [/qua bieu|qua tang|bieu sep|lam qua|hop qua/, "qua bieu qua tang hop qua"],
  [/may bay|xach tay|ky gui/, "may bay ky gui chat long"],
  [/an kieng|tieu duong|it ngot|khong duong|thanh mat/, "che dang tra thao moc it ngot khong duong thanh mat"],
  [/dong lanh|hai san tuoi|mot nang/, "hai san dong lanh mot nang thung xop da gel"],
];

function expandQuery(question) {
  const qNorm = norm(question);
  const extras = [];
  for (const [re, add] of SYNONYMS) {
    if (re.test(qNorm)) extras.push(add);
  }
  return extras.length ? `${qNorm} ${extras.join(" ")}` : qNorm;
}

function tokenize(text) {
  return norm(text)
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length >= 2 && !STOP.has(w));
}

function makeBigrams(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 1; i++) out.push(tokens[i] + "_" + tokens[i + 1]);
  return out;
}

function chunkMarkdown(text, size = 650, overlap = 120) {
  const sections = String(text || "").replace(/\r/g, "").split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const chunks = [];
  let cur = "";
  for (const sec of sections) {
    if ((cur + "\n\n" + sec).length > size && cur) {
      chunks.push(cur);
      const tail = cur.slice(-overlap).trim();
      cur = tail ? tail + "\n\n" + sec : sec;
    } else {
      cur = cur ? cur + "\n\n" + sec : sec;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function load() {
  if (!index) {
    index = fs.existsSync(INDEX_FILE) ? JSON.parse(fs.readFileSync(INDEX_FILE, "utf8")) : [];
  }
  return index;
}

// Đọc trực tiếp tài liệu docs/*.md|txt để BM25 luôn cập nhật dù chưa chạy lại ingest.js
function loadDiskDocs() {
  if (liveDocChunks) return liveDocChunks;
  const out = [];
  if (fs.existsSync(DOCS_DIR)) {
    for (const f of fs.readdirSync(DOCS_DIR).sort()) {
      const ext = path.extname(f).toLowerCase();
      if (ext !== ".md" && ext !== ".txt") continue;
      const raw = fs.readFileSync(path.join(DOCS_DIR, f), "utf8");
      chunkMarkdown(raw).forEach((c, idx) => {
        out.push({ source: f, title: `${f} #${idx + 1}`, type: "doc", text: c });
      });
    }
  }
  liveDocChunks = out;
  return out;
}

const hasExternalDocs = () => loadDiskDocs().length > 0 || load().some((it) => it.source !== "Sản phẩm");

function formatDishCompact(r) {
  const parts = [`${r.TenMon} (nhóm: ${r.NhomMon || "Đặc sản"})`];
  parts.push(`Giá: ${Number(r.Gia || 0).toLocaleString("vi-VN")}đ${r.DonVi ? "/" + r.DonVi : ""}`);
  parts.push(r.TonKho > 0 ? `Còn hàng (${r.TonKho})` : "HẾT HÀNG");
  if (r.HopLamQua) parts.push("Có hộp làm quà");
  if (r.MoTa) parts.push(`Mô tả: ${r.MoTa}`);
  if (r.HuongVi) parts.push(`Vị: ${r.HuongVi}`);
  if (r.XuatXu) parts.push(`Xuất xứ: ${r.XuatXu}`);
  if (r.CachDung) parts.push(`Cách dùng: ${r.CachDung}`);
  if (r.BaoQuan) parts.push(`Bảo quản: ${r.BaoQuan}`);
  if (r.HanDung) parts.push(`HSD: ${Number.isFinite(Number(r.HanDung)) ? Math.round(Number(r.HanDung)) + " ngày" : r.HanDung}`);
  if (r.LuuYDiUng) parts.push(`Dị ứng: ${r.LuuYDiUng}`);
  return parts.join(". ");
}

function buildCandidates(productRows) {
  const items = load();
  const candidates = [];
  if (Array.isArray(productRows) && productRows.length) {
    for (const r of productRows) {
      candidates.push({
        id: `dish_${r.MaMon || r.TenMon}`,
        source: "Sản phẩm",
        type: "product",
        titleNorm: norm(String(r.TenMon || "").replace(/\(.*?\)/g, " ").trim()),
        meta: r,
        text: formatDishCompact(r),
      });
    }
  } else {
    items.filter((it) => it.source === "Sản phẩm").forEach((it, idx) => {
      candidates.push({
        id: `idx_prod_${idx}`,
        source: it.source,
        type: "product",
        titleNorm: norm(it.text.split(" (nhóm:")[0]),
        vec: it.vec,
        text: it.text,
      });
    });
  }

  // Tài liệu miền kiến thức (ưu tiên file docs/ trên đĩa + PDF trong index.json nếu có)
  const diskDocs = loadDiskDocs();
  const diskFiles = new Set(diskDocs.map((d) => d.source));
  diskDocs.forEach((d, idx) => {
    candidates.push({
      id: `doc_${d.source}_${idx}`,
      source: d.source,
      type: "doc",
      titleNorm: norm(d.source),
      text: d.text,
    });
  });
  items
    .filter((it) => it.source !== "Sản phẩm" && !diskFiles.has(it.source))
    .forEach((it, idx) => {
      candidates.push({
        id: `idx_doc_${idx}`,
        source: it.source,
        type: "doc",
        titleNorm: norm(it.source),
        vec: it.vec,
        text: it.text,
      });
    });

  return candidates;
}

// BM25 trên tập ứng viên (k1=1.5, b=0.75) cho cả từ đơn và cụm 2 từ (bigram)
function scoreBM25(queryExpanded, candidates) {
  const qUni = tokenize(queryExpanded);
  const qBi = makeBigrams(qUni);
  const qTerms = [...qUni, ...qBi];
  if (!qTerms.length) return candidates.map(() => 0);

  const docsTokens = candidates.map((c) => {
    const u = tokenize(c.text);
    const b = makeBigrams(u);
    const tf = new Map();
    for (const t of u) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of b) tf.set(t, (tf.get(t) || 0) + 1.5); // trọng số cao hơn cho cụm 2 từ chính xác
    return { tf, len: u.length || 1 };
  });

  const N = candidates.length;
  const avgdl = docsTokens.reduce((s, d) => s + d.len, 0) / (N || 1);
  const df = new Map();
  for (const term of new Set(qTerms)) {
    let count = 0;
    for (const d of docsTokens) if (d.tf.has(term)) count++;
    df.set(term, count);
  }

  const k1 = 1.5, b = 0.75;
  return docsTokens.map((d, idx) => {
    let score = 0;
    for (const term of qTerms) {
      const f = d.tf.get(term) || 0;
      if (!f) continue;
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const num = f * (k1 + 1);
      const den = f + k1 * (1 - b + b * (d.len / avgdl));
      score += idf * (num / den);
    }
    const cand = candidates[idx];
    if (cand.titleNorm && cand.titleNorm.length >= 4) {
      if (queryExpanded.includes(cand.titleNorm)) {
        score += 4.0;
      } else {
        // Khớp theo cụm từ cốt lõi của tên món (vd: "nem chua" -> "nem chua thanh hoa")
        const titleToks = tokenize(cand.titleNorm);
        const matchedTitleToks = titleToks.filter((t) => qUni.includes(t));
        if (titleToks.length >= 2 && matchedTitleToks.length === titleToks.length) score += 3.5;
        else if (matchedTitleToks.length >= 2) score += 1.5;
      }
    }
    return score;
  });
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

const qCache = new Map();

// Reranking theo thang điểm RRF (~0.0002 - 0.0015 để tinh chỉnh thứ hạng mà không phá vỡ BM25/RRF)
function rerankBonus(qNorm, c, qTokens) {
  let bonus = 0;
  if (c.type === "product") {
    if (c.titleNorm) {
      const titleToks = tokenize(c.titleNorm);
      if (titleToks.length >= 2 && titleToks.every((t) => qTokens.includes(t))) bonus += 0.0015;
    }
    if (c.meta) {
      if (/qua bieu|qua tang|hop qua|lam qua/.test(qNorm) && c.meta.HopLamQua) bonus += 0.0006;
      if (c.meta.TonKho > 0) bonus += 0.0002;
      if (/cao cap|sep|doi tac|400k|500k/.test(qNorm) && Number(c.meta.Gia) >= 350000) bonus += 0.0008;
    }
  }
  if (c.type === "doc" && /ship|giao hang|van chuyen|cod|thanh toan|doi tra|may bay|ky gui|dong lanh|thung xop|qua bieu|mat khau|kiem tra/.test(qNorm)) {
    bonus += 0.0012;
  }
  return bonus;
}

async function search(question, k = 4, productRows = null, options = {}) {
  const qNorm = norm(question);
  const qExpanded = options.disableExpansion ? qNorm : expandQuery(question);
  const qTokens = tokenize(qExpanded);
  const candidates = buildCandidates(productRows);
  if (!candidates.length) return [];

  const bm25Scores = scoreBM25(qExpanded, candidates);
  const bm25Ranked = candidates
    .map((c, i) => ({ idx: i, score: bm25Scores[i] }))
    .sort((a, b) => b.score - a.score);

  const topBm25 = bm25Ranked[0] ? bm25Ranked[0].score : 0;
  const rankBm25 = new Map();
  bm25Ranked.forEach((x, r) => rankBm25.set(x.idx, r + 1));

  // Chỉ gọi Vector Embedding nếu được yêu cầu hoặc khi BM25 không tìm thấy điểm mạnh và có index vector sẵn
  let stage = options.disableRerank ? "bm25_raw" : "bm25_rerank";
  const vecScores = new Array(candidates.length).fill(0);
  const rankVec = new Map();

  const indexItems = load();
  const canTryDense =
    options.useDense !== false &&
    topBm25 < 3.5 &&
    indexItems.some((it) => Array.isArray(it.vec));

  if (canTryDense) {
    try {
      let qv = qCache.get(qNorm);
      if (!qv) {
        [qv] = await embed([question], 5000);
        if (qCache.size > 200) qCache.delete(qCache.keys().next().value);
        qCache.set(qNorm, qv);
      }
      // Ánh xạ cosine score từ index.json về ứng viên hiện tại theo text/source
      const vecBySourceText = new Map();
      for (const it of indexItems) {
        if (Array.isArray(it.vec)) {
          const titleKey = norm(it.source === "Sản phẩm" ? it.text.split(" (nhóm:")[0] : it.text.slice(0, 80));
          vecBySourceText.set(titleKey, cosine(qv, it.vec));
        }
      }
      const vecRanked = candidates
        .map((c, i) => {
          const key = c.type === "product" ? c.titleNorm : norm(c.text.slice(0, 80));
          const s = vecBySourceText.get(key) || 0;
          vecScores[i] = s;
          return { idx: i, score: s };
        })
        .sort((a, b) => b.score - a.score);
      vecRanked.forEach((x, r) => rankVec.set(x.idx, r + 1));
      stage = "hybrid_rrf";
    } catch {
      stage = "bm25_rerank";
    }
  }

  // Reciprocal Rank Fusion (RRF, k=60) + Rerank bonus
  const K_RRF = 60;
  const fused = candidates.map((c, i) => {
    const bm = bm25Scores[i];
    const rrfBm = bm > 0 ? 1 / (K_RRF + rankBm25.get(i)) : 0;
    const rrfVec = rankVec.has(i) && vecScores[i] > 0.25 ? 1 / (K_RRF + rankVec.get(i)) : 0;
    const bonus = options.disableRerank ? 0 : rerankBonus(qNorm, c, qTokens);
    const finalScore = rrfBm + rrfVec + (rrfBm > 0 || rrfVec > 0 ? bonus : 0);
    return {
      source: c.source,
      type: c.type,
      text: c.text,
      score: Number(finalScore.toFixed(5)),
      bm25Score: Number(bm.toFixed(3)),
      vectorScore: Number(vecScores[i].toFixed(3)),
      stage,
    };
  });

  fused.sort((a, b) => b.score - a.score);
  const picked = fused.filter((x) => x.score > 0).slice(0, k);
  if (picked.length) return picked;

  // Dự phòng tối thiểu nếu không từ khóa nào khớp
  return candidates
    .filter((c) => c.type === "product" && c.meta && c.meta.TonKho > 0)
    .slice(0, k)
    .map((c) => ({ source: c.source, type: c.type, text: c.text, score: 0, bm25Score: 0, vectorScore: 0, stage: "fallback_popular" }));
}

const reload = () => { index = null; liveDocChunks = null; qCache.clear(); };

module.exports = { search, reload, hasExternalDocs, formatDishCompact, expandQuery, scoreBM25, loadDiskDocs };
