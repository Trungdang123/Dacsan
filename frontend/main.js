/* ================= Cấu hình ================= */
const API = "http://localhost:3000";
const FREE_SHIP_FROM = 500000;   // đổi số này nếu cửa hàng có mức miễn phí vận chuyển khác (đặt 0 để ẩn)
const HOME_PER_GROUP = 4;        // số món mỗi nhóm hiển thị ở trang chủ

// Biểu tượng + màu cho từng nhóm món (nhóm lạ sẽ dùng mặc định)
const GROUP_META = {
  "Nem chua":         { icon: "ti-meat",         bg: "#FBEAF0", c: "#993556", desc: "Đặc sản trứ danh xứ Thanh" },
  "Bánh ngọt":        { icon: "ti-cookie",       bg: "#FAEEDA", c: "#854F0B", desc: "Ngọt thơm, dùng trà ngày Tết" },
  "Hải sản khô":      { icon: "ti-fish",         bg: "#E1F5EE", c: "#0F6E56", desc: "Đặc sản biển Sầm Sơn" },
  "Hải sản tươi":     { icon: "ti-snowflake",    bg: "#E6F1FB", c: "#185FA5", desc: "Một nắng, đông lạnh, giữ trọn vị biển" },
  "Đồ uống":          { icon: "ti-glass-full",   bg: "#EEEDFE", c: "#534AB7", desc: "Rượu men lá truyền thống" },
  "Trái cây":         { icon: "ti-apple",        bg: "#EAF3DE", c: "#3B6D11", desc: "Hái theo mùa" },
  "Mắm & gia vị":     { icon: "ti-bottle",       bg: "#FAECE7", c: "#993C1D", desc: "Đậm đà bữa cơm quê" },
  "Bánh & miến":      { icon: "ti-bowl",         bg: "#F1EFE8", c: "#5F5E5A", desc: "Món khô tiện mang đi" },
  "Món ăn sẵn":       { icon: "ti-soup",         bg: "#FCEBEB", c: "#A32D2D", desc: "Mở hộp là dùng được ngay" },
  "Đặc sản vùng cao": { icon: "ti-mountain",     bg: "#E1F5EE", c: "#085041", desc: "Hương rừng núi miền Tây Thanh Hóa" },
  "Trà & mật ong":    { icon: "ti-cup",          bg: "#FAEEDA", c: "#633806", desc: "Thanh mát, tốt cho sức khỏe" },
  "Thịt đặc sản":     { icon: "ti-flame",        bg: "#FAECE7", c: "#712B13", desc: "Gác bếp, muối chua kiểu người Mường" },
};
const DEFAULT_META = { icon: "ti-tools-kitchen-2", bg: "#F1EFE8", c: "#5F5E5A", desc: "" };
const meta = (g) => GROUP_META[g] || DEFAULT_META;

/* ================= Trạng thái ================= */
let products = [];
let cart = load("th_cart", []);          // [{ id, qty }]
let favs = new Set(load("th_favs", []));  // các id yêu thích

let auth = load("th_auth", null);        // { token, role, user, expires } do login.html lưu
if (auth && auth.expires && auth.expires <= new Date().toISOString()) { auth = null; try { localStorage.removeItem("th_auth"); } catch {} }
const isCustomer = () => !!(auth && auth.role === "khachhang");
const authHeaders = () => (auth && auth.token ? { Authorization: "Bearer " + auth.token } : {});
function logoutLocal() {
  auth = null;
  try { localStorage.removeItem("th_auth"); } catch {}
  renderAccount();
  if (typeof onChatAuthChanged === "function") onChatAuthChanged();
}

const state = {
  cat: null,        // null = trang chủ (gọn), "all" = tất cả món, hoặc tên nhóm
  q: "",
  filters: new Set(),
  sort: "default",
  favOnly: false,
};

/* ================= Tiện ích ================= */
const $ = (s) => document.querySelector(s);
const money = (n) => Number(n).toLocaleString("vi-VN") + "đ";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").toLowerCase();
// Ảnh: link http giữ nguyên, "/images/..." do server phục vụ (ảnh nhân viên tải lên), còn lại là đường dẫn tương đối trong thư mục web
const imgUrl = (u) => (!u ? "" : /^https?:/i.test(u) ? u : u.startsWith("/") ? API + u : u);
const byId = (id) => products.find((p) => p.id === id);
// Chỉ coi là hết hàng khi server gửi tồn kho và tồn kho <= 0 (server cũ không gửi stock thì vẫn bán bình thường)
const isOut = (p) => typeof p.stock === "number" && p.stock <= 0;

function load(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; }
}
function save(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* bỏ qua nếu trình duyệt chặn */ }
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}

/* ================= Tải dữ liệu ================= */
async function loadProducts() {
  $("#product-list").innerHTML = '<p class="empty">Đang tải món ăn...</p>';
  try {
    const res = await fetch(API + "/api/products");
    if (!res.ok) throw new Error(res.status);
    products = await res.json();
    // bỏ khỏi giỏ / yêu thích các món không còn trong dữ liệu
    cart = cart.filter((i) => byId(i.id));
    favs = new Set([...favs].filter(byId));
    renderChips();
    render();
    renderCart();
    updateFavBadge();
  } catch (err) {
    $("#product-list").innerHTML =
      '<div class="empty"><i class="ti ti-plug-connected-x"></i><h3>Không tải được dữ liệu sản phẩm</h3>' +
      '<p>Hãy kiểm tra server (node server.js) đã chạy ở ' + esc(API) + ' chưa.</p>' +
      '<button class="btn-main" id="retry">Thử lại</button></div>';
  }
}

/* ================= Nhóm món / bộ lọc ================= */
function groups() {
  const map = new Map();
  products.forEach((p) => {
    const g = p.category || "Khác";
    map.set(g, (map.get(g) || 0) + 1);
  });
  return [...map.entries()]; // [[tên, số món]]
}

function renderChips() {
  const chips = [`<button class="chip ${state.cat === null || state.cat === "all" ? "on" : ""}" data-cat="">Tất cả <b>${products.length}</b></button>`]
    .concat(groups().map(([g, n]) =>
      `<button class="chip ${state.cat === g ? "on" : ""}" data-cat="${esc(g)}"><i class="ti ${meta(g).icon}" aria-hidden="true"></i>${esc(g)} <b>${n}</b></button>`));
  $("#chips").innerHTML = chips.join("");
  document.querySelectorAll("#filters .chip").forEach((b) => b.classList.toggle("on", state.filters.has(b.dataset.filter)));
  $("#fav-toggle").classList.toggle("on", state.favOnly);
}

function matches(p) {
  if (state.q) {
    const k = norm(state.q);
    if (!norm(p.name).includes(k) && !norm(p.category).includes(k)) return false;
  }
  if (state.favOnly && !favs.has(p.id)) return false;
  if (state.filters.has("gift") && !p.gift) return false;
  if (state.filters.has("under100") && !(p.price < 100000)) return false;
  if (state.filters.has("instock") && isOut(p)) return false;
  return true;
}

function sortList(list) {
  const l = [...list];
  if (state.sort === "asc") l.sort((a, b) => a.price - b.price);
  else if (state.sort === "desc") l.sort((a, b) => b.price - a.price);
  else if (state.sort === "name") l.sort((a, b) => a.name.localeCompare(b.name, "vi"));
  return l;
}

/* ================= Hiển thị sản phẩm ================= */
function imgBlock(p, cls) {
  const m = meta(p.category);
  const inner = p.image
    ? `<img src="${esc(imgUrl(p.image))}" alt="${esc(p.name)}" loading="lazy">`
    : `<i class="ti ${m.icon}" style="color:${m.c}" aria-hidden="true"></i>`;
  return `<div class="${cls}" style="background:${m.bg}">${inner}</div>`;
}

function actionHtml(p) {
  if (isOut(p)) return `<button class="btn-buy" disabled>Hết hàng</button>`;
  const item = cart.find((i) => i.id === p.id);
  if (item) {
    return `<div class="stepper">
      <button data-act="dec" aria-label="Giảm"><i class="ti ti-minus"></i></button>
      <span>${item.qty}</span>
      <button data-act="inc" aria-label="Tăng"><i class="ti ti-plus"></i></button></div>`;
  }
  return `<button class="btn-buy" data-act="add"><i class="ti ti-plus" aria-hidden="true"></i>Thêm vào giỏ</button>`;
}

function cardHtml(p) {
  const m = meta(p.category);
  const tag = isOut(p) ? '<span class="tag out">Hết hàng</span>' : p.gift ? '<span class="tag">Quà biếu</span>' : "";
  return `<article class="card ${isOut(p) ? "soldout" : ""}" data-id="${p.id}">
    <div class="card-img-wrap" style="position:relative">
      <div data-act="detail" style="background:${m.bg}" class="card-img">
        ${p.image ? `<img src="${esc(imgUrl(p.image))}" alt="${esc(p.name)}" loading="lazy">` : `<i class="ti ${m.icon}" style="color:${m.c}" aria-hidden="true"></i>`}
        ${tag}
      </div>
      <button class="fav ${favs.has(p.id) ? "on" : ""}" data-act="fav" aria-label="Yêu thích" aria-pressed="${favs.has(p.id)}"><i class="ti ti-heart"></i></button>
    </div>
    <div class="card-body">
      <h3 class="card-name" data-act="detail">${esc(p.name)}</h3>
      <p class="card-unit">${esc(p.unit || "")}</p>
      <p class="card-price">${money(p.price)}</p>
      <div class="card-act">${actionHtml(p)}</div>
    </div>
  </article>`;
}

function sectionHtml(g, list, total, truncated) {
  const m = meta(g);
  return `<section class="group" data-group="${esc(g)}">
    <div class="sec-head">
      <div class="sec-icon" style="background:${m.bg};color:${m.c}"><i class="ti ${m.icon}" aria-hidden="true"></i></div>
      <div><h2>${esc(g)}</h2>${m.desc ? `<p>${esc(m.desc)}</p>` : ""}</div>
      ${truncated ? `<button class="sec-more" data-more="${esc(g)}">Xem tất cả (${total}) <i class="ti ti-chevron-right"></i></button>` : `<span class="sec-more" style="color:var(--muted);font-weight:400">${total} món</span>`}
    </div>
    <div class="grid">${list.map(cardHtml).join("")}</div>
  </section>`;
}

function render() {
  const filtering = state.q || state.favOnly || state.filters.size > 0;
  const base = products.filter(matches);
  const out = $("#product-list");
  const info = $("#result-info");

  $("#hero").hidden = !!(state.cat || filtering);

  if (!base.length) {
    info.textContent = "";
    out.innerHTML = `<div class="empty"><i class="ti ti-mood-search"></i>
      <h3>${state.favOnly && !state.q ? "Bạn chưa có món yêu thích" : "Không tìm thấy món phù hợp"}</h3>
      <p>${state.favOnly && !state.q ? "Bấm biểu tượng trái tim trên món ăn để lưu lại." : "Thử đổi từ khóa hoặc bỏ bớt bộ lọc."}</p>
      <button class="btn-main" id="reset-all">Xóa bộ lọc</button></div>`;
    return;
  }

  let html = "";
  if (state.cat && state.cat !== "all") {
    const list = sortList(base.filter((p) => (p.category || "Khác") === state.cat));
    info.innerHTML = `<button class="sec-more" id="back-all" style="margin:0"><i class="ti ti-chevron-left"></i> Tất cả nhóm</button> &nbsp; ${list.length} món trong nhóm ${esc(state.cat)}`;
    html = list.length ? sectionHtml(state.cat, list, list.length, false) : `<div class="empty"><h3>Nhóm này chưa có món phù hợp bộ lọc</h3></div>`;
  } else {
    const full = state.cat === "all" || filtering;
    const map = new Map();
    base.forEach((p) => { const g = p.category || "Khác"; (map.get(g) || map.set(g, []).get(g)).push(p); });
    info.textContent = filtering
      ? `${base.length} món phù hợp`
      : (state.cat === "all" ? `Tất cả ${base.length} món, ${map.size} nhóm` : "");
    map.forEach((arr, g) => {
      const list = sortList(arr);
      const cut = !full && list.length > HOME_PER_GROUP;
      html += sectionHtml(g, cut ? list.slice(0, HOME_PER_GROUP) : list, list.length, cut);
    });
  }
  out.innerHTML = html;
}

// Cập nhật nhanh khi đổi số lượng, không vẽ lại cả trang
function refreshCardActions(id) {
  const p = byId(id);
  document.querySelectorAll(`.card[data-id="${id}"] .card-act`).forEach((el) => (el.innerHTML = actionHtml(p)));
}
function refreshFav(id) {
  document.querySelectorAll(`.card[data-id="${id}"] .fav`).forEach((b) => {
    b.classList.toggle("on", favs.has(id));
    b.setAttribute("aria-pressed", favs.has(id));
  });
}

/* ================= Sự kiện danh sách ================= */
$("#product-list").addEventListener("click", (e) => {
  const more = e.target.closest("[data-more]");
  if (more) return setCat(more.dataset.more);
  if (e.target.closest("#reset-all")) return resetFilters();
  if (e.target.closest("#retry")) return loadProducts();

  const el = e.target.closest("[data-act]");
  const card = e.target.closest(".card");
  if (!el || !card) return;
  const id = Number(card.dataset.id);
  switch (el.dataset.act) {
    case "add": addToCart(id); break;
    case "inc": changeQty(id, 1); break;
    case "dec": changeQty(id, -1); break;
    case "fav": toggleFav(id); break;
    case "detail": openDetail(id); break;
  }
});

$("#result-info").addEventListener("click", (e) => {
  if (e.target.closest("#back-all")) setCat(null);
});

function setCat(cat) {
  state.cat = cat || null;
  renderChips();
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetFilters() {
  state.q = ""; state.filters.clear(); state.favOnly = false; state.sort = "default";
  $("#search").value = ""; $("#sort").value = "default";
  renderChips(); render();
}

$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cat]");
  if (b) setCat(b.dataset.cat || null);
});
$("#filters").addEventListener("click", (e) => {
  const b = e.target.closest("[data-filter]");
  if (!b) return;
  const f = b.dataset.filter;
  state.filters.has(f) ? state.filters.delete(f) : state.filters.add(f);
  renderChips(); render();
});
$("#sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
$("#hero-all").onclick = () => setCat("all");
$("#brand-home").addEventListener("click", (e) => { e.preventDefault(); resetFilters(); setCat(null); });
$("#fav-toggle").onclick = () => {
  state.favOnly = !state.favOnly;
  renderChips(); render();
};

let searchTimer;
$("#search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.q = e.target.value.trim(); render(); }, 150);
});

/* ================= Yêu thích ================= */
function toggleFav(id) {
  favs.has(id) ? favs.delete(id) : favs.add(id);
  save("th_favs", [...favs]);
  updateFavBadge();
  refreshFav(id);
  if (state.favOnly) render();
  toast(favs.has(id) ? "Đã thêm vào món yêu thích" : "Đã bỏ khỏi món yêu thích");
}
function updateFavBadge() {
  const b = $("#fav-count");
  b.textContent = favs.size;
  b.hidden = favs.size === 0;
}

/* ================= Giỏ hàng ================= */
function persistCart() { save("th_cart", cart); }

function addToCart(id, n = 1) {
  const p = byId(id);
  if (!p || isOut(p)) return;
  const item = cart.find((i) => i.id === id);
  const cur = item ? item.qty : 0;
  if (cur + n > p.stock) { toast(`Chỉ còn ${p.stock} sản phẩm trong kho`); return; }
  item ? (item.qty += n) : cart.push({ id, qty: n });
  afterCartChange(id);
  if (!item) toast("Đã thêm vào giỏ hàng");
}

function changeQty(id, delta) {
  const item = cart.find((i) => i.id === id);
  if (!item) return;
  const p = byId(id);
  if (delta > 0 && item.qty + delta > p.stock) { toast(`Chỉ còn ${p.stock} sản phẩm trong kho`); return; }
  item.qty += delta;
  if (item.qty <= 0) cart = cart.filter((i) => i.id !== id);
  afterCartChange(id);
}

function removeFromCart(id) {
  cart = cart.filter((i) => i.id !== id);
  afterCartChange(id);
}

function afterCartChange(id) {
  persistCart();
  renderCart();
  refreshCardActions(id);
  const d = $("#detail-act");
  if (d && Number(d.dataset.id) === id) d.innerHTML = detailAction(byId(id));
}

const liveCart = () => cart.filter((i) => byId(i.id));
const cartTotal = () => liveCart().reduce((s, i) => s + byId(i.id).price * i.qty, 0);

function renderCart() {
  let count = 0;
  const rows = liveCart();
  $("#cart-items").innerHTML = rows.length
    ? rows.map((i) => {
        const p = byId(i.id), m = meta(p.category);
        count += i.qty;
        return `<div class="cart-item" data-id="${p.id}">
          <div class="cart-thumb" style="background:${m.bg}">${p.image ? `<img src="${esc(imgUrl(p.image))}" alt="">` : `<i class="ti ${m.icon}" style="color:${m.c}"></i>`}</div>
          <div class="cart-info"><strong>${esc(p.name)}</strong><span>${money(p.price)} · ${esc(p.unit || "")}</span></div>
          <div class="cart-actions">
            <div class="qty">
              <button data-cart="dec" aria-label="Giảm"><i class="ti ti-minus"></i></button>
              <span>${i.qty}</span>
              <button data-cart="inc" aria-label="Tăng"><i class="ti ti-plus"></i></button>
            </div>
            <button class="btn-remove" data-cart="del" title="Xóa món này">Xóa</button>
          </div>
        </div>`;
      }).join("")
    : '<div class="cart-empty"><i class="ti ti-shopping-cart-off"></i><p>Giỏ hàng trống.</p><p>Chọn vài món đặc sản để bắt đầu nhé.</p></div>';

  const total = cartTotal();
  $("#subtotal").textContent = money(total);
  $("#cart-count").textContent = count;
  $("#cart-clear").hidden = !rows.length;
  $("#checkout-open").style.opacity = rows.length ? 1 : .5;

  const ship = $(".ship");
  if (FREE_SHIP_FROM > 0) {
    ship.hidden = false;
    const left = FREE_SHIP_FROM - total;
    $("#ship-text").textContent = !rows.length ? `Miễn phí vận chuyển cho đơn từ ${money(FREE_SHIP_FROM)}`
      : left > 0 ? `Mua thêm ${money(left)} để được miễn phí vận chuyển` : "Đơn hàng của bạn được miễn phí vận chuyển";
    $("#ship-fill").style.width = Math.min(100, (total / FREE_SHIP_FROM) * 100) + "%";
  } else ship.hidden = true;
}

$("#cart-items").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cart]");
  if (!b) return;
  const id = Number(b.closest(".cart-item").dataset.id);
  if (b.dataset.cart === "inc") changeQty(id, 1);
  else if (b.dataset.cart === "dec") changeQty(id, -1);
  else removeFromCart(id);
});

$("#cart-clear").onclick = () => {
  if (cart.length && confirm("Xóa toàn bộ giỏ hàng?")) {
    const ids = cart.map((i) => i.id);
    cart = [];
    persistCart(); renderCart();
    ids.forEach(refreshCardActions);
  }
};

/* ================= Panel / overlay ================= */
function openPanel(id) {
  closePanels(id);
  $("#" + id).classList.add("open");
  if (id === "cart") $("#overlay").hidden = false;
  if (id === "chatbot") setTimeout(() => $("#chat-input").focus(), 50);
}
function closePanels(except) {
  document.querySelectorAll(".panel.open").forEach((p) => { if (p.id !== except) p.classList.remove("open"); });
  if (except !== "cart") $("#overlay").hidden = true;
}
$("#cart-open").onclick = () => openPanel("cart");
$("#chat-open").onclick = () => {
  $("#chatbot").classList.contains("open") ? closePanels() : openPanel("chatbot");
};
document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.onclick = () => { document.getElementById(btn.dataset.close).classList.remove("open"); $("#overlay").hidden = true; };
});
$("#overlay").onclick = () => closePanels();
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("#modal").hidden) closeModal(); else closePanels();
});

/* ================= Modal: chi tiết món ================= */
function openModal(html) {
  $("#modal-box").innerHTML = `<button class="close modal-close" data-modal-close aria-label="Đóng"><i class="ti ti-x"></i></button>` + html;
  $("#modal").hidden = false;
  document.body.style.overflow = "hidden";
}
function closeModal() {
  $("#modal").hidden = true;
  document.body.style.overflow = "";
}
$("#modal").addEventListener("click", (e) => {
  if (e.target.id === "modal" || e.target.closest("[data-modal-close]")) closeModal();
});

function detailAction(p) {
  if (isOut(p)) return `<button class="btn-main" disabled>Hết hàng</button>`;
  const item = cart.find((i) => i.id === p.id);
  return item
    ? `<div class="qty" style="flex:1;justify-content:center;gap:14px">
         <button data-d="dec" aria-label="Giảm"><i class="ti ti-minus"></i></button><span style="font-size:18px">${item.qty} trong giỏ</span><button data-d="inc" aria-label="Tăng"><i class="ti ti-plus"></i></button>
       </div>
       <button class="btn-main" data-d="cart" style="flex:0 0 auto">Xem giỏ hàng</button>`
    : `<button class="btn-main" data-d="add"><i class="ti ti-shopping-cart-plus"></i> Thêm vào giỏ · ${money(p.price)}</button>`;
}

// HanDung trong database là số ngày dạng chữ ("180.0") -> "180 ngày"
function shelf(v) {
  const n = Number(v);
  return v && Number.isFinite(n) ? `${Math.round(n)} ngày kể từ ngày sản xuất` : v;
}

function openDetail(id) {
  const p = byId(id), m = meta(p.category);
  const facts = [
    ["Hương vị", p.flavor], ["Xuất xứ", p.origin], ["Cách dùng", p.usage],
    ["Bảo quản", p.storage], ["Hạn dùng", shelf(p.shelfLife)], ["Lưu ý dị ứng", p.allergy],
  ].filter(([, v]) => v);
  openModal(`
    ${imgBlock(p, "detail-img")}
    <div class="detail-body">
      <h2>${esc(p.name)}</h2>
      <div class="detail-meta">
        <span class="pill">${esc(p.category || "Khác")}</span>
        ${p.gift ? '<span class="pill gift"><i class="ti ti-gift"></i> Có hộp làm quà</span>' : ""}
        ${isOut(p) ? '<span class="pill out">Hết hàng</span>' : (typeof p.stock === "number" ? `<span class="pill">Còn ${p.stock} sản phẩm</span>` : "")}
      </div>
      <p class="detail-price">${money(p.price)} <span style="font-size:13px;font-weight:400;color:var(--muted)">/ ${esc(p.unit || "")}</span></p>
      ${p.desc ? `<p class="detail-desc">${esc(p.desc)}</p>` : ""}
      ${facts.length ? `<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : ""}
      <div class="detail-act">
        <div id="detail-act" data-id="${p.id}" style="display:contents">${detailAction(p)}</div>
        <button class="fav ${favs.has(p.id) ? "on" : ""}" data-d="fav" aria-label="Yêu thích"><i class="ti ti-heart"></i></button>
      </div>
    </div>`);
}

$("#modal-box").addEventListener("click", (e) => {
  const b = e.target.closest("[data-d]");
  const wrap = $("#detail-act");
  if (!b || !wrap) return;
  const id = Number(wrap.dataset.id);
  switch (b.dataset.d) {
    case "add": addToCart(id); break;
    case "inc": changeQty(id, 1); break;
    case "dec": changeQty(id, -1); break;
    case "fav": toggleFav(id); b.classList.toggle("on", favs.has(id)); break;
    case "cart": closeModal(); openPanel("cart"); break;
  }
});


/* ================= Tài khoản ================= */
const STATUS_TEXT = { moi: "Mới đặt", dang_chuan_bi: "Đang chuẩn bị", dang_giao: "Đang giao", hoan_tat: "Hoàn tất", da_huy: "Đã hủy" };

function renderAccount() {
  const box = $("#account");
  if (!auth) {
    box.innerHTML = `<a class="icon-btn login-link" href="login.html?next=index.html"><i class="ti ti-user-circle" aria-hidden="true"></i><span class="cart-label">Đăng nhập</span></a>`;
    return;
  }
  const name = (auth.user && auth.user.name) || "Tài khoản";
  const staff = auth.role === "nhanvien";
  box.innerHTML = `<button class="icon-btn" id="acct-btn" aria-haspopup="true" aria-expanded="false"><i class="ti ti-user-circle" aria-hidden="true"></i><span class="cart-label acct-name">${esc(name)}</span></button>
    <div class="acct-pop" id="acct-pop" hidden>
      ${staff ? `<a href="admin.html"><i class="ti ti-layout-dashboard"></i> Trang quản lý</a>` : `<button id="my-orders"><i class="ti ti-receipt-2"></i> Đơn của tôi</button>`}
      <button id="acct-out"><i class="ti ti-logout"></i> Đăng xuất</button>
    </div>`;
}
$("#account").addEventListener("click", async (e) => {
  const pop = $("#acct-pop");
  if (e.target.closest("#acct-btn")) { pop.hidden = !pop.hidden; $("#acct-btn").setAttribute("aria-expanded", String(!pop.hidden)); return; }
  if (e.target.closest("#acct-out")) {
    try { await fetch(API + "/api/auth/logout", { method: "POST", headers: authHeaders() }); } catch { /* bỏ qua */ }
    logoutLocal(); toast("Đã đăng xuất"); return;
  }
  if (e.target.closest("#my-orders")) { pop.hidden = true; openMyOrders(); }
});
document.addEventListener("click", (e) => { const p = $("#acct-pop"); if (p && !p.hidden && !e.target.closest("#account")) p.hidden = true; });

async function openMyOrders() {
  openModal('<div class="form"><h2>Đơn của tôi</h2><p class="sub">Đang tải...</p></div>');
  try {
    const res = await fetch(API + "/api/me/orders", { headers: authHeaders() });
    if (res.status === 401) { logoutLocal(); closeModal(); toast("Phiên đăng nhập đã hết hạn, hãy đăng nhập lại"); return; }
    if (!res.ok) throw new Error(res.status);
    const list = await res.json();
    const body = list.length
      ? list.map((o) => `<div class="my-order">
          <div class="mo-head"><strong>Đơn #${o.id}</strong><span class="st st-${esc(o.status)}">${esc(STATUS_TEXT[o.status] || o.status)}</span></div>
          <p class="mo-date">${new Date(o.createdAt).toLocaleString("vi-VN")}</p>
          <ul>${o.items.map((i) => `<li><span>${esc(i.name)} × ${i.qty}</span><span>${money(i.sum)}</span></li>`).join("")}</ul>
          <div class="mo-total"><span>Tổng cộng</span><strong>${money(o.total)}</strong></div>
          ${o.status === "da_huy" && o.cancelReason ? `<p class="mo-cancel">Lý do hủy: ${esc(o.cancelReason)}</p>` : ""}
        </div>`).join("")
      : '<div class="empty" style="padding:28px 0"><i class="ti ti-receipt-off"></i><h3>Bạn chưa có đơn hàng nào</h3><p>Các đơn đặt khi đã đăng nhập sẽ hiện ở đây.</p></div>';
    $("#modal-box .form").innerHTML = `<h2>Đơn của tôi</h2><p class="sub">Các đơn bạn đã đặt khi đăng nhập.</p>${body}`;
  } catch {
    $("#modal-box .form").innerHTML = '<h2>Đơn của tôi</h2><p class="sub">Không tải được danh sách đơn. Hãy thử lại sau.</p>';
  }
}

// Xác nhận phiên còn hiệu lực với server (token có thể đã bị thu hồi)
async function verifySession() {
  if (!auth) return;
  try {
    const res = await fetch(API + "/api/auth/me", { headers: authHeaders() });
    if (res.status === 401) { logoutLocal(); return; }
    if (res.ok) {
      const d = await res.json();
      auth.user = d.user;
      auth.role = d.role;
      save("th_auth", auth);
      renderAccount();
      syncCustomerChat();
    }
  } catch { /* server chưa chạy: giữ nguyên */ }
}

// Làm mới tồn kho sau khi đặt hàng, không nhấp nháy danh sách
async function refreshStock() {
  try {
    const res = await fetch(API + "/api/products");
    if (!res.ok) return;
    products = await res.json();
    cart = cart.filter((i) => byId(i.id));
    renderChips(); render(); renderCart();
  } catch { /* bỏ qua */ }
}

/* ================= Đặt hàng ================= */
$("#checkout-open").onclick = () => {
  if (!cart.length) { toast("Giỏ hàng đang trống"); return; }
  const total = cartTotal();
  openModal(`<form class="form" id="order-form" novalidate>
    <h2>Thông tin đặt hàng</h2>
    <p class="sub">${isCustomer() ? "Thông tin lấy từ tài khoản của bạn, có thể sửa lại." : 'Cửa hàng sẽ liên hệ xác nhận đơn qua số điện thoại. <a class="inline-link" href="login.html?next=index.html">Đăng nhập</a> để đặt nhanh hơn.'}</p>
    <div class="sum">
      ${cart.map((i) => `<div><span>${esc(byId(i.id).name)} × ${i.qty}</span><span>${money(byId(i.id).price * i.qty)}</span></div>`).join("")}
      <div class="tot"><span>Tạm tính</span><span>${money(total)}</span></div>
    </div>
    <div class="field"><label for="o-name">Họ và tên</label><input id="o-name" name="name" autocomplete="name"><span class="msg-err"></span></div>
    <div class="field"><label for="o-phone">Số điện thoại</label><input id="o-phone" name="phone" inputmode="tel" autocomplete="tel" placeholder="09xxxxxxxx"><span class="msg-err"></span></div>
    <div class="field"><label for="o-addr">Địa chỉ nhận hàng</label><textarea id="o-addr" name="address" rows="2" autocomplete="street-address"></textarea><span class="msg-err"></span></div>
    <div class="field"><label for="o-note">Ghi chú (không bắt buộc)</label><input id="o-note" name="note"></div>
    <div class="form-act"><button type="button" class="btn-ghost" data-modal-close>Quay lại</button><button class="btn-main" type="submit">Xác nhận đặt hàng</button></div>
  </form>`);
  if (isCustomer() && auth.user) {
    $("#o-name").value = auth.user.name || ""; $("#o-phone").value = auth.user.phone || ""; $("#o-addr").value = auth.user.address || "";
  }
  $("#o-name").focus();
};

document.addEventListener("submit", async (e) => {
  if (e.target.id !== "order-form") return;
  e.preventDefault();
  const f = e.target;
  const v = Object.fromEntries(new FormData(f).entries());
  let ok = true;
  const check = (name, valid, msg) => {
    const field = f.elements[name].closest(".field");
    field.classList.toggle("err", !valid);
    field.querySelector(".msg-err").textContent = valid ? "" : msg;
    if (!valid) ok = false;
  };
  check("name", v.name.trim().length >= 2, "Nhập họ và tên");
  check("phone", /^(0|\+84)\d{9,10}$/.test(v.phone.replace(/[\s.-]/g, "")), "Nhập số điện thoại hợp lệ, ví dụ 0912345678");
  check("address", v.address.trim().length >= 6, "Nhập địa chỉ nhận hàng");
  if (!ok) return;

  const btn = f.querySelector('button[type="submit"]');
  btn.textContent = "Đang gửi..."; btn.style.opacity = .6; btn.style.pointerEvents = "none";
  try {
    const res = await fetch(API + "/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({
        customer: { name: v.name.trim(), phone: v.phone.trim(), address: v.address.trim(), note: (v.note || "").trim() },
        items: cart.map((i) => ({ id: i.id, qty: i.qty })),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Không gửi được đơn hàng");
    const ids = cart.map((i) => i.id);
    cart = []; persistCart(); renderCart(); ids.forEach(refreshCardActions);
    $("#modal-box").innerHTML = `<button class="close modal-close" data-modal-close aria-label="Đóng"><i class="ti ti-x"></i></button>
      <div class="done"><i class="ti ti-circle-check"></i><h2>Đã nhận đơn hàng</h2>
      <p>Mã đơn <strong>#${esc(data.orderId)}</strong>. Cửa hàng sẽ gọi cho bạn để xác nhận sớm nhất.</p>
      <button class="btn-main" data-modal-close>Tiếp tục mua sắm</button></div>`;
    closePanels();
    refreshStock();
  } catch (err) {
    btn.textContent = "Xác nhận đặt hàng"; btn.style.opacity = 1; btn.style.pointerEvents = "";
    toast(err.message || "Có lỗi, hãy thử lại");
  }
});

/* ================= Chatbot (ghi nhớ phiên & tài khoản khách) ================= */
const CHAT_GREETING = "Xin chào! Em là trợ lý ảo của cửa hàng Đặc sản Thanh Hóa. Anh/chị cần em tư vấn món đặc sản, giá cả hay cách bảo quản nào ạ?";
const GUEST_ID_KEY = "th_chat_guest_id";
const GUEST_CHAT_KEY = "th_chat_guest";

function getGuestId() {
  let id = "";
  try { id = localStorage.getItem(GUEST_ID_KEY) || ""; } catch {}
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
    id = "g_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { localStorage.setItem(GUEST_ID_KEY, id); } catch {}
  }
  return id;
}

const custChatKey = (uid) => "th_chat_cust_" + uid;

const chatState = {
  guestId: getGuestId(),
  conversationId: null,
  messages: [],         // [{ role: "user"|"assistant", content }]
  conversations: [],
  historyOpen: false,
};

function addMsg(text, who) {
  const div = document.createElement("div");
  div.className = "msg " + who;
  div.textContent = text;
  $("#chat-body").appendChild(div);
  $("#chat-body").scrollTop = $("#chat-body").scrollHeight;
  return div;
}

function updateChatHeaderUI() {
  const statusEl = $("#chat-status");
  const histBtn = $("#chat-history-btn");
  if (isCustomer() && auth.user) {
    statusEl.textContent = "Đã lưu cho " + (auth.user.name || "Khách hàng");
    histBtn.hidden = false;
  } else {
    statusEl.textContent = "Đang ghi nhớ cuộc trò chuyện";
    histBtn.hidden = true;
    setHistoryOpen(false);
  }
}

function setHistoryOpen(open) {
  chatState.historyOpen = !!open;
  $("#chat-history-drawer").hidden = !chatState.historyOpen;
  $("#chat-body").hidden = chatState.historyOpen;
  $("#chat-suggest").hidden = chatState.historyOpen;
  $("#chat-history-btn").classList.toggle("on", chatState.historyOpen);
}

function renderChatMessages() {
  const body = $("#chat-body");
  body.innerHTML = "";
  if (!chatState.messages.length) {
    const hello = isCustomer() && auth.user && auth.user.name
      ? `Xin chào anh/chị ${auth.user.name}! Em là trợ lý ảo của Đặc sản Thanh Hóa. Anh/chị cần em tư vấn món nào hay kiểm tra đơn hàng ạ?`
      : CHAT_GREETING;
    addMsg(hello, "bot");
    return;
  }
  for (const m of chatState.messages) {
    addMsg(m.content, m.role === "user" ? "user" : "bot");
  }
}

function persistChatLocal() {
  const payload = {
    conversationId: chatState.conversationId,
    messages: chatState.messages.slice(-40),
  };
  if (isCustomer() && auth.user && auth.user.id) {
    save(custChatKey(auth.user.id), payload);
  } else {
    save(GUEST_CHAT_KEY, { messages: payload.messages });
  }
}

function loadChatLocal() {
  if (isCustomer() && auth.user && auth.user.id) {
    const cached = load(custChatKey(auth.user.id), null);
    chatState.conversationId = cached && cached.conversationId ? cached.conversationId : null;
    chatState.messages = cached && Array.isArray(cached.messages) ? cached.messages : [];
  } else {
    const cached = load(GUEST_CHAT_KEY, null);
    chatState.conversationId = null;
    chatState.messages = cached && Array.isArray(cached.messages) ? cached.messages : [];
  }
  updateChatHeaderUI();
  renderChatMessages();
}

function renderHistoryDrawer() {
  const box = $("#chat-history-drawer");
  const list = chatState.conversations || [];
  if (!list.length) {
    box.innerHTML = `<div class="empty" style="padding:36px 12px"><i class="ti ti-messages-off"></i><h3>Chưa có cuộc trò chuyện nào</h3><p>Các cuộc trò chuyện khi bạn đăng nhập sẽ được tự động lưu tại đây.</p></div>`;
    return;
  }
  box.innerHTML =
    `<div class="chat-hist-head"><span>Cuộc trò chuyện đã lưu (${list.length})</span></div>` +
    list.map((c) => {
      const on = c.id === chatState.conversationId ? " on" : "";
      const when = c.updatedAt ? new Date(c.updatedAt).toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
      return `<div class="chat-hist-item${on}" data-cid="${c.id}">
        <button type="button" class="chat-hist-open">
          <strong>${esc(c.title || "Cuộc trò chuyện")}</strong>
          <span>${esc(when)} · ${c.messageCount || 0} tin nhắn</span>
        </button>
        <button type="button" class="chat-hist-del" title="Xóa cuộc trò chuyện" aria-label="Xóa"><i class="ti ti-trash"></i></button>
      </div>`;
    }).join("");
}

async function syncCustomerChat() {
  if (!isCustomer()) return;
  updateChatHeaderUI();
  try {
    const q = chatState.conversationId ? `?conversationId=${encodeURIComponent(chatState.conversationId)}` : "";
    const res = await fetch(API + "/api/chat/state" + q, { headers: authHeaders() });
    if (res.status === 401) { logoutLocal(); return; }
    if (!res.ok) return;
    const data = await res.json();
    if (!data.authenticated) return;

    chatState.conversations = data.conversations || [];
    const guestCached = load(GUEST_CHAT_KEY, null);
    const hasGuestMsgs = guestCached && Array.isArray(guestCached.messages) && guestCached.messages.some((m) => m.role === "user");

    // Nếu khách mới trò chuyện trước lúc đăng nhập/đăng ký và tài khoản chưa có lịch sử -> chuyển cuộc trò chuyện đang nói vào tài khoản
    if (!chatState.conversations.length && hasGuestMsgs) {
      const cr = await fetch(API + "/api/chat/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ initialMessages: guestCached.messages }),
      });
      if (cr.ok) {
        const cd = await cr.json();
        try { localStorage.removeItem(GUEST_CHAT_KEY); } catch {}
        chatState.conversationId = cd.conversation.id;
        chatState.messages = cd.conversation.messages.map((m) => ({ role: m.role, content: m.content }));
        chatState.conversations = cd.conversations || [];
        persistChatLocal();
        renderChatMessages();
        return;
      }
    }

    if (data.activeConversation) {
      chatState.conversationId = data.activeConversation.id;
      chatState.messages = (data.activeConversation.messages || []).map((m) => ({ role: m.role, content: m.content }));
    } else {
      chatState.conversationId = null;
      chatState.messages = [];
    }
    persistChatLocal();
    renderChatMessages();
    if (chatState.historyOpen) renderHistoryDrawer();
  } catch { /* server chưa chạy: dùng cache localStorage */ }
}

function onChatAuthChanged() {
  chatState.conversations = [];
  loadChatLocal();
}

let chatBusy = false;

// Hỏi theo kiểu "hiện dần từng chữ"; nếu server cũ chưa có /api/chat-stream thì dùng /api/chat như trước
async function askStream(text, bubble, priorHistory) {
  const res = await fetch(API + "/api/chat-stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({
      message: text,
      conversationId: chatState.conversationId,
      sessionId: chatState.guestId,
      history: priorHistory,
    }),
  });
  if (res.status === 404) return null; // server cũ
  if (!res.ok || !res.body) throw new Error("stream " + res.status);
  const cid = Number(res.headers.get("X-Conversation-Id"));
  if (Number.isInteger(cid) && cid > 0) chatState.conversationId = cid;

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let got = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    got += dec.decode(value, { stream: true });
    bubble.classList.remove("typing");
    bubble.textContent = got;
    $("#chat-body").scrollTop = $("#chat-body").scrollHeight;
  }
  got += dec.decode();
  if (!got.trim()) throw new Error("empty");
  return got;
}

async function sendChat(text) {
  if (chatBusy) { toast("Trợ lý đang trả lời, bạn chờ một chút nhé"); return; }
  setHistoryOpen(false);
  chatBusy = true;

  const priorHistory = chatState.messages.slice(-10).map((m) => ({ role: m.role, content: m.content }));
  chatState.messages.push({ role: "user", content: text });
  persistChatLocal();

  addMsg(text, "user");
  const bubble = addMsg("Đang tra cứu...", "bot typing");
  try {
    let reply = null;
    try { reply = await askStream(text, bubble, priorHistory); }
    catch (e) { if (bubble.classList.contains("typing")) reply = null; else throw e; }

    if (reply === null) {
      const res = await fetch(API + "/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          message: text,
          conversationId: chatState.conversationId,
          sessionId: chatState.guestId,
          history: priorHistory,
        }),
      });
      const data = await res.json();
      if (data.conversationId) chatState.conversationId = data.conversationId;
      reply = data.reply || "Dạ, hệ thống hiện không phản hồi. Anh/chị vui lòng thử lại sau ạ.";
      bubble.classList.remove("typing");
      bubble.textContent = reply;
    }

    chatState.messages.push({ role: "assistant", content: reply });
    persistChatLocal();
  } catch (err) {
    console.error(err);
    bubble.classList.remove("typing");
    if (!bubble.textContent || bubble.textContent.startsWith("Đang tra cứu")) {
      bubble.textContent = "Lỗi kết nối tới hệ thống AI. Vui lòng kiểm tra lại server.";
    }
  } finally {
    chatBusy = false;
    $("#chat-body").scrollTop = $("#chat-body").scrollHeight;
  }
}

$("#chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("#chat-input").value.trim();
  if (!text) return;
  $("#chat-input").value = "";
  sendChat(text);
});

$("#chat-new-btn").addEventListener("click", async () => {
  if (chatBusy) { toast("Trợ lý đang trả lời, bạn chờ một chút nhé"); return; }
  setHistoryOpen(false);
  if (isCustomer()) {
    try {
      const res = await fetch(API + "/api/chat/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const d = await res.json();
        chatState.conversationId = d.conversation.id;
        chatState.conversations = d.conversations || [];
      } else {
        chatState.conversationId = null;
      }
    } catch {
      chatState.conversationId = null;
    }
  } else {
    const oldId = chatState.guestId;
    chatState.guestId = "g_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { localStorage.setItem(GUEST_ID_KEY, chatState.guestId); } catch {}
    fetch(API + "/api/chat/guest/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: oldId }),
    }).catch(() => {});
  }
  chatState.messages = [];
  persistChatLocal();
  renderChatMessages();
  $("#chat-input").focus();
});

$("#chat-history-btn").addEventListener("click", async () => {
  if (!isCustomer()) return;
  const next = !chatState.historyOpen;
  setHistoryOpen(next);
  if (next) {
    renderHistoryDrawer();
    try {
      const res = await fetch(API + "/api/chat/conversations", { headers: authHeaders() });
      if (res.ok) {
        chatState.conversations = await res.json();
        renderHistoryDrawer();
      }
    } catch { /* bỏ qua */ }
  }
});

$("#chat-history-drawer").addEventListener("click", async (e) => {
  const item = e.target.closest(".chat-hist-item");
  if (!item) return;
  const cid = Number(item.dataset.cid);
  if (e.target.closest(".chat-hist-del")) {
    try {
      const res = await fetch(API + "/api/chat/conversations/" + cid, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) return;
      const d = await res.json();
      chatState.conversations = d.conversations || [];
      if (chatState.conversationId === cid) {
        if (chatState.conversations.length) {
          const r2 = await fetch(API + "/api/chat/conversations/" + chatState.conversations[0].id, { headers: authHeaders() });
          if (r2.ok) {
            const c = await r2.json();
            chatState.conversationId = c.id;
            chatState.messages = (c.messages || []).map((m) => ({ role: m.role, content: m.content }));
          }
        } else {
          chatState.conversationId = null;
          chatState.messages = [];
        }
        persistChatLocal();
        renderChatMessages();
      }
      renderHistoryDrawer();
    } catch { toast("Không xóa được cuộc trò chuyện"); }
    return;
  }
  if (e.target.closest(".chat-hist-open")) {
    try {
      const res = await fetch(API + "/api/chat/conversations/" + cid, { headers: authHeaders() });
      if (!res.ok) return;
      const c = await res.json();
      chatState.conversationId = c.id;
      chatState.messages = (c.messages || []).map((m) => ({ role: m.role, content: m.content }));
      persistChatLocal();
      setHistoryOpen(false);
      renderChatMessages();
    } catch { toast("Không tải được cuộc trò chuyện"); }
  }
});

const SUGGEST = ["Món nào làm quà biếu được?", "Nem chua bảo quản thế nào?", "Gợi ý món dưới 100.000đ"];
$("#chat-suggest").innerHTML = SUGGEST.map((s) => `<button class="chip" type="button">${esc(s)}</button>`).join("");
$("#chat-suggest").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (b) sendChat(b.textContent);
});

loadChatLocal();

/* ================= Nút lên đầu trang ================= */
window.addEventListener("scroll", () => { $("#to-top").hidden = window.scrollY < 600; }, { passive: true });
$("#to-top").onclick = () => window.scrollTo({ top: 0, behavior: "smooth" });

/* ================= Khởi động ================= */
renderAccount();
verifySession();
loadProducts();
renderCart();
updateFavBadge();