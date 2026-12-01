// Toàn bộ API đăng nhập, đặt hàng, và quản lý của nhân viên. server.js gọi registerApi(app, db, options).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { nowIso, normPhone, isPhone } = require("./db");
const { hashPassword, verifyPassword, burnTime, newToken, hashToken, randomPassword } = require("./security");

class HttpError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new HttpError(code, message); };

const body = (req) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});
const S = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const toInt = (v) => { const n = Number(v); return Number.isInteger(n) ? n : NaN; };
const like = (s) => "%" + String(s).replace(/[\\%_]/g, (m) => "\\" + m) + "%";
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

const ORDER_STATUS = ["moi", "dang_chuan_bi", "dang_giao", "hoan_tat", "da_huy"];
const NEXT_STATUS = {
  moi: ["dang_chuan_bi", "da_huy"],
  dang_chuan_bi: ["dang_giao", "da_huy"],
  dang_giao: ["hoan_tat", "da_huy"],
  hoan_tat: [],
  da_huy: [],
};
const LOYAL_ORDERS = 3;          // từ 3 đơn trở lên hoặc tổng chi từ 2 triệu = "Khách thân thiết"
const LOYAL_SPEND = 2000000;
const DAY = 24 * 3600 * 1000;

function registerApi(app, db, options = {}) {
  const imagesDir = options.imagesDir || path.join(__dirname, "images");
  fs.mkdirSync(imagesDir, { recursive: true });

  const handler = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      if (e instanceof HttpError) return res.status(e.code).json({ error: e.message });
      console.error(e);
      if (!res.headersSent) res.status(500).json({ error: "Lỗi máy chủ, hãy thử lại" });
    }
  };

  /* ================= Nhận diện người dùng từ token ================= */
  const qSession = db.prepare("SELECT LoaiTK, MaTK, HetHan FROM PhienDangNhap WHERE MaToken = ?");
  const qStaff = db.prepare("SELECT MaNV, TenDangNhap, HoTen, VaiTro, SoDienThoai, HoatDong FROM NhanVien WHERE MaNV = ?");
  const qCust = db.prepare("SELECT MaKH, HoTen, SoDienThoai, Email, DiaChi FROM KhachHang WHERE MaKH = ?");

  function identify(req) {
    const m = /^Bearer\s+([a-f0-9]{64})$/i.exec(req.headers.authorization || "");
    if (!m) return null;
    const tokenHash = hashToken(m[1].toLowerCase());
    const s = qSession.get(tokenHash);
    if (!s || s.HetHan <= nowIso()) return null;
    if (s.LoaiTK === "nhanvien") {
      const a = qStaff.get(s.MaTK);
      if (!a || !a.HoatDong) return null;
      return { type: "nhanvien", id: a.MaNV, role: a.VaiTro, name: a.HoTen, username: a.TenDangNhap, phone: a.SoDienThoai, tokenHash };
    }
    const a = qCust.get(s.MaTK);
    if (!a) return null;
    return { type: "khachhang", id: a.MaKH, role: "khachhang", name: a.HoTen, phone: a.SoDienThoai, email: a.Email, address: a.DiaChi, tokenHash };
  }
  const publicUser = (u) => u.type === "nhanvien"
    ? { id: u.id, name: u.name, username: u.username, phone: u.phone, vaiTro: u.role }
    : { id: u.id, name: u.name, phone: u.phone, email: u.email, address: u.address };

  const withUser = (req, res, next) => { req.user = identify(req); next(); };
  const need = (test, message) => (req, res, next) => {
    const u = identify(req);
    if (!u) return res.status(401).json({ error: "Bạn cần đăng nhập" });
    if (!test(u)) return res.status(403).json({ error: message || "Bạn không có quyền thực hiện thao tác này" });
    req.user = u;
    next();
  };
  const needStaff = need((u) => u.type === "nhanvien");
  const needManager = need((u) => u.type === "nhanvien" && u.role === "quanly", "Chỉ quản lý mới được thực hiện thao tác này");
  const needCustomer = need((u) => u.type === "khachhang");

  app.locals.identify = identify;
  app.locals.needCustomer = needCustomer;
  app.locals.needStaff = needStaff;

  /* ================= Đăng nhập, đăng ký ================= */
  // Sai mật khẩu 5 lần liên tiếp thì khóa 5 phút (theo địa chỉ + tên đăng nhập)
  const fails = new Map();
  const lockLeft = (key) => { const f = fails.get(key); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0; };
  function noteFail(key) {
    let f = fails.get(key) || { n: 0, until: 0 };
    if (f.until && f.until <= Date.now()) f = { n: 0, until: 0 };
    f.n++;
    if (f.n >= 5) { f.until = Date.now() + 5 * 60000; f.n = 0; }
    fails.set(key, f);
    if (fails.size > 5000) fails.clear();
  }

  function issueSession(type, id, ttlMs) {
    const token = newToken();
    const expires = new Date(Date.now() + ttlMs).toISOString();
    db.prepare("INSERT INTO PhienDangNhap (MaToken, LoaiTK, MaTK, HetHan) VALUES (?, ?, ?, ?)").run(hashToken(token), type, id, expires);
    db.prepare("DELETE FROM PhienDangNhap WHERE HetHan <= ?").run(nowIso());
    return { token, expires };
  }

  app.post("/api/auth/login", handler(async (req, res) => {
    const x = body(req);
    const type = x.role === "nhanvien" ? "nhanvien" : "khachhang";
    const username = S(x.username, 100);
    const password = String(x.password ?? "").slice(0, 200);
    if (!username || !password) fail(400, "Nhập tên đăng nhập và mật khẩu");
    const key = `${req.ip || ""}|${type}|${username.toLowerCase()}`;
    const left = lockLeft(key);
    if (left) fail(429, `Đăng nhập sai quá nhiều lần. Thử lại sau ${left} phút`);

    let acc;
    if (type === "nhanvien") {
      acc = db.prepare("SELECT * FROM NhanVien WHERE TenDangNhap = ?").get(username);
    } else {
      const ph = normPhone(username);
      acc = isPhone(ph)
        ? db.prepare("SELECT * FROM KhachHang WHERE SoDienThoai = ?").get(ph)
        : db.prepare("SELECT * FROM KhachHang WHERE Email = ?").get(username);
    }
    let ok = false;
    if (acc && acc.MatKhauHash) ok = verifyPassword(password, acc.MatKhauHash); else burnTime(password);
    if (!ok) { noteFail(key); fail(401, "Sai thông tin đăng nhập"); }
    if (type === "nhanvien" && !acc.HoatDong) fail(403, "Tài khoản đã bị khóa. Hãy liên hệ quản lý cửa hàng");
    fails.delete(key);

    const remember = !!x.remember;
    const ttl = type === "nhanvien" ? (remember ? 7 * DAY : 12 * 3600 * 1000) : (remember ? 30 * DAY : 2 * DAY);
    const id = type === "nhanvien" ? acc.MaNV : acc.MaKH;
    db.prepare(`UPDATE ${type === "nhanvien" ? "NhanVien" : "KhachHang"} SET DangNhapCuoi = ? WHERE ${type === "nhanvien" ? "MaNV" : "MaKH"} = ?`).run(nowIso(), id);
    const s = issueSession(type, id, ttl);
    const u = identify({ headers: { authorization: "Bearer " + s.token } });
    res.json({ token: s.token, expires: s.expires, role: type, user: publicUser(u) });
  }));

  app.post("/api/auth/register", handler(async (req, res) => {
    const x = body(req);
    const name = S(x.name, 100), phone = normPhone(x.phone), email = S(x.email, 120).toLowerCase();
    const address = S(x.address, 300), password = String(x.password ?? "");
    if (name.length < 2) fail(400, "Nhập họ và tên");
    if (!isPhone(phone)) fail(400, "Số điện thoại không hợp lệ, ví dụ 0912345678");
    if (email && !isEmail(email)) fail(400, "Email không hợp lệ");
    if (password.length < 6 || password.length > 200) fail(400, "Mật khẩu cần từ 6 ký tự");

    const existing = db.prepare("SELECT * FROM KhachHang WHERE SoDienThoai = ?").get(phone);
    if (existing && existing.MatKhauHash) fail(409, "Số điện thoại này đã có tài khoản. Hãy đăng nhập");
    if (email && db.prepare("SELECT 1 FROM KhachHang WHERE Email = ? AND MaKH <> ?").get(email, existing ? existing.MaKH : 0)) fail(409, "Email này đã được dùng cho tài khoản khác");

    // Khách từng đặt hàng không đăng nhập (đã có hồ sơ theo số điện thoại): gắn tài khoản vào hồ sơ đó.
    // Họ tên, email, địa chỉ lấy theo thông tin vừa nhập, không dùng lại dữ liệu cũ; các đơn cũ không hiện trong "Đơn của tôi" (chưa xác minh số điện thoại).
    let id;
    if (existing) {
      db.prepare("UPDATE KhachHang SET HoTen = ?, Email = ?, DiaChi = ?, MatKhauHash = ?, DangNhapCuoi = ? WHERE MaKH = ?")
        .run(name, email || null, address || null, hashPassword(password), nowIso(), existing.MaKH);
      id = existing.MaKH;
    } else {
      id = Number(db.prepare("INSERT INTO KhachHang (HoTen, SoDienThoai, Email, DiaChi, MatKhauHash, DangNhapCuoi) VALUES (?, ?, ?, ?, ?, ?)")
        .run(name, phone, email || null, address || null, hashPassword(password), nowIso()).lastInsertRowid);
    }
    const s = issueSession("khachhang", id, 7 * DAY);
    const u = identify({ headers: { authorization: "Bearer " + s.token } });
    res.json({ token: s.token, expires: s.expires, role: "khachhang", user: publicUser(u) });
  }));

  app.get("/api/auth/me", need(() => true), handler(async (req, res) => {
    res.json({ role: req.user.type, user: publicUser(req.user) });
  }));

  app.post("/api/auth/logout", handler(async (req, res) => {
    const u = identify(req);
    if (u) db.prepare("DELETE FROM PhienDangNhap WHERE MaToken = ?").run(u.tokenHash);
    res.json({ ok: true });
  }));

  app.post("/api/auth/change-password", need(() => true), handler(async (req, res) => {
    const x = body(req), u = req.user;
    const oldPw = String(x.oldPassword ?? ""), newPw = String(x.newPassword ?? "");
    const min = u.type === "nhanvien" ? 8 : 6;
    if (newPw.length < min || newPw.length > 200) fail(400, `Mật khẩu mới cần từ ${min} ký tự`);
    const table = u.type === "nhanvien" ? "NhanVien" : "KhachHang", pk = u.type === "nhanvien" ? "MaNV" : "MaKH";
    const acc = db.prepare(`SELECT MatKhauHash FROM ${table} WHERE ${pk} = ?`).get(u.id);
    if (!acc || !verifyPassword(oldPw, acc.MatKhauHash)) fail(400, "Mật khẩu hiện tại chưa đúng");
    db.prepare(`UPDATE ${table} SET MatKhauHash = ? WHERE ${pk} = ?`).run(hashPassword(newPw), u.id);
    db.prepare("DELETE FROM PhienDangNhap WHERE LoaiTK = ? AND MaTK = ? AND MaToken <> ?").run(u.type, u.id, u.tokenHash);
    res.json({ ok: true });
  }));

  /* ================= Đặt hàng (khách) ================= */
  function setStock(id, newQty, loai, reason, nvId, ts, maDon = null) {
    const cur = db.prepare("SELECT TonKho FROM MonAn WHERE MaMon = ?").get(id);
    if (!cur) fail(404, "Không tìm thấy món");
    const before = cur.TonKho || 0;
    db.prepare("UPDATE MonAn SET TonKho = ?, NgayCapNhat = ? WHERE MaMon = ?").run(newQty, ts, id);
    db.prepare("INSERT INTO PhieuKho (MaMon, Loai, SoLuong, TonTruoc, TonSau, LyDo, MaNV, MaDon, NgayTao) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, loai, newQty - before, before, newQty, reason || null, nvId, maDon, ts);
    return before;
  }

  const createOrder = db.transaction((info, lines, user) => {
    const ts = nowIso();
    let khId, dang = 0;
    if (user) {
      khId = user.id; dang = 1;
      db.prepare("UPDATE KhachHang SET DiaChi = ? WHERE MaKH = ? AND (DiaChi IS NULL OR DiaChi = '')").run(info.address, khId);
    } else {
      const k = db.prepare("SELECT MaKH FROM KhachHang WHERE SoDienThoai = ?").get(info.phone);
      khId = k ? k.MaKH : Number(db.prepare("INSERT INTO KhachHang (HoTen, SoDienThoai, DiaChi) VALUES (?, ?, ?)").run(info.name, info.phone, info.address).lastInsertRowid);
    }
    const maDon = Number(db.prepare(`INSERT INTO DonHang (MaKH, DatKhiDangNhap, TenNguoiNhan, SoDienThoai, DiaChi, GhiChu, TongTien, NgayTao, NgayCapNhat)
                                     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`).run(khId, dang, info.name, info.phone, info.address, info.note || null, ts, ts).lastInsertRowid);
    let total = 0;
    for (const [id, qty] of lines) {
      const p = db.prepare("SELECT MaMon, TenMon, Gia, DonVi, TonKho, HienThi FROM MonAn WHERE MaMon = ?").get(id);
      if (!p || !p.HienThi) fail(400, "Món trong giỏ không hợp lệ");
      // Trừ kho trong 1 câu lệnh có điều kiện: 2 khách mua cùng lúc cũng không bán vượt tồn kho
      const up = db.prepare("UPDATE MonAn SET TonKho = TonKho - ?, NgayCapNhat = ? WHERE MaMon = ? AND TonKho >= ?").run(qty, ts, id, qty);
      if (up.changes !== 1) fail(409, p.TonKho > 0 ? `${p.TenMon} chỉ còn ${p.TonKho} sản phẩm` : `${p.TenMon} đã hết hàng`);
      db.prepare("INSERT INTO PhieuKho (MaMon, Loai, SoLuong, TonTruoc, TonSau, LyDo, MaDon, NgayTao) VALUES (?, 'ban', ?, ?, ?, ?, ?, ?)")
        .run(id, -qty, p.TonKho, p.TonKho - qty, `Đơn #${maDon}`, maDon, ts);
      db.prepare("INSERT INTO ChiTietDonHang (MaDon, MaMon, TenMon, DonVi, DonGia, SoLuong, ThanhTien) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(maDon, id, p.TenMon, p.DonVi, p.Gia, qty, p.Gia * qty);
      total += p.Gia * qty;
    }
    db.prepare("UPDATE DonHang SET TongTien = ? WHERE MaDon = ?").run(total, maDon);
    db.prepare("INSERT INTO LichSuDonHang (MaDon, TrangThaiCu, TrangThaiMoi, GhiChu, ThoiGian) VALUES (?, NULL, 'moi', 'Khách đặt hàng', ?)").run(maDon, ts);
    return { orderId: maDon, total };
  });

  app.post("/api/orders", withUser, handler(async (req, res) => {
    const x = body(req);
    const c = x.customer && typeof x.customer === "object" ? x.customer : {};
    const name = S(c.name, 100), phone = normPhone(c.phone), address = S(c.address, 300), note = S(c.note, 300);
    if (!name || !S(c.phone, 30) || !address) fail(400, "Thiếu thông tin người nhận");
    if (!isPhone(phone)) fail(400, "Số điện thoại không hợp lệ");
    const raw = Array.isArray(x.items) ? x.items : [];
    if (!raw.length) fail(400, "Giỏ hàng trống");
    if (raw.length > 100) fail(400, "Giỏ hàng có quá nhiều món");
    const merged = new Map();
    for (const it of raw) {
      const id = toInt(it && it.id), qty = toInt(it && it.qty);
      if (!(id > 0) || !(qty > 0) || qty > 9999) fail(400, "Món trong giỏ không hợp lệ");
      merged.set(id, (merged.get(id) || 0) + qty);
    }
    const user = req.user && req.user.type === "khachhang" ? req.user : null;
    res.json(createOrder({ name, phone, address, note }, [...merged], user));
  }));

  const linesOf = db.prepare("SELECT MaMon AS id, TenMon AS name, DonVi AS unit, DonGia AS price, SoLuong AS qty, ThanhTien AS sum FROM ChiTietDonHang WHERE MaDon = ? ORDER BY MaCT");

  app.get("/api/me/orders", needCustomer, handler(async (req, res) => {
    const rows = db.prepare("SELECT MaDon, TongTien, TrangThai, LyDoHuy, NgayTao FROM DonHang WHERE MaKH = ? AND DatKhiDangNhap = 1 ORDER BY MaDon DESC LIMIT 50").all(req.user.id);
    res.json(rows.map((o) => ({ id: o.MaDon, total: o.TongTien, status: o.TrangThai, cancelReason: o.LyDoHuy, createdAt: o.NgayTao, items: linesOf.all(o.MaDon) })));
  }));

  /* ================= Quản lý: tổng quan ================= */
  app.get("/api/admin/summary", needStaff, handler(async (req, res) => {
    const inv = db.prepare(`SELECT COUNT(*) AS soMon, COALESCE(SUM(TonKho), 0) AS tongTon, COALESCE(SUM(GiaTriTon), 0) AS giaTriTon,
                                   COALESCE(SUM(TrangThaiKho = 'sap_het'), 0) AS sapHet, COALESCE(SUM(TrangThaiKho = 'het_hang'), 0) AS hetHang FROM V_TonKho`).get();
    const n = (sql, ...p) => db.prepare(sql).get(...p).n;
    const d = new Date();
    const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).toISOString();
    res.json({
      ...inv,
      donMoi: n("SELECT COUNT(*) AS n FROM DonHang WHERE TrangThai = 'moi'"),
      donDangXuLy: n("SELECT COUNT(*) AS n FROM DonHang WHERE TrangThai IN ('dang_chuan_bi', 'dang_giao')"),
      tongKhach: n("SELECT COUNT(*) AS n FROM KhachHang"),
      khachMoiThang: n("SELECT COUNT(*) AS n FROM KhachHang WHERE NgayTao >= ?", monthStart),
      khachMuaLai: n("SELECT COUNT(*) AS n FROM V_ThongKeKhachHang WHERE SoDon >= 2"),
    });
  }));

  /* ================= Quản lý: kho và kiểm kê ================= */
  app.get("/api/admin/inventory", needStaff, handler(async (req, res) => {
    const rows = db.prepare("SELECT * FROM V_TonKho ORDER BY MaMon").all();
    res.json(rows.map((r) => ({
      id: r.MaMon, name: r.TenMon, group: r.NhomMon, unit: r.DonVi, price: r.Gia, stock: r.TonKho || 0,
      threshold: r.NguongSapHet, visible: !!r.HienThi, status: r.TrangThaiKho, value: r.GiaTriTon || 0, gift: !!r.HopLamQua, image: r.HinhAnh,
    })));
  }));

  const receive = db.transaction((id, qty, note, nv) => {
    const ts = nowIso();
    const cur = db.prepare("SELECT TonKho FROM MonAn WHERE MaMon = ?").get(id);
    if (!cur) fail(404, "Không tìm thấy món");
    setStock(id, (cur.TonKho || 0) + qty, "nhap", note || "Nhập hàng", nv, ts);
    return (cur.TonKho || 0) + qty;
  });
  app.post("/api/admin/inventory/receive", needStaff, handler(async (req, res) => {
    const x = body(req);
    const id = toInt(x.id), qty = toInt(x.qty);
    if (!(id > 0)) fail(400, "Chọn món cần nhập");
    if (!(qty > 0) || qty > 1000000) fail(400, "Số lượng nhập phải là số nguyên lớn hơn 0");
    res.json({ stock: receive(id, qty, S(x.note, 200), req.user.id) });
  }));

  const audit = db.transaction((nv, note, entries) => {
    const ts = nowIso();
    const kk = Number(db.prepare("INSERT INTO KiemKe (MaNV, GhiChu, NgayTao) VALUES (?, ?, ?)").run(nv, note || null, ts).lastInsertRowid);
    let lech = 0;
    for (const [id, actual] of entries) {
      const m = db.prepare("SELECT MaMon, TenMon, TonKho FROM MonAn WHERE MaMon = ?").get(id);
      if (!m) fail(404, `Không tìm thấy món #${id}`);
      const book = m.TonKho || 0, diff = actual - book;
      if (diff !== 0) { lech++; setStock(id, actual, "kiem_ke", `Kiểm kê #${kk}` + (note ? `: ${note}` : ""), nv, ts); }
      db.prepare("INSERT INTO ChiTietKiemKe (MaKiemKe, MaMon, TenMon, SoSach, SoThucTe, ChenhLech) VALUES (?, ?, ?, ?, ?, ?)").run(kk, id, m.TenMon, book, actual, diff);
    }
    db.prepare("UPDATE KiemKe SET SoMonKiem = ?, SoMonLech = ? WHERE MaKiemKe = ?").run(entries.length, lech, kk);
    return { id: kk, soMon: entries.length, soLech: lech };
  });
  app.post("/api/admin/inventory/audit", needStaff, handler(async (req, res) => {
    const x = body(req);
    const raw = Array.isArray(x.items) ? x.items : [];
    if (!raw.length) fail(400, "Chưa có món nào được kiểm đếm");
    if (raw.length > 2000) fail(400, "Quá nhiều món trong một lần kiểm kê");
    const entries = new Map();
    for (const it of raw) {
      const id = toInt(it && it.id), actual = toInt(it && it.actual);
      if (!(id > 0) || !(actual >= 0) || actual > 1000000) fail(400, "Số thực tế phải là số nguyên từ 0 trở lên");
      entries.set(id, actual);
    }
    res.json(audit(req.user.id, S(x.note, 300), [...entries]));
  }));

  app.get("/api/admin/inventory/log", needStaff, handler(async (req, res) => {
    const limit = Math.min(Math.max(toInt(req.query.limit) || 100, 1), 500);
    const maMon = toInt(req.query.maMon);
    const rows = db.prepare(`SELECT p.MaPhieu, p.MaMon, m.TenMon, p.Loai, p.SoLuong, p.TonTruoc, p.TonSau, p.LyDo, p.MaDon, p.NgayTao, n.HoTen AS NhanVien
                             FROM PhieuKho p LEFT JOIN MonAn m ON m.MaMon = p.MaMon LEFT JOIN NhanVien n ON n.MaNV = p.MaNV
                             ${maMon > 0 ? "WHERE p.MaMon = ?" : ""} ORDER BY p.MaPhieu DESC LIMIT ?`).all(...(maMon > 0 ? [maMon, limit] : [limit]));
    res.json(rows.map((r) => ({ id: r.MaPhieu, dishId: r.MaMon, dish: r.TenMon || `Món #${r.MaMon} (đã xóa)`, type: r.Loai, qty: r.SoLuong, before: r.TonTruoc, after: r.TonSau, reason: r.LyDo, orderId: r.MaDon, at: r.NgayTao, staff: r.NhanVien })));
  }));

  app.get("/api/admin/inventory/audits", needStaff, handler(async (req, res) => {
    const rows = db.prepare("SELECT k.*, n.HoTen AS NhanVien FROM KiemKe k LEFT JOIN NhanVien n ON n.MaNV = k.MaNV ORDER BY k.MaKiemKe DESC LIMIT 50").all();
    res.json(rows.map((r) => ({ id: r.MaKiemKe, at: r.NgayTao, staff: r.NhanVien, note: r.GhiChu, counted: r.SoMonKiem, diff: r.SoMonLech })));
  }));
  app.get("/api/admin/inventory/audits/:id", needStaff, handler(async (req, res) => {
    const rows = db.prepare("SELECT MaMon, TenMon, SoSach, SoThucTe, ChenhLech FROM ChiTietKiemKe WHERE MaKiemKe = ? ORDER BY ABS(ChenhLech) DESC, MaCT").all(toInt(req.params.id));
    res.json(rows.map((r) => ({ id: r.MaMon, name: r.TenMon, book: r.SoSach, actual: r.SoThucTe, diff: r.ChenhLech })));
  }));

  /* ================= Quản lý: món ăn ================= */
  const dishOut = (r) => ({
    id: r.MaMon, name: r.TenMon, group: r.NhomMon, price: r.Gia, unit: r.DonVi, desc: r.MoTa, flavor: r.HuongVi, origin: r.XuatXu,
    usage: r.CachDung, storage: r.BaoQuan, shelfLife: r.HanDung === null || r.HanDung === "" ? "" : String(Math.round(Number(r.HanDung)) || r.HanDung),
    allergy: r.LuuYDiUng, gift: !!r.HopLamQua, stock: r.TonKho || 0, image: r.HinhAnh, visible: !!r.HienThi, threshold: r.NguongSapHet, updatedAt: r.NgayCapNhat,
  });

  function cleanDish(x) {
    const name = S(x.name, 200);
    if (name.length < 2) fail(400, "Tên món cần ít nhất 2 ký tự");
    const group = S(x.group, 60);
    if (!group) fail(400, "Chọn hoặc nhập nhóm món");
    const price = Number(x.price);
    if (x.price === "" || x.price == null || !Number.isFinite(price) || price < 0 || price > 1e9) fail(400, "Giá bán không hợp lệ");
    const stock = toInt(x.stock === "" || x.stock == null ? 0 : x.stock);
    if (!(stock >= 0) || stock > 1e6) fail(400, "Tồn kho phải là số nguyên từ 0 trở lên");
    const threshold = toInt(x.threshold === "" || x.threshold == null ? 15 : x.threshold);
    if (!(threshold >= 0) || threshold > 1e6) fail(400, "Ngưỡng báo sắp hết không hợp lệ");
    let shelf = null;
    if (x.shelfLife !== "" && x.shelfLife != null) {
      shelf = Number(x.shelfLife);
      if (!Number.isFinite(shelf) || shelf < 0 || shelf > 3650) fail(400, "Hạn dùng là số ngày từ 0 đến 3650");
      shelf = String(Math.round(shelf));
    }
    const image = S(x.image, 300);
    if (image && !/^(https?:\/\/|\/|images\/)[^\s<>"']+$/.test(image)) fail(400, "Đường dẫn ảnh không hợp lệ");
    const opt = (v, max) => S(v, max) || null;
    return {
      name, group, price: Math.round(price), stock, threshold, shelf, image: image || null,
      unit: opt(x.unit, 60), desc: opt(x.desc, 1000), flavor: opt(x.flavor, 300), origin: opt(x.origin, 200),
      usage: opt(x.usage, 500), storage: opt(x.storage, 500), allergy: opt(x.allergy, 300),
      gift: x.gift ? 1 : 0, visible: x.visible === false || x.visible === 0 ? 0 : 1,
    };
  }

  app.get("/api/admin/dishes", needStaff, handler(async (req, res) => {
    res.json(db.prepare("SELECT * FROM MonAn ORDER BY MaMon").all().map(dishOut));
  }));
  app.get("/api/admin/dishes/:id", needStaff, handler(async (req, res) => {
    const r = db.prepare("SELECT * FROM MonAn WHERE MaMon = ?").get(toInt(req.params.id));
    if (!r) fail(404, "Không tìm thấy món");
    res.json(dishOut(r));
  }));

  const createDish = db.transaction((d, nv) => {
    const ts = nowIso();
    const id = Number(db.prepare(`INSERT INTO MonAn (TenMon, NhomMon, Gia, DonVi, MoTa, HuongVi, XuatXu, CachDung, BaoQuan, HanDung, LuuYDiUng, HopLamQua, TonKho, HinhAnh, HienThi, NguongSapHet, NgayCapNhat)
                                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`)
      .run(d.name, d.group, d.price, d.unit, d.desc, d.flavor, d.origin, d.usage, d.storage, d.shelf, d.allergy, d.gift, d.image, d.visible, d.threshold, ts).lastInsertRowid);
    if (d.stock > 0) setStock(id, d.stock, "nhap", "Nhập khi tạo món", nv, ts);
    return id;
  });
  app.post("/api/admin/dishes", needStaff, handler(async (req, res) => {
    res.json({ id: createDish(cleanDish(body(req)), req.user.id) });
  }));

  const updateDish = db.transaction((id, d, nv) => {
    const ts = nowIso();
    const cur = db.prepare("SELECT TonKho FROM MonAn WHERE MaMon = ?").get(id);
    if (!cur) fail(404, "Không tìm thấy món");
    db.prepare(`UPDATE MonAn SET TenMon = ?, NhomMon = ?, Gia = ?, DonVi = ?, MoTa = ?, HuongVi = ?, XuatXu = ?, CachDung = ?, BaoQuan = ?, HanDung = ?,
                LuuYDiUng = ?, HopLamQua = ?, HinhAnh = ?, HienThi = ?, NguongSapHet = ?, NgayCapNhat = ? WHERE MaMon = ?`)
      .run(d.name, d.group, d.price, d.unit, d.desc, d.flavor, d.origin, d.usage, d.storage, d.shelf, d.allergy, d.gift, d.image, d.visible, d.threshold, ts, id);
    if (d.stock !== (cur.TonKho || 0)) setStock(id, d.stock, "dieu_chinh", "Sửa tồn kho trong form món", nv, ts);
  });
  app.put("/api/admin/dishes/:id", needStaff, handler(async (req, res) => {
    updateDish(toInt(req.params.id), cleanDish(body(req)), req.user.id);
    res.json({ ok: true });
  }));

  app.put("/api/admin/dishes/:id/visibility", needStaff, handler(async (req, res) => {
    const r = db.prepare("UPDATE MonAn SET HienThi = ?, NgayCapNhat = ? WHERE MaMon = ?").run(body(req).visible ? 1 : 0, nowIso(), toInt(req.params.id));
    if (!r.changes) fail(404, "Không tìm thấy món");
    res.json({ ok: true });
  }));

  app.delete("/api/admin/dishes/:id", needManager, handler(async (req, res) => {
    const id = toInt(req.params.id);
    if (db.prepare("SELECT 1 FROM ChiTietDonHang WHERE MaMon = ? LIMIT 1").get(id)) {
      fail(409, "Món này đã có trong đơn hàng nên không thể xóa. Hãy tắt hiển thị để ngừng bán.");
    }
    const r = db.prepare("DELETE FROM MonAn WHERE MaMon = ?").run(id);
    if (!r.changes) fail(404, "Không tìm thấy món");
    res.json({ ok: true });
  }));

  // Tải ảnh lên: nhận data URL (base64), kiểm tra loại file bằng nội dung thật, lưu vào thư mục images/
  app.post("/api/admin/upload-image", needStaff, handler(async (req, res) => {
    const s = String(body(req).dataUrl || "");
    if (s.length > 3_000_000) fail(413, "Ảnh quá lớn (tối đa 2MB)");
    const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(s);
    if (!m) fail(400, "Chỉ nhận ảnh JPG, PNG hoặc WebP");
    const buf = Buffer.from(m[1], "base64");
    if (buf.length > 2 * 1024 * 1024) fail(413, "Ảnh quá lớn (tối đa 2MB)");
    let ext = null;
    if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ext = ".jpg";
    else if (buf.length > 12 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ext = ".png";
    else if (buf.length > 12 && buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP") ext = ".webp";
    if (!ext) fail(400, "File không phải ảnh hợp lệ");
    const name = crypto.randomBytes(8).toString("hex") + ext;
    fs.writeFileSync(path.join(imagesDir, name), buf);
    res.json({ url: "/images/" + name });
  }));

  /* ================= Quản lý: đơn đặt hàng ================= */
  app.get("/api/admin/orders", needStaff, handler(async (req, res) => {
    const status = S(req.query.status, 20), q = S(req.query.q, 100).replace(/^#/, "");
    const where = [], params = [];
    if (ORDER_STATUS.includes(status)) { where.push("d.TrangThai = ?"); params.push(status); }
    if (q) { where.push("(CAST(d.MaDon AS TEXT) LIKE ? ESCAPE '\\' OR d.TenNguoiNhan LIKE ? ESCAPE '\\' OR d.SoDienThoai LIKE ? ESCAPE '\\')"); params.push(like(q), like(q), like(q)); }
    const rows = db.prepare(`SELECT d.MaDon, d.TenNguoiNhan, d.SoDienThoai, d.TongTien, d.TrangThai, d.NgayTao,
                                    (SELECT COUNT(*) FROM ChiTietDonHang c WHERE c.MaDon = d.MaDon) AS SoMon
                             FROM DonHang d ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY d.MaDon DESC LIMIT 300`).all(...params);
    const counts = { all: 0 };
    ORDER_STATUS.forEach((s) => (counts[s] = 0));
    for (const r of db.prepare("SELECT TrangThai, COUNT(*) AS n FROM DonHang GROUP BY TrangThai").all()) { counts[r.TrangThai] = r.n; counts.all += r.n; }
    res.json({ counts, orders: rows.map((r) => ({ id: r.MaDon, name: r.TenNguoiNhan, phone: r.SoDienThoai, total: r.TongTien, status: r.TrangThai, itemCount: r.SoMon, createdAt: r.NgayTao })) });
  }));

  app.get("/api/admin/orders/:id", needStaff, handler(async (req, res) => {
    const id = toInt(req.params.id);
    const o = db.prepare("SELECT * FROM DonHang WHERE MaDon = ?").get(id);
    if (!o) fail(404, "Không tìm thấy đơn hàng");
    const history = db.prepare(`SELECT h.TrangThaiCu, h.TrangThaiMoi, h.GhiChu, h.ThoiGian, n.HoTen FROM LichSuDonHang h LEFT JOIN NhanVien n ON n.MaNV = h.MaNV
                                WHERE h.MaDon = ? ORDER BY h.MaLS`).all(id);
    const staff = o.MaNVXuLy ? db.prepare("SELECT HoTen FROM NhanVien WHERE MaNV = ?").get(o.MaNVXuLy) : null;
    res.json({
      id: o.MaDon, customerId: o.MaKH, name: o.TenNguoiNhan, phone: o.SoDienThoai, address: o.DiaChi, note: o.GhiChu, total: o.TongTien,
      status: o.TrangThai, cancelReason: o.LyDoHuy, createdAt: o.NgayTao, updatedAt: o.NgayCapNhat, handledBy: staff ? staff.HoTen : null,
      items: linesOf.all(id), next: NEXT_STATUS[o.TrangThai] || [],
      history: history.map((h) => ({ from: h.TrangThaiCu, to: h.TrangThaiMoi, note: h.GhiChu, at: h.ThoiGian, staff: h.HoTen })),
    });
  }));

  const changeStatus = db.transaction((id, to, reason, nv) => {
    const o = db.prepare("SELECT TrangThai FROM DonHang WHERE MaDon = ?").get(id);
    if (!o) fail(404, "Không tìm thấy đơn hàng");
    if (!(NEXT_STATUS[o.TrangThai] || []).includes(to)) fail(409, "Không thể chuyển trạng thái đơn này. Hãy tải lại danh sách đơn.");
    const ts = nowIso();
    if (to === "da_huy") {
      // Hoàn lại đúng số lượng đã trừ kho khi đặt (đơn nhập từ orders.json chưa từng trừ kho nên không hoàn)
      for (const l of db.prepare("SELECT MaMon, SoLuong FROM ChiTietDonHang WHERE MaDon = ?").all(id)) {
        const sold = db.prepare("SELECT COALESCE(SUM(-SoLuong), 0) AS q FROM PhieuKho WHERE MaDon = ? AND MaMon = ? AND Loai = 'ban'").get(id, l.MaMon).q;
        const back = Math.min(sold, l.SoLuong);
        const m = db.prepare("SELECT TonKho FROM MonAn WHERE MaMon = ?").get(l.MaMon);
        if (back > 0 && m) setStock(l.MaMon, (m.TonKho || 0) + back, "huy_don", `Hủy đơn #${id}`, nv, ts, id);
      }
    }
    db.prepare("UPDATE DonHang SET TrangThai = ?, LyDoHuy = ?, MaNVXuLy = ?, NgayCapNhat = ? WHERE MaDon = ?").run(to, to === "da_huy" ? (reason || null) : null, nv, ts, id);
    db.prepare("INSERT INTO LichSuDonHang (MaDon, TrangThaiCu, TrangThaiMoi, MaNV, GhiChu, ThoiGian) VALUES (?, ?, ?, ?, ?, ?)").run(id, o.TrangThai, to, nv, reason || null, ts);
  });
  app.patch("/api/admin/orders/:id/status", needStaff, handler(async (req, res) => {
    const x = body(req);
    if (!ORDER_STATUS.includes(x.status)) fail(400, "Trạng thái không hợp lệ");
    changeStatus(toInt(req.params.id), x.status, S(x.note, 200), req.user.id);
    res.json({ ok: true });
  }));

  /* ================= Quản lý: khách hàng ================= */
  const tierOf = (c) => (c.SoDon >= LOYAL_ORDERS || c.TongChiTieu >= LOYAL_SPEND ? "than_thiet" : c.SoDon >= 2 ? "quen" : "moi");
  const custOut = (c) => ({
    id: c.MaKH, name: c.HoTen, phone: c.SoDienThoai, email: c.Email, address: c.DiaChi, note: c.GhiChu, createdAt: c.NgayTao,
    hasAccount: !!c.CoTaiKhoan, orderCount: c.SoDon, totalSpent: c.TongChiTieu, lastOrderAt: c.DonGanNhat, tier: tierOf(c),
  });

  app.get("/api/admin/customers", needStaff, handler(async (req, res) => {
    const q = S(req.query.q, 100);
    const rows = q
      ? db.prepare("SELECT * FROM V_ThongKeKhachHang WHERE HoTen LIKE ? ESCAPE '\\' OR SoDienThoai LIKE ? ESCAPE '\\' OR Email LIKE ? ESCAPE '\\' ORDER BY COALESCE(DonGanNhat, NgayTao) DESC LIMIT 300").all(like(q), like(q), like(q))
      : db.prepare("SELECT * FROM V_ThongKeKhachHang ORDER BY COALESCE(DonGanNhat, NgayTao) DESC LIMIT 300").all();
    res.json(rows.map(custOut));
  }));

  app.get("/api/admin/customers/:id", needStaff, handler(async (req, res) => {
    const id = toInt(req.params.id);
    const c = db.prepare("SELECT * FROM V_ThongKeKhachHang WHERE MaKH = ?").get(id);
    if (!c) fail(404, "Không tìm thấy khách hàng");
    const orders = db.prepare("SELECT MaDon, TongTien, TrangThai, NgayTao FROM DonHang WHERE MaKH = ? ORDER BY MaDon DESC LIMIT 50").all(id);
    const groups = db.prepare(`SELECT COALESCE(m.NhomMon, 'Khác') AS nhom, SUM(c.SoLuong) AS sl FROM ChiTietDonHang c
                               JOIN DonHang d ON d.MaDon = c.MaDon LEFT JOIN MonAn m ON m.MaMon = c.MaMon
                               WHERE d.MaKH = ? AND d.TrangThai <> 'da_huy' GROUP BY nhom ORDER BY sl DESC LIMIT 3`).all(id);
    res.json({ ...custOut(c), orders: orders.map((o) => ({ id: o.MaDon, total: o.TongTien, status: o.TrangThai, createdAt: o.NgayTao })), topGroups: groups.map((g) => g.nhom) });
  }));

  app.put("/api/admin/customers/:id", needStaff, handler(async (req, res) => {
    const x = body(req), id = toInt(req.params.id);
    const name = S(x.name, 100), email = S(x.email, 120).toLowerCase();
    if (name.length < 2) fail(400, "Nhập họ và tên khách");
    if (email && !isEmail(email)) fail(400, "Email không hợp lệ");
    if (email && db.prepare("SELECT 1 FROM KhachHang WHERE Email = ? AND MaKH <> ?").get(email, id)) fail(409, "Email này đã được dùng cho khách khác");
    const r = db.prepare("UPDATE KhachHang SET HoTen = ?, Email = ?, DiaChi = ?, GhiChu = ? WHERE MaKH = ?")
      .run(name, email || null, S(x.address, 300) || null, S(x.note, 1000) || null, id);
    if (!r.changes) fail(404, "Không tìm thấy khách hàng");
    res.json({ ok: true });
  }));

  /* ================= Quản lý: tài khoản nhân viên (chỉ quản lý) ================= */
  const staffOut = (s) => ({ id: s.MaNV, username: s.TenDangNhap, name: s.HoTen, phone: s.SoDienThoai, role: s.VaiTro, active: !!s.HoatDong, createdAt: s.NgayTao, lastLoginAt: s.DangNhapCuoi });
  const activeManagersExcept = (id) => db.prepare("SELECT COUNT(*) AS n FROM NhanVien WHERE VaiTro = 'quanly' AND HoatDong = 1 AND MaNV <> ?").get(id).n;

  app.get("/api/admin/staff", needManager, handler(async (req, res) => {
    res.json(db.prepare("SELECT MaNV, TenDangNhap, HoTen, SoDienThoai, VaiTro, HoatDong, NgayTao, DangNhapCuoi FROM NhanVien ORDER BY MaNV").all().map(staffOut));
  }));

  app.post("/api/admin/staff", needManager, handler(async (req, res) => {
    const x = body(req);
    const username = S(x.username, 30), name = S(x.name, 100), phone = S(x.phone, 20);
    if (!/^[A-Za-z0-9._-]{3,30}$/.test(username)) fail(400, "Tên đăng nhập gồm 3-30 ký tự: chữ không dấu, số, dấu chấm, gạch dưới, gạch ngang");
    if (name.length < 2) fail(400, "Nhập họ và tên nhân viên");
    const role = x.role === "quanly" ? "quanly" : "nhanvien";
    const given = String(x.password ?? "");
    if (given && given.length < 8) fail(400, "Mật khẩu cần từ 8 ký tự");
    if (db.prepare("SELECT 1 FROM NhanVien WHERE TenDangNhap = ?").get(username)) fail(409, "Tên đăng nhập này đã có người dùng");
    const password = given || randomPassword(10);
    const id = Number(db.prepare("INSERT INTO NhanVien (TenDangNhap, MatKhauHash, HoTen, VaiTro, SoDienThoai) VALUES (?, ?, ?, ?, ?)").run(username, hashPassword(password), name, role, phone || null).lastInsertRowid);
    res.json({ id, password: given ? undefined : password });
  }));

  app.put("/api/admin/staff/:id", needManager, handler(async (req, res) => {
    const x = body(req), id = toInt(req.params.id);
    const cur = db.prepare("SELECT * FROM NhanVien WHERE MaNV = ?").get(id);
    if (!cur) fail(404, "Không tìm thấy nhân viên");
    const name = S(x.name, 100), phone = S(x.phone, 20);
    const role = x.role === "quanly" ? "quanly" : "nhanvien", active = x.active ? 1 : 0;
    if (name.length < 2) fail(400, "Nhập họ và tên nhân viên");
    if (id === req.user.id && (role !== cur.VaiTro || !active)) fail(400, "Bạn không thể tự khóa hoặc hạ quyền tài khoản của chính mình");
    if (cur.VaiTro === "quanly" && (role !== "quanly" || !active) && activeManagersExcept(id) < 1) fail(400, "Phải còn ít nhất một quản lý đang hoạt động");
    db.prepare("UPDATE NhanVien SET HoTen = ?, SoDienThoai = ?, VaiTro = ?, HoatDong = ? WHERE MaNV = ?").run(name, phone || null, role, active, id);
    if (!active) db.prepare("DELETE FROM PhienDangNhap WHERE LoaiTK = 'nhanvien' AND MaTK = ?").run(id);
    res.json({ ok: true });
  }));

  app.post("/api/admin/staff/:id/reset-password", needManager, handler(async (req, res) => {
    const id = toInt(req.params.id), given = String(body(req).password ?? "");
    if (!db.prepare("SELECT 1 FROM NhanVien WHERE MaNV = ?").get(id)) fail(404, "Không tìm thấy nhân viên");
    if (given && given.length < 8) fail(400, "Mật khẩu cần từ 8 ký tự");
    const password = given || randomPassword(10);
    db.prepare("UPDATE NhanVien SET MatKhauHash = ? WHERE MaNV = ?").run(hashPassword(password), id);
    db.prepare("DELETE FROM PhienDangNhap WHERE LoaiTK = 'nhanvien' AND MaTK = ?").run(id);
    res.json({ password: given ? undefined : password });
  }));

  /* ================= Quản lý: cập nhật dữ liệu cho chatbot ================= */
  let reindexing = false;
  app.post("/api/admin/chatbot/reindex", needManager, handler(async (req, res) => {
    if (!options.onReindex) fail(501, "Máy chủ chưa hỗ trợ cập nhật chatbot");
    if (reindexing) fail(409, "Chatbot đang được cập nhật, chờ một lát");
    reindexing = true;
    try {
      res.json({ count: await options.onReindex() });
    } catch (e) {
      console.error(e.message);
      fail(502, "Chưa cập nhật được chatbot. Hãy kiểm tra Ollama đã chạy chưa.");
    } finally { reindexing = false; }
  }));
}

module.exports = { registerApi };
