// Trả lời tức thì (< 5ms, không qua AI) cho các câu hỏi thông tin rõ ràng, lọc giá/quà biếu,
// tra cứu đơn hàng của khách đã đăng nhập, chào hỏi, và câu hỏi nối tiếp dựa trên ngữ cảnh hội thoại.
// Câu hỏi tư vấn phức tạp / so sánh / giao hàng -> trả về null để AI (Ollama) xử lý.

const norm = (s) => String(s || "")
  .toLowerCase()
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .replace(/đ/g, "d")
  .replace(/\b(bnhiu|bnh|nhiu)\b/g, "bao nhieu")
  .replace(/\b(ko|k)\b/g, "khong")
  .replace(/\bdc\b/g, "duoc")
  .replace(/\bntn\b/g, "nhu the nao")
  .replace(/\bsp\b/g, "san pham");
const words = (s) => norm(s).replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const bigrams = (w) => { const out = new Set(); for (let i = 0; i < w.length - 1; i++) out.add(w[i] + " " + w[i + 1]); return out; };
const money = (n) => Number(n).toLocaleString("vi-VN") + "đ";

const GENERIC_BI = new Set(["thanh hoa", "dac san", "loai 1", "hop qua", "cua hang"]);
const GENERIC_UNI = new Set([
  "thanh", "hoa", "dac", "san", "loai", "hop", "tui", "goi", "chai", "hu", "can",
  "kg", "gr", "mon", "an", "kho", "tuoi", "ngot", "chua", "gia", "qua", "lam",
  "cua", "hang", "khong", "con", "het", "ban", "nao", "nhom", "dat", "nhat", "cao",
  "thap", "mem", "nhieu", "bao", "the", "sao", "nhu", "moi", "nay", "kia", "cho", "hoi",
  "xin", "chao", "shop", "toi", "minh", "xem", "danh", "sach", "menu", "loai", "san", "pham",
]);

const NEEDS_AI = /so sanh|khac nhau|khac gi|tot hon|ngon hon|ngon nhat|nen chon|giam gia|khuyen mai|van chuyen|giao hang|\bship\b|thanh toan|doi tra|combo|\bvi sao\b|tai sao|nguoi gia|tre em|ba bau|an kieng|tieu duong|phu hop|tu van|may bay|xach tay|ky gui|tinh xa|dong goi|thung xop|gui di|thay the|tuong tu|goi y them|nhung mon nao khac/;

const INTENTS = [
  ["price",   /\bgia\b(?! vi)|gia ca|gia ban|\bbn\b|bao nhieu\s*(tien|dong|k\b|nghin|ngan)?\s*\??$|het bao nhieu/],
  ["stock",   /con hang|het hang|con khong|ton kho|con bao nhieu|con san/],
  ["gift",    /lam qua|qua bieu|qua tang|hop qua|bieu tang|tang qua/],
  ["shelf",   /han dung|han su dung|\bhsd\b|de duoc bao lau|bao lau thi hong/],
  ["storage", /bao quan|cat giu|de tu lanh/],
  ["origin",  /xuat xu|nguon goc|lam o dau/],
  ["usage",   /\bcach dung|\ban the nao|\bcach an\b|che bien|\bdung the nao|\bnau the nao/],
  ["allergy", /di ung/],
  ["flavor",  /huong vi|vi nhu the nao|vi ra sao/],
  ["desc",    /la gi\b|mo ta|gioi thieu/],
];

const STATUS_VI = {
  moi: "Mới đặt",
  dang_chuan_bi: "Đang chuẩn bị",
  dang_giao: "Đang giao",
  hoan_tat: "Hoàn tất",
  da_huy: "Đã hủy",
};

function parseAmount(rawNum, unit) {
  const cleaned = String(rawNum).replace(/(\d)[.,](?=\d{3}\b)/g, "$1").replace(",", ".");
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  const u = String(unit || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
  if (u === "k" || u.startsWith("nghin") || u.startsWith("ngan")) return Math.round(n * 1000);
  if (u.startsWith("tr")) return Math.round(n * 1000000);
  return Math.round(n);
}

function extractPriceFilter(q) {
  const numRe = "(\\d+(?:[.,]\\d+)?)\\s*(k|nghin|ngan|trieu|tr|d|dong|vnd)?\\b";
  let m = new RegExp(`tu\\s+${numRe}\\s*(?:den|toi|-)\\s*${numRe}`).exec(q);
  if (m) {
    const min = parseAmount(m[1], m[2] || m[4]);
    const max = parseAmount(m[3], m[4]);
    if (min !== null && max !== null && max >= min) return { min, max };
  }
  m = new RegExp(`(?:duoi|nho hon|thap hon|it hon|toi da|khong qua|tam|khoang)\\s+${numRe}`).exec(q);
  if (m) {
    const val = parseAmount(m[1], m[2]);
    if (val !== null) return /tam|khoang/.test(m[0]) ? { min: Math.round(val * 0.6), max: Math.round(val * 1.3) } : { min: 0, max: val };
  }
  m = new RegExp(`(?:tren|lon hon|cao hon|tu)\\s+${numRe}`).exec(q);
  if (m) {
    const val = parseAmount(m[1], m[2]);
    if (val !== null) return { min: val, max: Infinity };
  }
  return null;
}

function matchProducts(text, rows) {
  const qw = words(text);
  const qb = bigrams(qw);
  let best = 0;
  let byName = [];
  for (const r of rows) {
    const nb = bigrams(words(String(r.TenMon).replace(/\(.*?\)/g, " ")));
    let s = 0;
    for (const b of nb) if (qb.has(b) && !GENERIC_BI.has(b)) s++;
    if (s > best) { best = s; byName = [r]; }
    else if (s === best && s > 0) byName.push(r);
  }
  if (byName.length) return { matches: byName, score: best };

  // Dự phòng: khớp từ đơn đặc trưng (vd: "mực", "tôm", "rượu", "mắm", "bánh")
  const qDistinct = qw.filter((w) => w.length >= 3 && !GENERIC_UNI.has(w));
  if (!qDistinct.length) return { matches: [], score: 0 };
  let uniBest = 0;
  let byUni = [];
  for (const r of rows) {
    const nw = new Set(words(String(r.TenMon).replace(/\(.*?\)/g, " ")).filter((w) => !GENERIC_UNI.has(w)));
    let s = 0;
    for (const w of qDistinct) if (nw.has(w)) s++;
    if (s > uniBest) { uniBest = s; byUni = [r]; }
    else if (s === uniBest && s > 0) byUni.push(r);
  }
  return { matches: uniBest > 0 ? byUni : [], score: uniBest };
}

function matchCategory(qw, rows) {
  const qj = " " + qw.join(" ") + " ";
  const cats = [...new Set(rows.map((r) => r.NhomMon).filter(Boolean))]
    .filter((c) => qj.includes(" " + words(c).filter((w) => w !== "va").join(" ") + " "));
  return cats.length === 1 ? rows.filter((r) => r.NhomMon === cats[0]) : [];
}

function resolveProductFromHistory(history, rows) {
  if (!Array.isArray(history) || !history.length) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (!msg || !msg.content) continue;
    const { matches } = matchProducts(msg.content, rows);
    if (matches.length === 1) return matches[0];
    // Nếu câu hỏi/trả lời trước nhắc rõ nhiều món cùng lúc, tránh đoán bừa -> để AI trả lời theo ngữ cảnh
    if (matches.length > 1 && msg.role === "assistant") return null;
  }
  return null;
}

function describe(r, intents) {
  const parts = [];
  const add = (v, f) => { if (v !== null && v !== undefined && String(v).trim() !== "") parts.push(f(v)); };
  for (const it of intents) {
    if (it === "price") parts.push(`giá ${money(r.Gia)}${r.DonVi ? " / " + r.DonVi : ""}`);
    else if (it === "stock") parts.push(r.TonKho > 0 ? `còn hàng (${r.TonKho} sản phẩm)` : "hiện đã hết hàng");
    else if (it === "gift") parts.push(r.HopLamQua ? "có hộp làm quà" : "chưa có hộp quà riêng");
    else if (it === "shelf") add(r.HanDung, (v) => (Number.isFinite(Number(v)) ? `hạn dùng ${Math.round(Number(v))} ngày` : `hạn dùng ${v}`));
    else if (it === "storage") add(r.BaoQuan, (v) => `bảo quản: ${v}`);
    else if (it === "origin") add(r.XuatXu, (v) => `xuất xứ: ${v}`);
    else if (it === "usage") add(r.CachDung, (v) => `cách dùng: ${v}`);
    else if (it === "allergy") add(r.LuuYDiUng, (v) => `lưu ý dị ứng: ${v}`);
    else if (it === "flavor") add(r.HuongVi, (v) => `hương vị: ${v}`);
    else if (it === "desc") add(r.MoTa, (v) => String(v).replace(/\.+$/, ""));
  }
  return `${r.TenMon}: ${parts.length ? parts.join("; ") : "chưa có thông tin"}.`;
}

function formatShortList(items, limit = 6) {
  const shown = items.slice(0, limit);
  const lines = shown.map((r) => `- ${r.TenMon}: ${money(r.Gia)}${r.DonVi ? "/" + r.DonVi : ""} (${r.TonKho > 0 ? "còn hàng" : "hết hàng"})`);
  if (items.length > limit) lines.push(`...và còn ${items.length - limit} món khác trên gian hàng ạ.`);
  return lines.join("\n");
}

function fastAnswer(message, rows, context = {}) {
  const q = norm(message).trim();
  const qw = words(message);
  if (!qw.length) return null;

  const { history = [], customer = null, customerOrders = null } = context;
  const hasIntents = INTENTS.filter(([, re]) => re.test(q)).map(([k]) => k);

  // 1) Chào hỏi / cảm ơn ngắn gọn
  if (qw.length <= 6 && !hasIntents.length && /^(xin )?chao( shop| ban| em| ad| admin)?$|^hello$|^hi$|^alo+$/.test(q)) {
    const greetName = customer && customer.name ? ` anh/chị ${customer.name}` : "";
    return `Dạ em chào${greetName}! Em là trợ lý Đặc sản Thanh Hóa. Anh/chị muốn tìm hiểu giá món, quà biếu hay kiểm tra tình trạng còn hàng nào ạ?`;
  }
  if (qw.length <= 6 && !hasIntents.length && /^(cam on|thank(s| you)?|ok(e|ela)?|tot qua|tuyet voi)/.test(q)) {
    return "Dạ không có gì ạ! Nếu anh/chị cần tư vấn thêm món đặc sản nào cứ nhắn em nhé.";
  }

  // 2) Tra cứu đơn hàng của khách hàng đã đăng nhập
  if (/don hang cua toi|xem don|kiem tra don|don gan nhat|toi da dat/.test(q)) {
    if (!customer) {
      return "Dạ, anh/chị hãy đăng nhập tài khoản khách hàng ở góc trên bên phải để em tra cứu lịch sử đơn hàng của mình nhanh nhất ạ.";
    }
    if (!Array.isArray(customerOrders) || !customerOrders.length) {
      return `Dạ anh/chị ${customer.name} chưa có đơn hàng nào được đặt khi đăng nhập tài khoản này ạ.`;
    }
    const latest = customerOrders.slice(0, 3).map((o) =>
      `- Đơn #${o.id} (${STATUS_VI[o.status] || o.status}): ${money(o.total)} — ${o.items.map((i) => `${i.name} ×${i.qty}`).join(", ")}`
    );
    return `Dạ đây là ${latest.length} đơn hàng gần nhất của anh/chị ${customer.name}:\n${latest.join("\n")}`;
  }

  if (qw.length > 22 || NEEDS_AI.test(q)) return null;

  // 3) Nhận diện món hoặc nhóm món trong câu hiện tại
  const { matches: byName, score: best } = matchProducts(message, rows);
  const byCat = matchCategory(qw, rows);

  // 4) Câu hỏi lọc theo giá / quà biếu / rẻ nhất / đắt nhất / danh mục
  const priceRange = extractPriceFilter(q);
  const wantsGift = /lam qua|qua bieu|qua tang|hop qua/.test(q) && !byName.length;
  const wantsCheapest = /re nhat|gia thap nhat|gia mem/.test(q);
  const wantsMostExpensive = /dat nhat|gia cao nhat/.test(q);

  if (!byName.length && (priceRange || wantsGift || wantsCheapest || wantsMostExpensive)) {
    let pool = byCat.length ? byCat : rows.filter((r) => r.TonKho > 0);
    if (!pool.length) pool = rows;
    if (wantsGift) pool = pool.filter((r) => r.HopLamQua);
    if (priceRange) pool = pool.filter((r) => Number(r.Gia) >= priceRange.min && Number(r.Gia) <= priceRange.max);

    if (wantsCheapest) {
      const sorted = [...pool].sort((a, b) => a.Gia - b.Gia);
      if (!sorted.length) return "Dạ hiện chưa có món phù hợp yêu cầu này ạ.";
      return `Dạ, món có giá mềm nhất hiện có:\n${formatShortList(sorted, 3)}`;
    }
    if (wantsMostExpensive) {
      const sorted = [...pool].sort((a, b) => b.Gia - a.Gia);
      if (!sorted.length) return "Dạ hiện chưa có món phù hợp yêu cầu này ạ.";
      return `Dạ, các món cao cấp giá cao nhất hiện có:\n${formatShortList(sorted, 3)}`;
    }
    if (!pool.length) {
      return "Dạ hiện tại cửa hàng chưa có món còn hàng nào nằm trong mức giá hoặc tiêu chí này ạ.";
    }
    const label = wantsGift && priceRange
      ? "làm quà biếu phù hợp mức giá"
      : wantsGift
        ? "có hộp làm quà biếu"
        : "phù hợp mức giá anh/chị tìm";
    return `Dạ, cửa hàng có ${pool.length} món ${label}:\n${formatShortList(pool, 6)}`;
  }

  // 5) Hỏi tổng quan danh mục / cửa hàng bán gì
  if (!byName.length && !byCat.length && /(co nhung mon gi|ban nhung gi|ban mon gi|nhom mon|co nhung loai nao|xem menu|danh sach mon)/.test(q)) {
    const groups = new Map();
    for (const r of rows) {
      const g = r.NhomMon || "Đặc sản khác";
      groups.set(g, (groups.get(g) || 0) + 1);
    }
    const lines = [...groups.entries()].map(([g, n]) => `- ${g} (${n} món)`);
    return `Dạ cửa hàng Đặc sản Thanh Hóa hiện có ${rows.length} món thuộc các nhóm:\n${lines.join("\n")}\nAnh/chị muốn em tư vấn nhóm nào ạ?`;
  }

  // 6) Câu hỏi thông tin đơn giản về món/nhóm món (kèm ghi nhớ ngữ cảnh câu trước)
  let intents = hasIntents;
  if (!intents.length && byName.length && /\b(co ban|co\s+.+\s+khong)\b/.test(q)) {
    intents = ["price", "stock"];
  }
  if (!intents.length) return null;

  let picked = [];
  if (byCat.length && !(best >= 2 && byName.length)) {
    picked = byCat;
  } else if (byName.length) {
    picked = byName;
  } else {
    // Câu hỏi nối tiếp (vd: "giá bao nhiêu?", "món đó còn hàng không?", "bảo quản sao?")
    const isFollowUp =
      qw.length <= 7 ||
      /\b(mon nay|mon do|cai nay|cai do|loai nay|loai do|san pham nay|san pham do|no)\b/.test(q);
    if (isFollowUp) {
      const prev = resolveProductFromHistory(history, rows);
      if (prev) picked = [prev];
    }
  }

  if (!picked.length || picked.length > 8) return null;

  if (picked.length === 1) return "Dạ, " + describe(picked[0], intents);
  return `Dạ, em tìm thấy ${picked.length} món:\n` + picked.map((r) => "- " + describe(r, intents)).join("\n");
}

module.exports = { fastAnswer, matchProducts };
