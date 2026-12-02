// Lưu trữ và quản lý lịch sử cuộc trò chuyện:
// - Khách hàng đã đăng nhập: lưu lâu dài theo MaKH trong SQLite (CuocTroChuyen + TinNhanChat)
// - Khách vãng lai (chưa đăng nhập): lưu phiên tạm trong RAM theo sessionId + đồng bộ với history phía khung chat
const { nowIso } = require("./db");

const MAX_HISTORY = 10;
const MAX_MSG_LEN = 400;
const GUEST_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_GUEST_SESSIONS = 500;

function makeTitle(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "Cuộc trò chuyện mới";
  return clean.length > 60 ? clean.slice(0, 57) + "..." : clean;
}

function sanitizeHistory(raw, limit = MAX_HISTORY) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const role = item.role === "assistant" ? "assistant" : item.role === "user" ? "user" : null;
    const content = String(item.content || "").trim().slice(0, MAX_MSG_LEN);
    if (!role || !content) continue;
    out.push({ role, content });
  }
  return out.slice(-limit);
}

function createChatStore(db) {
  const guestSessions = new Map();

  function cleanGuestId(raw) {
    const s = String(raw || "").trim();
    return /^[a-zA-Z0-9_-]{8,64}$/.test(s) ? s : null;
  }

  function pruneGuests() {
    const now = Date.now();
    for (const [k, v] of guestSessions) {
      if (now - v.updatedAt > GUEST_TTL_MS) guestSessions.delete(k);
    }
    while (guestSessions.size > MAX_GUEST_SESSIONS) {
      guestSessions.delete(guestSessions.keys().next().value);
    }
  }

  function getGuestHistory(sessionId, clientHistory) {
    const sid = cleanGuestId(sessionId);
    const sanitizedClient = sanitizeHistory(clientHistory);
    if (!sid) return sanitizedClient;
    const entry = guestSessions.get(sid);
    if (entry && entry.messages.length) {
      // Nếu client có lịch sử mới hơn hoặc server chưa đủ, ưu tiên bản có nhiều lượt hơn nhưng giữ giới hạn
      return entry.messages.length >= sanitizedClient.length
        ? entry.messages.slice(-MAX_HISTORY)
        : sanitizedClient;
    }
    if (sanitizedClient.length) {
      pruneGuests();
      guestSessions.set(sid, { messages: [...sanitizedClient], updatedAt: Date.now() });
    }
    return sanitizedClient;
  }

  function appendGuestTurn(sessionId, userText, assistantText, seedHistory) {
    const sid = cleanGuestId(sessionId);
    if (!sid) return;
    pruneGuests();
    let entry = guestSessions.get(sid);
    if (!entry) {
      entry = { messages: sanitizeHistory(seedHistory, 20), updatedAt: Date.now() };
    }
    entry.messages.push({ role: "user", content: String(userText).slice(0, 1000) });
    entry.messages.push({ role: "assistant", content: String(assistantText).slice(0, 2000) });
    if (entry.messages.length > 30) entry.messages = entry.messages.slice(-30);
    entry.updatedAt = Date.now();
    guestSessions.set(sid, entry);
  }

  function clearGuestSession(sessionId) {
    const sid = cleanGuestId(sessionId);
    if (sid) guestSessions.delete(sid);
  }

  // ---------- Khách hàng đã đăng nhập (SQLite) ----------
  const qList = db.prepare(`
    SELECT c.MaCTC AS id, c.TieuDe AS title, c.NgayTao AS createdAt, c.NgayCapNhat AS updatedAt,
           (SELECT COUNT(*) FROM TinNhanChat t WHERE t.MaCTC = c.MaCTC) AS messageCount,
           (SELECT t.NoiDung FROM TinNhanChat t WHERE t.MaCTC = c.MaCTC ORDER BY t.MaTN DESC LIMIT 1) AS preview
    FROM CuocTroChuyen c
    WHERE c.MaKH = ?
    ORDER BY c.NgayCapNhat DESC, c.MaCTC DESC
    LIMIT ?
  `);
  const qConv = db.prepare("SELECT MaCTC AS id, MaKH, TieuDe AS title, NgayTao AS createdAt, NgayCapNhat AS updatedAt FROM CuocTroChuyen WHERE MaCTC = ? AND MaKH = ?");
  const qLatestConv = db.prepare("SELECT MaCTC AS id, TieuDe AS title, NgayTao AS createdAt, NgayCapNhat AS updatedAt FROM CuocTroChuyen WHERE MaKH = ? ORDER BY NgayCapNhat DESC, MaCTC DESC LIMIT 1");
  const qMsgs = db.prepare("SELECT MaTN AS id, VaiTro AS role, NoiDung AS content, NgayTao AS createdAt FROM TinNhanChat WHERE MaCTC = ? ORDER BY MaTN ASC");
  const qRecentMsgs = db.prepare("SELECT VaiTro AS role, NoiDung AS content FROM TinNhanChat WHERE MaCTC = ? ORDER BY MaTN DESC LIMIT ?");
  const qOrderLines = db.prepare("SELECT TenMon AS name, SoLuong AS qty FROM ChiTietDonHang WHERE MaDon = ? ORDER BY MaCT");

  function listConversations(maKH, limit = 20) {
    return qList.all(maKH, limit).map((c) => ({
      id: c.id,
      title: c.title || "Cuộc trò chuyện mới",
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      messageCount: c.messageCount,
      preview: c.preview ? (c.preview.length > 70 ? c.preview.slice(0, 67) + "..." : c.preview) : "",
    }));
  }

  function getConversation(maKH, maCTC) {
    const c = qConv.get(maCTC, maKH);
    if (!c) return null;
    return {
      id: c.id,
      title: c.title || "Cuộc trò chuyện mới",
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      messages: qMsgs.all(c.id),
    };
  }

  function getLatestConversation(maKH) {
    const c = qLatestConv.get(maKH);
    if (!c) return null;
    return {
      id: c.id,
      title: c.title || "Cuộc trò chuyện mới",
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      messages: qMsgs.all(c.id),
    };
  }

  const createConvTx = db.transaction((maKH, title, initialMessages) => {
    const ts = nowIso();
    const cleanMsgs = sanitizeHistory(initialMessages, 30);
    const finalTitle = title ? makeTitle(title) : makeTitle((cleanMsgs.find((m) => m.role === "user") || {}).content);
    const maCTC = Number(
      db.prepare("INSERT INTO CuocTroChuyen (MaKH, TieuDe, NgayTao, NgayCapNhat) VALUES (?, ?, ?, ?)")
        .run(maKH, finalTitle, ts, ts).lastInsertRowid
    );
    const ins = db.prepare("INSERT INTO TinNhanChat (MaCTC, VaiTro, NoiDung, NgayTao) VALUES (?, ?, ?, ?)");
    for (const m of cleanMsgs) {
      ins.run(maCTC, m.role, m.content, ts);
    }
    return maCTC;
  });

  function createConversation(maKH, title = "", initialMessages = []) {
    const id = createConvTx(maKH, title, initialMessages);
    return getConversation(maKH, id);
  }

  function getOrCreateActiveConversation(maKH, requestedId, firstUserText) {
    const idNum = Number(requestedId);
    if (Number.isInteger(idNum) && idNum > 0) {
      const found = qConv.get(idNum, maKH);
      if (found) return found.id;
    }
    const latest = qLatestConv.get(maKH);
    if (latest) return latest.id;
    const ts = nowIso();
    return Number(
      db.prepare("INSERT INTO CuocTroChuyen (MaKH, TieuDe, NgayTao, NgayCapNhat) VALUES (?, ?, ?, ?)")
        .run(maKH, makeTitle(firstUserText), ts, ts).lastInsertRowid
    );
  }

  function getRecentMessages(maCTC, limit = MAX_HISTORY) {
    return qRecentMsgs.all(maCTC, limit).reverse().map((m) => ({
      role: m.role,
      content: String(m.content || "").slice(0, MAX_MSG_LEN),
    }));
  }

  const appendTurnTx = db.transaction((maCTC, userText, assistantText) => {
    const ts = nowIso();
    const ins = db.prepare("INSERT INTO TinNhanChat (MaCTC, VaiTro, NoiDung, NgayTao) VALUES (?, ?, ?, ?)");
    ins.run(maCTC, "user", String(userText).slice(0, 1000), ts);
    ins.run(maCTC, "assistant", String(assistantText).slice(0, 4000), ts);
    const row = db.prepare("SELECT TieuDe FROM CuocTroChuyen WHERE MaCTC = ?").get(maCTC);
    const shouldRetitle = !row || !row.TieuDe || row.TieuDe === "Cuộc trò chuyện mới";
    if (shouldRetitle) {
      db.prepare("UPDATE CuocTroChuyen SET TieuDe = ?, NgayCapNhat = ? WHERE MaCTC = ?").run(makeTitle(userText), ts, maCTC);
    } else {
      db.prepare("UPDATE CuocTroChuyen SET NgayCapNhat = ? WHERE MaCTC = ?").run(ts, maCTC);
    }
  });

  function deleteConversation(maKH, maCTC) {
    const r = db.prepare("DELETE FROM CuocTroChuyen WHERE MaCTC = ? AND MaKH = ?").run(maCTC, maKH);
    return r.changes > 0;
  }

  function getCustomerContext(maKH) {
    const kh = db.prepare("SELECT MaKH, HoTen, SoDienThoai, DiaChi FROM KhachHang WHERE MaKH = ?").get(maKH);
    if (!kh) return null;
    const orders = db.prepare(
      "SELECT MaDon AS id, TongTien AS total, TrangThai AS status, NgayTao AS createdAt FROM DonHang WHERE MaKH = ? AND DatKhiDangNhap = 1 ORDER BY MaDon DESC LIMIT 5"
    ).all(maKH);
    for (const o of orders) {
      o.items = qOrderLines.all(o.id);
    }
    return {
      customer: { id: kh.MaKH, name: kh.HoTen, phone: kh.SoDienThoai, address: kh.DiaChi },
      customerOrders: orders,
    };
  }

  return {
    sanitizeHistory,
    getGuestHistory,
    appendGuestTurn,
    clearGuestSession,
    listConversations,
    getConversation,
    getLatestConversation,
    createConversation,
    getOrCreateActiveConversation,
    getRecentMessages,
    appendTurn: appendTurnTx,
    deleteConversation,
    getCustomerContext,
  };
}

module.exports = { createChatStore };
