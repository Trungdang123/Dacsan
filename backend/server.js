// Chạy: node server.js  (cùng thư mục với db.js, api.js, ollama.js, rag.js, chatStore.js)
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { db } = require("./db");
const { registerApi } = require("./api");
const { chatWithStats, chatStream, warmup, LLM_INFO } = require("./ollama");
const { fastAnswer } = require("./fast");
const { createChatStore } = require("./chatStore");
const { createMetricsStore, checkPriceGrounding } = require("./metrics");
const rag = require("./rag");
const { search } = rag;

const PORT = Number(process.env.PORT || 3000);
const IMAGES_DIR = path.join(__dirname, "images");
const FRONTEND_DIR = [
  path.join(__dirname, "..", "frontend"),
  path.join(__dirname, "frontend"),
  path.join(__dirname, "public"),
  path.join(__dirname, "..", "Html test"),
  path.join(__dirname, "Html test"),
].find((p) => fs.existsSync(p)) || path.join(__dirname, "..", "frontend");
const app = express();
app.use(cors({ exposedHeaders: ["X-Conversation-Id", "X-Chat-Source", "X-Chat-Latency-Ms"] }));
app.use(express.json({ limit: "3mb" })); // ảnh món tải lên được gửi dạng base64
app.use("/images", express.static(IMAGES_DIR));
app.use(express.static(FRONTEND_DIR));

const qVisibleDishes = db.prepare("SELECT * FROM MonAn WHERE COALESCE(HienThi, 1) = 1 ORDER BY MaMon");
const getVisibleDishes = () => qVisibleDishes.all();

// Cửa hàng chỉ thấy món đang bật hiển thị
app.get("/api/products", (req, res) => {
  const rows = getVisibleDishes();
  res.json(rows.map((r) => ({
    id: r.MaMon, name: r.TenMon, category: r.NhomMon,
    price: r.Gia, unit: r.DonVi, image: r.HinhAnh,
    stock: r.TonKho, gift: !!r.HopLamQua, desc: r.MoTa, flavor: r.HuongVi,
    origin: r.XuatXu, usage: r.CachDung, storage: r.BaoQuan,
    shelfLife: r.HanDung, allergy: r.LuuYDiUng,
  })));
});

// Đăng nhập, đặt hàng (/api/orders), toàn bộ API quản lý nằm trong api.js
registerApi(app, db, {
  imagesDir: IMAGES_DIR,
  onReindex: async () => { const n = await require("./ingest").ingest(); rag.reload(); return n; },
});

const chatStore = createChatStore(db);
const metricsStore = createMetricsStore(db);
const getCustomerUser = (req) => {
  const u = app.locals.identify ? app.locals.identify(req) : null;
  return u && u.type === "khachhang" ? u : null;
};

// Câu hỏi độc lập (không phụ thuộc ngữ cảnh trước / thông tin cá nhân) đã trả lời trong 10 phút thì trả ngay
const answerCache = new Map();
const CACHE_MS = 10 * 60 * 1000;
const cacheKey = (m) => m.trim().toLowerCase().replace(/\s+/g, " ");
const isContextOrPersonal = (m) => /đơn|của tôi|mình|tôi đã|món đó|món này|cái đó|cái này|loại đó|loại này|nó\b/i.test(m);

const SYSTEM_PROMPT =
  "Bạn là trợ lý bán hàng của cửa hàng Đặc sản Thanh Hóa. Trả lời bằng tiếng Việt, lịch sự, ngắn gọn (2-3 câu). " +
  "CHỈ dùng thông tin trong phần DỮ LIỆU và LỊCH SỬ HỘI THOẠI, không tự bịa giá hay tồn kho. " +
  "Nếu thiếu thông tin, nói rõ chưa có thông tin và gợi ý khách liên hệ cửa hàng. " +
  "Câu hỏi không liên quan đến cửa hàng hoặc đặc sản: từ chối lịch sự và đưa khách về chủ đề sản phẩm. " +
  "Món HẾT HÀNG thì báo hết hàng và gợi ý món tương tự còn hàng.";

async function buildMessages(message, history, productRows, custCtx) {
  // Nếu câu hiện tại ngắn (câu hỏi nối tiếp), ghép thêm câu hỏi trước của khách để tìm đúng món
  let ragQuery = message;
  if (message.trim().split(/\s+/).length < 6 && history.length) {
    const prevUser = [...history].reverse().find((h) => h.role === "user");
    if (prevUser) ragQuery = `${prevUser.content} ${message}`;
  }

  const tRag = performance.now();
  const hits = await search(ragQuery, 4, productRows);
  const ragMs = Number((performance.now() - tRag).toFixed(2));
  const context = hits.length
    ? hits.map((h, i) => `[${i + 1}] (${h.source}) ${h.text}`).join("\n")
    : "(không có dữ liệu)";

  let sys = SYSTEM_PROMPT;
  if (custCtx && custCtx.customer) {
    const c = custCtx.customer;
    const recentOrderTxt = custCtx.customerOrders && custCtx.customerOrders.length
      ? `; đơn gần nhất #${custCtx.customerOrders[0].id} (${custCtx.customerOrders[0].items.map((i) => i.name).slice(0, 3).join(", ")})`
      : "";
    sys += `\nKHÁCH HÀNG: ${c.name} (SĐT ${c.phone}${recentOrderTxt}).`;
  }
  sys += "\n\nDỮ LIỆU:\n" + context;

  const msgs = [{ role: "system", content: sys }];
  for (const h of history.slice(-8)) {
    msgs.push({ role: h.role, content: h.content });
  }
  msgs.push({ role: "user", content: message });
  return { msgs, hits, ragMs };
}

function fallbackFromHits(hits) {
  if (hits && hits.length && (hits[0].score > 0.005 || hits[0].bm25Score > 0.4)) {
    const lines = hits.slice(0, 3).map((h) => `- (${h.source}) ${h.text}`);
    return "Dạ hiện trợ lý AI chuyên sâu đang bận, em gửi nhanh thông tin liên quan từ cửa hàng ạ:\n" + lines.join("\n");
  }
  return "Dạ hiện hệ thống AI chưa sẵn sàng (hãy kiểm tra Ollama đang chạy). Anh/chị có thể hỏi trực tiếp tên món, giá cả, quà biếu hoặc chọn sản phẩm trên gian hàng ạ.";
}

const readChatInput = (req) => {
  const b = req.body && typeof req.body === "object" ? req.body : {};
  return {
    message: String(b.message || "").trim().slice(0, 500),
    conversationId: b.conversationId,
    sessionId: b.sessionId,
    clientHistory: b.history,
  };
};

function prepareChatContext(req, input) {
  const customerUser = getCustomerUser(req);
  if (customerUser) {
    const convId = chatStore.getOrCreateActiveConversation(customerUser.id, input.conversationId, input.message);
    const history = chatStore.getRecentMessages(convId, 8);
    const custCtx = chatStore.getCustomerContext(customerUser.id);
    return { customerUser, convId, history, custCtx };
  }
  const history = chatStore.getGuestHistory(input.sessionId, input.clientHistory);
  return { customerUser: null, convId: null, history, custCtx: null };
}

function persistChatTurn(ctx, input, reply) {
  if (!reply || !String(reply).trim()) return;
  if (ctx.customerUser && ctx.convId) {
    chatStore.appendTurn(ctx.convId, input.message, reply);
  } else if (input.sessionId) {
    chatStore.appendGuestTurn(input.sessionId, input.message, reply, ctx.history);
  }
}

/* ================= Quản lý lịch sử trò chuyện ================= */
app.get("/api/chat/state", (req, res) => {
  const u = getCustomerUser(req);
  if (!u) return res.json({ authenticated: false, conversations: [], activeConversation: null });
  const reqId = Number(req.query.conversationId);
  const activeConversation = Number.isInteger(reqId) && reqId > 0
    ? (chatStore.getConversation(u.id, reqId) || chatStore.getLatestConversation(u.id))
    : chatStore.getLatestConversation(u.id);
  res.json({
    authenticated: true,
    customer: { id: u.id, name: u.name },
    conversations: chatStore.listConversations(u.id),
    activeConversation,
  });
});

app.get("/api/chat/conversations", (req, res) => {
  const u = getCustomerUser(req);
  if (!u) return res.status(401).json({ error: "Bạn cần đăng nhập" });
  res.json(chatStore.listConversations(u.id));
});

app.get("/api/chat/conversations/:id", (req, res) => {
  const u = getCustomerUser(req);
  if (!u) return res.status(401).json({ error: "Bạn cần đăng nhập" });
  const conv = chatStore.getConversation(u.id, Number(req.params.id));
  if (!conv) return res.status(404).json({ error: "Không tìm thấy cuộc trò chuyện" });
  res.json(conv);
});

app.post("/api/chat/conversations", (req, res) => {
  const u = getCustomerUser(req);
  if (!u) return res.status(401).json({ error: "Bạn cần đăng nhập" });
  const b = req.body && typeof req.body === "object" ? req.body : {};
  const conv = chatStore.createConversation(u.id, String(b.title || "").slice(0, 80), b.initialMessages);
  res.json({ conversation: conv, conversations: chatStore.listConversations(u.id) });
});

app.delete("/api/chat/conversations/:id", (req, res) => {
  const u = getCustomerUser(req);
  if (!u) return res.status(401).json({ error: "Bạn cần đăng nhập" });
  const ok = chatStore.deleteConversation(u.id, Number(req.params.id));
  if (!ok) return res.status(404).json({ error: "Không tìm thấy cuộc trò chuyện" });
  res.json({ ok: true, conversations: chatStore.listConversations(u.id) });
});

app.post("/api/chat/guest/reset", (req, res) => {
  const sid = req.body && req.body.sessionId;
  if (sid) chatStore.clearGuestSession(sid);
  res.json({ ok: true });
});

/* ================= Độ đo kỹ thuật chatbot (nhân viên/quản lý) ================= */
app.get("/api/admin/chatbot/metrics", (req, res, next) => {
  if (app.locals.needStaff) return app.locals.needStaff(req, res, next);
  next();
}, (req, res) => {
  res.json({ engine: LLM_INFO, ...metricsStore.summary(500) });
});

/* ================= Chatbot trả lời nhanh & AI ================= */
app.post("/api/chat", async (req, res) => {
  const t0 = performance.now();
  try {
    const input = readChatInput(req);
    if (!input.message) return res.status(400).json({ reply: "Anh/chị hãy nhập câu hỏi nhé." });

    const ctx = prepareChatContext(req, input);
    const productRows = getVisibleDishes();
    const quick = fastAnswer(input.message, productRows, {
      history: ctx.history,
      customer: ctx.custCtx ? ctx.custCtx.customer : null,
      customerOrders: ctx.custCtx ? ctx.custCtx.customerOrders : null,
    });
    if (quick) {
      const totalMs = Number((performance.now() - t0).toFixed(2));
      persistChatTurn(ctx, input, quick);
      metricsStore.record({ route: "fast", ragStage: "rule_db", totalMs, ttftMs: totalMs, grounded: true });
      return res.json({ reply: quick, conversationId: ctx.convId, source: "fast", latencyMs: totalMs });
    }

    const canCache = ctx.history.length === 0 && !isContextOrPersonal(input.message);
    const key = cacheKey(input.message);
    if (canCache) {
      const hit = answerCache.get(key);
      if (hit && Date.now() - hit.t < CACHE_MS) {
        const totalMs = Number((performance.now() - t0).toFixed(2));
        persistChatTurn(ctx, input, hit.reply);
        metricsStore.record({ route: "cache", ragStage: "cache", totalMs, ttftMs: totalMs, grounded: true });
        return res.json({ reply: hit.reply, conversationId: ctx.convId, source: "cache", latencyMs: totalMs });
      }
    }

    const { msgs, hits, ragMs } = await buildMessages(input.message, ctx.history, productRows, ctx.custCtx);
    let reply;
    let source = "ai";
    let llmStats = {};
    try {
      const out = await chatWithStats(msgs);
      reply = out.text;
      llmStats = out.stats || {};
    } catch (aiErr) {
      console.error("Ollama /api/chat lỗi:", aiErr.message);
      reply = fallbackFromHits(hits);
      source = "fallback";
    }
    const totalMs = Number((performance.now() - t0).toFixed(2));
    const grounded = checkPriceGrounding(reply, productRows, hits);
    if (canCache && source === "ai" && grounded && reply && reply.trim()) {
      answerCache.set(key, { reply, t: Date.now() });
    }
    persistChatTurn(ctx, input, reply);
    metricsStore.record({
      route: source,
      ragStage: hits[0] ? hits[0].stage : "none",
      ragMs,
      ttftMs: totalMs,
      totalMs,
      promptTokens: llmStats.promptTokens || 0,
      outputTokens: llmStats.outputTokens || 0,
      tokPerSec: llmStats.tokPerSec || 0,
      topRagScore: hits[0] ? hits[0].score : 0,
      grounded,
    });
    res.json({ reply, conversationId: ctx.convId, source, latencyMs: totalMs, grounded });
  } catch (e) {
    console.error(e.message);
    res.status(500).json({ reply: null });
  }
});

// Gửi chữ về từng phần (văn bản thuần, UTF-8) để khách thấy câu trả lời hiện dần
app.post("/api/chat-stream", async (req, res) => {
  const t0 = performance.now();
  const ac = new AbortController();
  res.on("close", () => { if (!res.writableEnded) ac.abort(); });
  try {
    const input = readChatInput(req);
    if (!input.message) return res.status(400).end("Anh/chị hãy nhập câu hỏi nhé.");

    const ctx = prepareChatContext(req, input);
    const productRows = getVisibleDishes();

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    if (ctx.convId) res.setHeader("X-Conversation-Id", String(ctx.convId));

    const quick = fastAnswer(input.message, productRows, {
      history: ctx.history,
      customer: ctx.custCtx ? ctx.custCtx.customer : null,
      customerOrders: ctx.custCtx ? ctx.custCtx.customerOrders : null,
    });
    if (quick) {
      const totalMs = Number((performance.now() - t0).toFixed(2));
      res.setHeader("X-Chat-Source", "fast");
      res.setHeader("X-Chat-Latency-Ms", String(totalMs));
      persistChatTurn(ctx, input, quick);
      metricsStore.record({ route: "fast", ragStage: "rule_db", totalMs, ttftMs: totalMs, grounded: true });
      return res.end(quick);
    }

    const canCache = ctx.history.length === 0 && !isContextOrPersonal(input.message);
    const key = cacheKey(input.message);
    if (canCache) {
      const hit = answerCache.get(key);
      if (hit && Date.now() - hit.t < CACHE_MS) {
        const totalMs = Number((performance.now() - t0).toFixed(2));
        res.setHeader("X-Chat-Source", "cache");
        res.setHeader("X-Chat-Latency-Ms", String(totalMs));
        persistChatTurn(ctx, input, hit.reply);
        metricsStore.record({ route: "cache", ragStage: "cache", totalMs, ttftMs: totalMs, grounded: true });
        return res.end(hit.reply);
      }
    }

    res.setHeader("X-Chat-Source", "ai");
    const { msgs, hits, ragMs } = await buildMessages(input.message, ctx.history, productRows, ctx.custCtx);
    let full = "";
    let ttftMs = 0;
    let source = "ai";
    let llmStats = {};
    try {
      for await (const piece of chatStream(msgs, ac.signal, (s) => { llmStats = s; })) {
        if (!ttftMs) ttftMs = Number((performance.now() - t0).toFixed(2));
        full += piece;
        res.write(piece);
      }
    } catch (aiErr) {
      if (aiErr.name === "AbortError") throw aiErr;
      console.error("Ollama /api/chat-stream lỗi:", aiErr.message);
      if (!full.trim()) {
        source = "fallback";
        full = fallbackFromHits(hits);
        ttftMs = Number((performance.now() - t0).toFixed(2));
        res.write(full);
      }
    }
    if (!ac.signal.aborted && full.trim()) {
      const totalMs = Number((performance.now() - t0).toFixed(2));
      const grounded = checkPriceGrounding(full, productRows, hits);
      if (canCache && source === "ai" && grounded) answerCache.set(key, { reply: full, t: Date.now() });
      persistChatTurn(ctx, input, full);
      metricsStore.record({
        route: source,
        ragStage: hits[0] ? hits[0].stage : "none",
        ragMs,
        ttftMs: ttftMs || totalMs,
        totalMs,
        promptTokens: llmStats.promptTokens || 0,
        outputTokens: llmStats.outputTokens || 0,
        tokPerSec: llmStats.tokPerSec || 0,
        topRagScore: hits[0] ? hits[0].score : 0,
        grounded,
      });
    }
    res.end();
  } catch (e) {
    if (e.name !== "AbortError") console.error(e.message);
    if (!res.headersSent) res.status(500).json({ reply: null });
    else res.end();
  }
});

// Lỗi không lường trước (ví dụ JSON gửi lên sai định dạng) trả về JSON thay vì trang lỗi HTML
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const code = err.status || err.statusCode || 500;
  res.status(code).json({ error: code === 413 ? "Dữ liệu gửi lên quá lớn" : code < 500 ? "Yêu cầu không hợp lệ" : "Lỗi máy chủ" });
});

app.listen(PORT, () => {
  console.log(`Server chạy tại http://localhost:${PORT}`);
  // Chỉ nạp sẵn model chat khi khởi động (BM25 + RRF đã xử lý nhanh không cần nạp bge-m3 vào VRAM lúc mở máy)
  warmup({ withEmbed: false })
    .then((m) => console.log(`Đã nạp sẵn mô hình AI${m ? ": " + m : ""}`))
    .catch((e) => console.warn("Chưa nạp được mô hình (Ollama đã chạy chưa?):", e.message));
});
