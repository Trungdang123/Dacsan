// Chạy: node ingest.js   (chạy lại mỗi khi sửa nhiều sản phẩm hoặc thêm file vào thư mục docs/)
// Đọc sản phẩm từ shop.db + PDF/TXT/MD trong docs/ -> cắt đoạn có chồng lấn (sliding-window overlap) -> embedding -> index.json
const fs = require("fs");
const path = require("path");
const { db } = require("./db");
const { embed } = require("./ollama");

// Cắt đoạn theo câu/đoạn văn với cửa sổ chồng lấn (overlap) để không mất ngữ cảnh ở ranh giới đoạn
function chunkText(text, size = 650, overlap = 120) {
  const sections = String(text || "")
    .replace(/\r/g, "")
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  let cur = "";
  for (const sec of sections) {
    if (sec.length > size) {
      if (cur) { chunks.push(cur); cur = ""; }
      const lines = sec.split(/\n+/).map((l) => l.trim()).filter(Boolean);
      let part = "";
      for (const l of lines) {
        if ((part + "\n" + l).length > size && part) {
          chunks.push(part);
          const tail = part.slice(-overlap).trim();
          part = tail ? tail + "\n" + l : l;
        } else {
          part = part ? part + "\n" + l : l;
        }
      }
      if (part) chunks.push(part);
      continue;
    }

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

async function ingest() {
  const items = []; // { source, title, type, text }

  // 1) Sản phẩm: mỗi món = 1 đoạn chuẩn hóa
  for (const r of db.prepare("SELECT * FROM MonAn WHERE COALESCE(HienThi, 1) = 1 ORDER BY MaMon").all()) {
    items.push({
      source: "Sản phẩm",
      title: r.TenMon,
      type: "product",
      text:
        `${r.TenMon} (nhóm: ${r.NhomMon}). Giá: ${r.Gia}đ / ${r.DonVi}. ` +
        `Mô tả: ${r.MoTa}. Hương vị: ${r.HuongVi}. Xuất xứ: ${r.XuatXu}. ` +
        `Cách dùng: ${r.CachDung}. Bảo quản: ${r.BaoQuan}. Hạn dùng: ${Math.round(Number(r.HanDung)) || r.HanDung} ngày. ` +
        `Lưu ý dị ứng: ${r.LuuYDiUng}. Hộp làm quà: ${r.HopLamQua ? "có" : "không"}. Tình trạng: ${r.TonKho > 0 ? "còn hàng" : "HẾT HÀNG"}. Tồn kho: ${r.TonKho}.`,
    });
  }

  // 2) Tài liệu miền kiến thức: docs/*.pdf|txt|md
  const docsDir = path.join(__dirname, "docs");
  if (fs.existsSync(docsDir)) {
    for (const f of fs.readdirSync(docsDir).sort()) {
      const ext = path.extname(f).toLowerCase();
      const full = path.join(docsDir, f);
      let text = "";
      if (ext === ".pdf") text = (await require("pdf-parse")(fs.readFileSync(full))).text;
      else if (ext === ".txt" || ext === ".md") text = fs.readFileSync(full, "utf8");
      else continue;
      chunkText(text).forEach((c, idx) => items.push({
        source: f,
        title: `${f} #${idx + 1}`,
        type: "doc",
        text: c,
      }));
      console.log("Đã đọc", f);
    }
  }

  console.log(`Đang tạo embedding cho ${items.length} đoạn...`);
  const vecs = await embed(items.map((i) => i.text));
  fs.writeFileSync(
    path.join(__dirname, "index.json"),
    JSON.stringify(items.map((it, i) => ({ ...it, vec: vecs[i] })))
  );
  console.log("Xong -> index.json");
  return items.length;
}

module.exports = { ingest, chunkText };

// chạy trực tiếp: node ingest.js
if (require.main === module) ingest().catch((e) => { console.error("Lỗi:", e.message); process.exit(1); });
