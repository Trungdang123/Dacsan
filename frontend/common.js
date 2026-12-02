/* Dùng chung cho login.html và admin.html (index.html có main.js riêng) */
const API = "http://localhost:3000";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const money = (n) => Number(n || 0).toLocaleString("vi-VN") + "đ";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const store = {
  get() { try { return JSON.parse(localStorage.getItem("th_auth")); } catch { return null; } },
  set(v) { try { localStorage.setItem("th_auth", JSON.stringify(v)); } catch { /* trình duyệt chặn lưu trữ */ } },
  clear() { try { localStorage.removeItem("th_auth"); } catch { /* bỏ qua */ } },
};

// Gọi API kèm token. Lỗi 401 (hết phiên) thì xóa đăng nhập; ném Error với thông báo tiếng Việt của server.
async function api(path, { method = "GET", body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const a = store.get();
  if (auth && a && a.token) headers.Authorization = "Bearer " + a.token;
  let res;
  try {
    res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error("Không kết nối được máy chủ. Hãy kiểm tra server (node server.js) đã chạy chưa.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "Có lỗi xảy ra (" + res.status + ")");
    err.status = res.status;
    if (res.status === 401 && auth && a) { store.clear(); err.expired = true; }
    throw err;
  }
  return data;
}

let toastTimer;
function toast(msg, kind) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.className = "toast show" + (kind === "err" ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

// Hiện thông báo / chạy hàm tương ứng khi nút đang chờ xử lý
async function busy(btn, fn) {
  if (btn.disabled) return;
  const old = btn.innerHTML;
  btn.disabled = true;
  try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = old; }
}

const fmtDate = (iso) => { if (!iso) return ""; const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }); };
const fmtDay = (iso) => { if (!iso) return ""; const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleDateString("vi-VN"); };
