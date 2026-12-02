// Mở shop.db (SQLite) và tạo đủ các bảng cho cửa hàng. Chạy an toàn nhiều lần: bảng nào có rồi thì giữ nguyên dữ liệu.
//
// Sơ đồ (tên cột giữ phong cách của bảng MonAn sẵn có):
//
//   MonAn ──────────────┐ (bảng cũ, thêm 3 cột: HienThi, NguongSapHet, NgayCapNhat)
//   NhanVien            │            PhienDangNhap  (token đăng nhập của nhân viên và khách)
//   KhachHang ─┐        │
//              └── DonHang ── ChiTietDonHang   (chụp lại tên, giá tại lúc đặt)
//                     └─────── LichSuDonHang    (ai đổi trạng thái, lúc nào)
//   PhieuKho  (sổ cái kho: mỗi lần nhập, bán, hủy đơn, kiểm kê, chỉnh tay đều có 1 dòng)
//   KiemKe ── ChiTietKiemKe
//   CauHinh   (khóa/giá trị lưu cấu hình nhỏ)
//   V_TonKho, V_ThongKeKhachHang  (view để truy vấn nhanh)
//
// Lưu ý: ChiTietDonHang.MaMon và PhieuKho.MaMon cố ý KHÔNG đặt khóa ngoại tới MonAn,
// vì migrate.js có lệnh DROP TABLE MonAn mỗi lần chạy; lịch sử đơn và kho vẫn phải còn nguyên.
require("dotenv").config();
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const { hashPassword, randomPassword } = require("./security");

const DB_FILE = process.env.DB_FILE || path.join(__dirname, "shop.db");
const db = new Database(DB_FILE);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const nowIso = () => new Date().toISOString();

// Số điện thoại: bỏ khoảng trắng, dấu chấm, gạch; +84 hoặc 84 đổi thành 0
function normPhone(v) {
  let p = String(v || "").replace(/[\s.\-()]/g, "");
  if (p.startsWith("+84")) p = "0" + p.slice(3);
  else if (/^84\d{9,10}$/.test(p)) p = "0" + p.slice(2);
  return p;
}
const isPhone = (p) => /^0\d{9,10}$/.test(p);

db.exec(`
  CREATE TABLE IF NOT EXISTS MonAn (
    MaMon     INTEGER PRIMARY KEY,
    TenMon    TEXT NOT NULL,
    NhomMon   TEXT,
    Gia       REAL NOT NULL DEFAULT 0,
    DonVi     TEXT,
    MoTa      TEXT,
    HuongVi   TEXT,
    XuatXu    TEXT,
    CachDung  TEXT,
    BaoQuan   TEXT,
    HanDung   TEXT,
    LuuYDiUng TEXT,
    HopLamQua INTEGER DEFAULT 0,
    TonKho    INTEGER DEFAULT 0,
    HinhAnh   TEXT
  );
`);

// Thêm cột mới cho MonAn nếu chưa có (migrate.js tạo lại bảng không có các cột này -> mỗi lần server chạy sẽ tự thêm lại)
const monCols = new Set(db.prepare("PRAGMA table_info(MonAn)").all().map((c) => c.name));
const addCol = (name, ddl) => { if (!monCols.has(name)) db.exec(`ALTER TABLE MonAn ADD COLUMN ${name} ${ddl}`); };
addCol("HienThi", "INTEGER NOT NULL DEFAULT 1");      // 1 = hiện trên cửa hàng, 0 = ẩn (tạm ngưng bán)
addCol("NguongSapHet", "INTEGER NOT NULL DEFAULT 15"); // tồn kho từ mức này trở xuống thì báo "sắp hết"
addCol("NgayCapNhat", "TEXT");

db.exec(`
  CREATE TABLE IF NOT EXISTS NhanVien (
    MaNV         INTEGER PRIMARY KEY AUTOINCREMENT,
    TenDangNhap  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    MatKhauHash  TEXT NOT NULL,
    HoTen        TEXT NOT NULL,
    VaiTro       TEXT NOT NULL DEFAULT 'nhanvien' CHECK (VaiTro IN ('quanly','nhanvien')),
    SoDienThoai  TEXT,
    HoatDong     INTEGER NOT NULL DEFAULT 1 CHECK (HoatDong IN (0,1)),
    NgayTao      TEXT NOT NULL DEFAULT (${NOW}),
    DangNhapCuoi TEXT
  );

  CREATE TABLE IF NOT EXISTS KhachHang (
    MaKH         INTEGER PRIMARY KEY AUTOINCREMENT,
    HoTen        TEXT NOT NULL,
    SoDienThoai  TEXT NOT NULL UNIQUE,
    Email        TEXT COLLATE NOCASE,
    DiaChi       TEXT,
    GhiChu       TEXT,               -- ghi chú nội bộ của cửa hàng, khách không thấy
    MatKhauHash  TEXT,               -- NULL = khách đặt hàng không tạo tài khoản
    NgayTao      TEXT NOT NULL DEFAULT (${NOW}),
    DangNhapCuoi TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_khachhang_email ON KhachHang(Email) WHERE Email IS NOT NULL AND Email <> '';

  CREATE TABLE IF NOT EXISTS PhienDangNhap (
    MaToken TEXT PRIMARY KEY,        -- SHA-256 của token
    LoaiTK  TEXT NOT NULL CHECK (LoaiTK IN ('nhanvien','khachhang')),
    MaTK    INTEGER NOT NULL,
    NgayTao TEXT NOT NULL DEFAULT (${NOW}),
    HetHan  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_phien_taikhoan ON PhienDangNhap(LoaiTK, MaTK);

  CREATE TABLE IF NOT EXISTS DonHang (
    MaDon          INTEGER PRIMARY KEY AUTOINCREMENT,
    MaKH           INTEGER REFERENCES KhachHang(MaKH) ON DELETE SET NULL,
    DatKhiDangNhap INTEGER NOT NULL DEFAULT 0,   -- 1 = khách đặt lúc đã đăng nhập (chỉ những đơn này hiện trong "Đơn của tôi")
    TenNguoiNhan   TEXT NOT NULL,
    SoDienThoai    TEXT NOT NULL,
    DiaChi         TEXT NOT NULL,
    GhiChu         TEXT,
    TongTien       REAL NOT NULL DEFAULT 0,
    PhiVanChuyen   REAL NOT NULL DEFAULT 0,
    TrangThai      TEXT NOT NULL DEFAULT 'moi'
                   CHECK (TrangThai IN ('moi','dang_chuan_bi','dang_giao','hoan_tat','da_huy')),
    LyDoHuy        TEXT,
    MaNVXuLy       INTEGER REFERENCES NhanVien(MaNV) ON DELETE SET NULL,
    NgayTao        TEXT NOT NULL DEFAULT (${NOW}),
    NgayCapNhat    TEXT NOT NULL DEFAULT (${NOW})
  );
  CREATE INDEX IF NOT EXISTS ix_donhang_trangthai ON DonHang(TrangThai);
  CREATE INDEX IF NOT EXISTS ix_donhang_khach ON DonHang(MaKH);
  CREATE INDEX IF NOT EXISTS ix_donhang_ngay ON DonHang(NgayTao);

  CREATE TABLE IF NOT EXISTS ChiTietDonHang (
    MaCT      INTEGER PRIMARY KEY AUTOINCREMENT,
    MaDon     INTEGER NOT NULL REFERENCES DonHang(MaDon) ON DELETE CASCADE,
    MaMon     INTEGER NOT NULL,
    TenMon    TEXT NOT NULL,
    DonVi     TEXT,
    DonGia    REAL NOT NULL,
    SoLuong   INTEGER NOT NULL CHECK (SoLuong > 0),
    ThanhTien REAL NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_ctdh_don ON ChiTietDonHang(MaDon);
  CREATE INDEX IF NOT EXISTS ix_ctdh_mon ON ChiTietDonHang(MaMon);

  CREATE TABLE IF NOT EXISTS LichSuDonHang (
    MaLS        INTEGER PRIMARY KEY AUTOINCREMENT,
    MaDon       INTEGER NOT NULL REFERENCES DonHang(MaDon) ON DELETE CASCADE,
    TrangThaiCu TEXT,
    TrangThaiMoi TEXT NOT NULL,
    MaNV        INTEGER REFERENCES NhanVien(MaNV) ON DELETE SET NULL,
    GhiChu      TEXT,
    ThoiGian    TEXT NOT NULL DEFAULT (${NOW})
  );
  CREATE INDEX IF NOT EXISTS ix_lsdh_don ON LichSuDonHang(MaDon);

  CREATE TABLE IF NOT EXISTS PhieuKho (
    MaPhieu  INTEGER PRIMARY KEY AUTOINCREMENT,
    MaMon    INTEGER NOT NULL,
    Loai     TEXT NOT NULL CHECK (Loai IN ('nhap','ban','huy_don','kiem_ke','dieu_chinh')),
    SoLuong  INTEGER NOT NULL,               -- có dấu: nhập +, bán -, hủy đơn +, kiểm kê/chỉnh tay theo chênh lệch
    TonTruoc INTEGER NOT NULL,
    TonSau   INTEGER NOT NULL,
    LyDo     TEXT,
    MaNV     INTEGER REFERENCES NhanVien(MaNV) ON DELETE SET NULL,
    MaDon    INTEGER,
    NgayTao  TEXT NOT NULL DEFAULT (${NOW})
  );
  CREATE INDEX IF NOT EXISTS ix_phieukho_mon ON PhieuKho(MaMon, MaPhieu);
  CREATE INDEX IF NOT EXISTS ix_phieukho_ngay ON PhieuKho(NgayTao);

  CREATE TABLE IF NOT EXISTS KiemKe (
    MaKiemKe INTEGER PRIMARY KEY AUTOINCREMENT,
    MaNV     INTEGER REFERENCES NhanVien(MaNV) ON DELETE SET NULL,
    GhiChu   TEXT,
    SoMonKiem INTEGER NOT NULL DEFAULT 0,
    SoMonLech INTEGER NOT NULL DEFAULT 0,
    NgayTao  TEXT NOT NULL DEFAULT (${NOW})
  );
  CREATE TABLE IF NOT EXISTS ChiTietKiemKe (
    MaCT      INTEGER PRIMARY KEY AUTOINCREMENT,
    MaKiemKe  INTEGER NOT NULL REFERENCES KiemKe(MaKiemKe) ON DELETE CASCADE,
    MaMon     INTEGER NOT NULL,
    TenMon    TEXT NOT NULL,
    SoSach    INTEGER NOT NULL,
    SoThucTe  INTEGER NOT NULL,
    ChenhLech INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_ctkk_kk ON ChiTietKiemKe(MaKiemKe);

  CREATE TABLE IF NOT EXISTS CauHinh (
    Khoa   TEXT PRIMARY KEY,
    GiaTri TEXT
  );

  CREATE TABLE IF NOT EXISTS CuocTroChuyen (
    MaCTC       INTEGER PRIMARY KEY AUTOINCREMENT,
    MaKH        INTEGER NOT NULL REFERENCES KhachHang(MaKH) ON DELETE CASCADE,
    TieuDe      TEXT,
    NgayTao     TEXT NOT NULL DEFAULT (${NOW}),
    NgayCapNhat TEXT NOT NULL DEFAULT (${NOW})
  );
  CREATE INDEX IF NOT EXISTS ix_ctc_khach ON CuocTroChuyen(MaKH, NgayCapNhat);

  CREATE TABLE IF NOT EXISTS TinNhanChat (
    MaTN    INTEGER PRIMARY KEY AUTOINCREMENT,
    MaCTC   INTEGER NOT NULL REFERENCES CuocTroChuyen(MaCTC) ON DELETE CASCADE,
    VaiTro  TEXT NOT NULL CHECK (VaiTro IN ('user','assistant')),
    NoiDung TEXT NOT NULL,
    NgayTao TEXT NOT NULL DEFAULT (${NOW})
  );
  CREATE INDEX IF NOT EXISTS ix_tn_ctc ON TinNhanChat(MaCTC, MaTN);

  CREATE TABLE IF NOT EXISTS ChatMetrics (
    MaLog        INTEGER PRIMARY KEY AUTOINCREMENT,
    Route        TEXT NOT NULL,
    RagStage     TEXT,
    RagMs        REAL DEFAULT 0,
    TtftMs       REAL DEFAULT 0,
    TotalMs      REAL NOT NULL,
    PromptTokens INTEGER DEFAULT 0,
    OutputTokens INTEGER DEFAULT 0,
    TokPerSec    REAL DEFAULT 0,
    TopRagScore  REAL DEFAULT 0,
    Grounded     INTEGER NOT NULL DEFAULT 1,
    NgayTao      TEXT NOT NULL DEFAULT (${NOW})
  );
  CREATE INDEX IF NOT EXISTS ix_chatmetrics_ngay ON ChatMetrics(NgayTao);

  DROP VIEW IF EXISTS V_TonKho;
  CREATE VIEW V_TonKho AS
    SELECT MaMon, TenMon, NhomMon, DonVi, Gia, TonKho, NguongSapHet, HienThi, HinhAnh, HopLamQua,
           CASE WHEN TonKho <= 0 THEN 'het_hang'
                WHEN TonKho <= NguongSapHet THEN 'sap_het'
                ELSE 'con_hang' END AS TrangThaiKho,
           Gia * TonKho AS GiaTriTon
    FROM MonAn;

  DROP VIEW IF EXISTS V_ThongKeKhachHang;
  CREATE VIEW V_ThongKeKhachHang AS
    SELECT k.MaKH, k.HoTen, k.SoDienThoai, k.Email, k.DiaChi, k.GhiChu, k.NgayTao,
           (k.MatKhauHash IS NOT NULL) AS CoTaiKhoan,
           COUNT(d.MaDon) AS SoDon,
           COALESCE(SUM(d.TongTien), 0) AS TongChiTieu,
           MAX(d.NgayTao) AS DonGanNhat
    FROM KhachHang k
    LEFT JOIN DonHang d ON d.MaKH = k.MaKH AND d.TrangThai <> 'da_huy'
    GROUP BY k.MaKH;
`);

// Mã đơn bắt đầu từ 1001 (đơn đầu tiên = #1001)
if (db.prepare("SELECT COUNT(*) AS n FROM DonHang").get().n === 0 &&
    !db.prepare("SELECT 1 FROM sqlite_sequence WHERE name = 'DonHang'").get()) {
  db.prepare("INSERT INTO sqlite_sequence(name, seq) VALUES ('DonHang', 1000)").run();
}

// ---------- Tài khoản quản lý đầu tiên ----------
function seedAdmin() {
  if (db.prepare("SELECT COUNT(*) AS n FROM NhanVien").get().n > 0) return;
  const user = process.env.ADMIN_USER || "quanly";
  const given = process.env.ADMIN_PASSWORD;
  const password = given || randomPassword(12);
  db.prepare("INSERT INTO NhanVien (TenDangNhap, MatKhauHash, HoTen, VaiTro) VALUES (?, ?, ?, 'quanly')")
    .run(user, hashPassword(password), "Quản lý cửa hàng");
  const line = "=".repeat(62);
  console.log(`\n${line}\n  ĐÃ TẠO TÀI KHOẢN QUẢN LÝ ĐẦU TIÊN`);
  console.log(`  Tên đăng nhập : ${user}`);
  console.log(given ? "  Mật khẩu      : (lấy từ ADMIN_PASSWORD trong file .env)" : `  Mật khẩu      : ${password}   <- chỉ hiện 1 lần, hãy ghi lại và đổi sau khi đăng nhập`);
  console.log(`${line}\n`);
}

// ---------- Đưa các đơn cũ trong orders.json (bản trước) vào bảng DonHang, đúng 1 lần ----------
function importOrdersJson() {
  const file = path.join(__dirname, "orders.json");
  const done = db.prepare("SELECT 1 FROM CauHinh WHERE Khoa = 'da_nhap_orders_json'").get();
  if (done || !fs.existsSync(file)) return;
  let orders;
  try { orders = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return; }
  if (!Array.isArray(orders)) return;

  const findKh = db.prepare("SELECT MaKH FROM KhachHang WHERE SoDienThoai = ?");
  const addKh = db.prepare("INSERT INTO KhachHang (HoTen, SoDienThoai, DiaChi) VALUES (?, ?, ?)");
  const hasDon = db.prepare("SELECT 1 FROM DonHang WHERE MaDon = ?");
  const addDon = db.prepare(`INSERT INTO DonHang (MaDon, MaKH, TenNguoiNhan, SoDienThoai, DiaChi, GhiChu, TongTien, TrangThai, NgayTao, NgayCapNhat)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const addCt = db.prepare("INSERT INTO ChiTietDonHang (MaDon, MaMon, TenMon, DonVi, DonGia, SoLuong, ThanhTien) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const addLs = db.prepare("INSERT INTO LichSuDonHang (MaDon, TrangThaiCu, TrangThaiMoi, GhiChu, ThoiGian) VALUES (?, NULL, ?, 'Nhập từ orders.json', ?)");
  const valid = new Set(["moi", "dang_chuan_bi", "dang_giao", "hoan_tat", "da_huy"]);

  let n = 0;
  db.transaction(() => {
    for (const o of orders) {
      const id = Number(o.orderId);
      if (!Number.isInteger(id) || id <= 0 || hasDon.get(id) || !o.customer || !Array.isArray(o.items)) continue;
      const phone = normPhone(o.customer.phone);
      if (!isPhone(phone)) continue;
      let kh = findKh.get(phone);
      const khId = kh ? kh.MaKH : Number(addKh.run(String(o.customer.name || "Khách"), phone, String(o.customer.address || "")).lastInsertRowid);
      const when = o.createdAt && !isNaN(new Date(o.createdAt)) ? new Date(o.createdAt).toISOString() : nowIso();
      const status = valid.has(o.status) ? o.status : "moi";
      const total = o.items.reduce((s, i) => s + Number(i.price) * Number(i.qty), 0);
      addDon.run(id, khId, String(o.customer.name || "Khách"), phone, String(o.customer.address || "-"), o.customer.note || null, total, status, when, when);
      for (const i of o.items) {
        const qty = Math.floor(Number(i.qty)), price = Number(i.price);
        if (!(qty > 0) || !Number.isFinite(price)) continue;
        addCt.run(id, Number(i.id) || 0, String(i.name || "Món"), i.unit || null, price, qty, price * qty);
      }
      addLs.run(id, status, when);
      n++;
    }
    db.prepare("INSERT OR REPLACE INTO CauHinh (Khoa, GiaTri) VALUES ('da_nhap_orders_json', ?)").run(nowIso());
  })();
  if (n) console.log(`Đã nhập ${n} đơn cũ từ orders.json vào bảng DonHang`);
}

seedAdmin();
importOrdersJson();

module.exports = { db, DB_FILE, nowIso, normPhone, isPhone };
