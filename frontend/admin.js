/* Trang quản lý cho nhân viên. Định tuyến theo #/ (inventory, dishes, orders, customers, staff) */
const STATUS = { moi: "Mới", dang_chuan_bi: "Đang chuẩn bị", dang_giao: "Đang giao", hoan_tat: "Hoàn tất", da_huy: "Đã hủy" };
const STATUS_ACT = { dang_chuan_bi: "Xác nhận, chuẩn bị hàng", dang_giao: "Giao cho vận chuyển", hoan_tat: "Đã giao xong" };
const LEDGER = { nhap: "Nhập hàng", ban: "Bán", huy_don: "Hủy đơn", kiem_ke: "Kiểm kê", dieu_chinh: "Điều chỉnh" };
const KHO = { con_hang: ["b-ok", "Còn hàng"], sap_het: ["b-low", "Sắp hết"], het_hang: ["b-out", "Hết hàng"] };
const TIER = { than_thiet: ["b-vip", "Khách thân thiết"], quen: ["b-reg", "Khách quen"], moi: ["b-new", "Khách mới"] };

const me = store.get();
let user = null;            // {name, vaiTro,...}
const isManager = () => user && user.vaiTro === "quanly";
const imgUrl = (u) => !u ? "" : /^https?:/i.test(u) ? u : u.startsWith("/") ? API + u : u;
const thumb = (u, icon = "ti-photo") => `<div class="thumb">${u ? `<img src="${esc(imgUrl(u))}" alt="" loading="lazy" onerror="this.remove()">` : `<i class="ti ${icon}"></i>`}</div>`;
const view = () => $("#view");
let pollTimer = null, gen = 0;   // gen: bỏ kết quả của trang cũ nếu người dùng đã chuyển trang

/* ---------- Khung trang ---------- */
function gotoLogin() { location.replace("login.html?next=admin.html"); }

async function boot() {
  if (!me || !me.token || me.role !== "nhanvien") return gotoLogin();
  try {
    const r = await api("/api/auth/me");
    if (r.role !== "nhanvien") return gotoLogin();
    user = r.user;
  } catch { return gotoLogin(); }
  $("#shell").hidden = false;
  $("#acct-name").textContent = user.name;
  $("#avatar").textContent = (user.name || "?").trim().split(/\s+/).pop().charAt(0).toUpperCase();
  $("#acct-role").textContent = (isManager() ? "Quản lý" : "Nhân viên") + " · " + user.username;
  $("#nav-staff").hidden = !isManager();
  window.addEventListener("hashchange", route);
  route();
  refreshBadge();
  pollTimer = setInterval(refreshBadge, 30000);
}

async function refreshBadge() {
  try {
    const s = await api("/api/admin/summary");
    const b = $("#new-badge");
    b.textContent = s.donMoi; b.hidden = !s.donMoi;
  } catch (e) { if (e.expired) gotoLogin(); }
}

function setActive(nav, title) {
  $$("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.nav === nav));
  $("#page-title").textContent = title;
  document.title = title + " · Quản lý Đặc sản Thanh Hóa";
  closeSide();
}

async function route() {
  const my = ++gen;
  const [page, arg] = (location.hash.replace(/^#\/?/, "") || "inventory").split("/");
  view().innerHTML = '<p class="loading">Đang tải...</p>';
  window.scrollTo(0, 0);
  try {
    const R = { inventory: pgInventory, dishes: pgDishes, orders: pgOrders, customers: pgCustomers, staff: pgStaff };
    if (!R[page] || (page === "staff" && !isManager())) { location.hash = "#/inventory"; return; }
    await R[page](arg, () => my === gen);
  } catch (e) {
    if (e.expired) return gotoLogin();
    if (my !== gen) return;
    view().innerHTML = `<div class="box"><p class="form-err" style="background:#FCEBEB;color:var(--red);padding:10px 12px;border-radius:10px">${esc(e.message)}</p><div class="act-row"><button class="btn-main sm" onclick="route()">Thử lại</button></div></div>`;
  }
}

/* ---------- Menu, tài khoản, hộp thoại ---------- */
function closeSide() { $("#side").classList.remove("open"); $("#scrim").hidden = true; }
$("#menu-btn").onclick = () => { $("#side").classList.add("open"); $("#scrim").hidden = false; };
$("#scrim").onclick = closeSide;
$("#acct-btn").onclick = (e) => { e.stopPropagation(); const m = $("#acct-menu"); m.hidden = !m.hidden; $("#acct-btn").setAttribute("aria-expanded", !m.hidden); };
document.addEventListener("click", (e) => { if (!e.target.closest("#acct")) $("#acct-menu").hidden = true; });
$("#logout").onclick = async () => { try { await api("/api/auth/logout", { method: "POST" }); } catch { /* bỏ qua */ } store.clear(); location.href = "login.html"; };

function openModal(html, cls = "") {
  $("#modal-box").className = "modal-box " + cls;
  $("#modal-box").innerHTML = `<button class="close modal-close" data-mclose aria-label="Đóng"><i class="ti ti-x"></i></button>` + html;
  $("#modal").hidden = false;
  const f = $("#modal-box input:not([type=hidden]), #modal-box textarea");
  if (f) f.focus();
}
const closeModal = () => { $("#modal").hidden = true; };
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal" || e.target.closest("[data-mclose]")) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeModal(); $("#acct-menu").hidden = true; } });

$("#chg-pw").onclick = () => {
  $("#acct-menu").hidden = true;
  openModal(`<form class="form" id="pw-form" novalidate><h2>Đổi mật khẩu</h2><p class="sub">Các thiết bị khác đang đăng nhập sẽ bị đăng xuất.</p>
    <div class="field"><label>Mật khẩu hiện tại</label><input type="password" name="old" autocomplete="current-password"></div>
    <div class="field"><label>Mật khẩu mới (từ 8 ký tự)</label><input type="password" name="new" autocomplete="new-password"></div>
    <div class="field"><label>Nhập lại mật khẩu mới</label><input type="password" name="new2" autocomplete="new-password"></div>
    <p class="form-err" id="pw-err" hidden style="background:#FCEBEB;color:var(--red);padding:9px 12px;border-radius:10px;margin-bottom:10px"></p>
    <div class="form-act"><button type="button" class="btn-ghost" data-mclose>Hủy</button><button class="btn-main" type="submit">Đổi mật khẩu</button></div></form>`, "sm");
};
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "pw-form") return;
  e.preventDefault();
  const f = e.target, v = Object.fromEntries(new FormData(f)), err = $("#pw-err");
  const bad = !v.old ? "Nhập mật khẩu hiện tại" : v.new.length < 8 ? "Mật khẩu mới cần từ 8 ký tự" : v.new !== v.new2 ? "Mật khẩu nhập lại chưa khớp" : "";
  if (bad) { err.textContent = bad; err.hidden = false; return; }
  await busy(f.querySelector('[type=submit]'), async () => {
    try { await api("/api/auth/change-password", { method: "POST", body: { oldPassword: v.old, newPassword: v.new } }); closeModal(); toast("Đã đổi mật khẩu"); }
    catch (x) { err.textContent = x.message; err.hidden = false; }
  });
});

/* ---------- Tiện ích ---------- */
const slug = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").toLowerCase();
function downloadCsv(name, rows) {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;   // chặn công thức Excel độc hại
  const blob = new Blob(["﻿" + rows.map((r) => r.map(q).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const statusBadge = (s) => `<span class="badge2 s-${s}">${STATUS[s] || s}</span>`;
const khoBadge = (s) => `<span class="badge2 ${KHO[s][0]}">${KHO[s][1]}</span>`;

/* =====================================================================
   KIỂM KÊ HÀNG
   ===================================================================== */
async function pgInventory(arg, alive) {
  setActive("inventory", "Kiểm kê hàng");
  const [sum, rows] = await Promise.all([api("/api/admin/summary"), api("/api/admin/inventory")]);
  if (!alive()) return;
  const st = { q: "", group: "", status: "", audit: false, tab: "list", counts: {} };
  const groups = [...new Set(rows.map((r) => r.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, "vi"));

  view().innerHTML = `
    <div class="stats">
      <div class="stat"><span>Số món</span><strong>${sum.soMon}</strong></div>
      <div class="stat"><span>Tổng tồn kho</span><strong>${sum.tongTon.toLocaleString("vi-VN")}</strong></div>
      <div class="stat"><span>Giá trị tồn</span><strong>${money(sum.giaTriTon)}</strong></div>
      <div class="stat warn"><span>Sắp hết hàng</span><strong>${sum.sapHet}</strong></div>
      <div class="stat bad"><span>Hết hàng</span><strong>${sum.hetHang}</strong></div>
    </div>
    <div class="panelbox">
      <div class="bar">
        <div class="tabs" id="inv-tabs">
          <button class="chip on" data-tab="list">Tồn kho</button><button class="chip" data-tab="log">Lịch sử kho</button><button class="chip" data-tab="audits">Các lần kiểm kê</button>
        </div>
        <span class="grow"></span>
        <button class="btn-s" id="inv-csv"><i class="ti ti-download"></i> Xuất Excel (.csv)</button>
        <button class="btn-main sm" id="audit-toggle"><i class="ti ti-clipboard-check"></i> Bắt đầu kiểm kê</button>
      </div>
      <div id="inv-body"></div>
    </div>`;

  const body = $("#inv-body");
  const filtered = () => rows.filter((r) => (!st.q || slug(r.name).includes(slug(st.q))) && (!st.group || r.group === st.group) && (!st.status || r.status === st.status));

  function drawList() {
    const list = filtered();
    body.innerHTML = `
      <div class="bar" style="border-top:0">
        <input type="search" id="inv-q" placeholder="Tìm tên món..." value="${esc(st.q)}">
        <select id="inv-g"><option value="">Tất cả nhóm</option>${groups.map((g) => `<option ${g === st.group ? "selected" : ""}>${esc(g)}</option>`).join("")}</select>
        <select id="inv-s"><option value="">Mọi trạng thái</option><option value="con_hang" ${st.status === "con_hang" ? "selected" : ""}>Còn hàng</option><option value="sap_het" ${st.status === "sap_het" ? "selected" : ""}>Sắp hết</option><option value="het_hang" ${st.status === "het_hang" ? "selected" : ""}>Hết hàng</option></select>
        <span class="sub" style="color:var(--muted);font-size:13px">${list.length} món</span>
      </div>
      <div class="table-wrap"><table class="t"><thead><tr><th>Món</th><th>Nhóm</th><th class="num">Giá</th><th class="num">Tồn sổ sách</th>${st.audit ? '<th class="num">Thực tế</th><th class="num">Chênh lệch</th>' : "<th>Trạng thái</th><th></th>"}</tr></thead><tbody>
      ${list.length ? list.map((r) => `<tr data-id="${r.id}">
        <td><div class="cellname">${thumb(r.image)}<div><b>${esc(r.name)}</b>${r.visible ? "" : ' <span class="badge2 b-off">Đang ẩn</span>'}<div class="sub">${esc(r.unit || "")}</div></div></div></td>
        <td>${esc(r.group || "")}</td><td class="num">${money(r.price)}</td><td class="num"><b>${r.stock}</b></td>
        ${st.audit ? `<td class="num"><input class="count-in" type="number" min="0" step="1" inputmode="numeric" data-count="${r.id}" data-book="${r.stock}" value="${st.counts[r.id] ?? ""}" placeholder="${r.stock}" aria-label="Số thực tế ${esc(r.name)}"></td><td class="num" data-diff="${r.id}"></td>`
          : `<td>${khoBadge(r.status)}</td><td class="actions"><button class="btn-s" data-receive="${r.id}"><i class="ti ti-plus"></i> Nhập hàng</button></td>`}</tr>`).join("") : '<tr><td colspan="6" class="empty-row">Không có món phù hợp.</td></tr>'}
      </tbody></table></div>
      ${st.audit ? `<div class="auditbar"><span id="audit-sum">Chưa nhập số nào</span><input class="in" id="audit-note" placeholder="Ghi chú kiểm kê (không bắt buộc)"><button class="btn-ghost" id="audit-cancel">Hủy</button><button class="btn-main sm" id="audit-save">Lưu kiểm kê</button></div>` : ""}`;
    if (st.audit) list.forEach((r) => updDiff(r.id));
    updAuditSum();
  }
  function updDiff(id) {
    const inp = body.querySelector(`[data-count="${id}"]`), cell = body.querySelector(`[data-diff="${id}"]`);
    if (!inp || !cell) return;
    if (inp.value === "") { cell.textContent = ""; inp.classList.remove("diff"); return; }
    const d = Number(inp.value) - Number(inp.dataset.book);
    inp.classList.toggle("diff", d !== 0);
    cell.innerHTML = d === 0 ? "0" : `<span class="${d > 0 ? "diff-pos" : "diff-neg"}">${d > 0 ? "+" : ""}${d}</span>`;
  }
  function updAuditSum() {
    const el = $("#audit-sum"); if (!el) return;
    const e = Object.entries(st.counts);
    const lech = e.filter(([id, v]) => v !== "" && Number(v) !== rows.find((r) => r.id === Number(id)).stock).length;
    el.innerHTML = e.length ? `Đã đếm <b>${e.length}</b> món, lệch <b>${lech}</b> món` : "Chưa nhập số nào";
  }

  async function drawLog() {
    body.innerHTML = '<p class="loading">Đang tải...</p>';
    const log = await api("/api/admin/inventory/log?limit=200");
    if (!alive() || st.tab !== "log") return;
    body.innerHTML = `<div class="table-wrap"><table class="t"><thead><tr><th>Thời gian</th><th>Món</th><th>Loại</th><th class="num">Số lượng</th><th class="num">Tồn trước → sau</th><th>Lý do</th><th>Nhân viên</th></tr></thead><tbody>
      ${log.length ? log.map((l) => `<tr><td>${fmtDate(l.at)}</td><td>${esc(l.dish)}</td><td>${LEDGER[l.type] || l.type}</td><td class="num ${l.qty > 0 ? "diff-pos" : "diff-neg"}">${l.qty > 0 ? "+" : ""}${l.qty}</td><td class="num">${l.before} → ${l.after}</td><td>${esc(l.reason || "")}</td><td>${esc(l.staff || (l.type === "ban" ? "Khách đặt" : ""))}</td></tr>`).join("") : '<tr><td colspan="7" class="empty-row">Chưa có biến động kho.</td></tr>'}</tbody></table></div>`;
  }
  async function drawAudits() {
    body.innerHTML = '<p class="loading">Đang tải...</p>';
    const a = await api("/api/admin/inventory/audits");
    if (!alive() || st.tab !== "audits") return;
    body.innerHTML = `<div class="table-wrap"><table class="t"><thead><tr><th>Mã</th><th>Thời gian</th><th>Nhân viên</th><th class="num">Số món đếm</th><th class="num">Số món lệch</th><th>Ghi chú</th></tr></thead><tbody>
      ${a.length ? a.map((k) => `<tr class="click" data-audit="${k.id}"><td>#${k.id}</td><td>${fmtDate(k.at)}</td><td>${esc(k.staff || "")}</td><td class="num">${k.counted}</td><td class="num">${k.diff ? `<b class="diff-neg">${k.diff}</b>` : 0}</td><td>${esc(k.note || "")}</td></tr>`).join("") : '<tr><td colspan="6" class="empty-row">Chưa có lần kiểm kê nào.</td></tr>'}</tbody></table></div>`;
  }
  function setTab(t) {
    st.tab = t;
    $$("#inv-tabs .chip").forEach((c) => c.classList.toggle("on", c.dataset.tab === t));
    $("#audit-toggle").hidden = t !== "list"; $("#inv-csv").hidden = t !== "list";
    if (t === "list") drawList(); else if (t === "log") drawLog().catch(fail); else drawAudits().catch(fail);
  }
  const fail = (e) => { if (e.expired) gotoLogin(); else toast(e.message, "err"); };

  $("#inv-tabs").onclick = (e) => { const b = e.target.closest("[data-tab]"); if (b) setTab(b.dataset.tab); };
  $("#audit-toggle").onclick = () => {
    st.audit = !st.audit; st.counts = {};
    $("#audit-toggle").innerHTML = st.audit ? '<i class="ti ti-x"></i> Thoát kiểm kê' : '<i class="ti ti-clipboard-check"></i> Bắt đầu kiểm kê';
    drawList();
  };
  $("#inv-csv").onclick = () => downloadCsv("ton-kho.csv", [["Mã", "Tên món", "Nhóm", "Đơn vị", "Giá", "Tồn kho", "Ngưỡng sắp hết", "Trạng thái", "Giá trị tồn"],
    ...filtered().map((r) => [r.id, r.name, r.group, r.unit, r.price, r.stock, r.threshold, KHO[r.status][1], r.value])]);

  body.addEventListener("input", (e) => {
    if (e.target.id === "inv-q") { st.q = e.target.value; const pos = e.target.selectionStart; drawList(); const q = $("#inv-q"); q.focus(); q.setSelectionRange(pos, pos); }
    else if (e.target.dataset.count) { st.counts[e.target.dataset.count] = e.target.value; if (e.target.value === "") delete st.counts[e.target.dataset.count]; updDiff(e.target.dataset.count); updAuditSum(); }
  });
  body.addEventListener("change", (e) => {
    if (e.target.id === "inv-g") { st.group = e.target.value; drawList(); }
    if (e.target.id === "inv-s") { st.status = e.target.value; drawList(); }
  });
  body.addEventListener("click", async (e) => {
    const rc = e.target.closest("[data-receive]");
    if (rc) return receiveModal(rows.find((r) => r.id === Number(rc.dataset.receive)));
    const au = e.target.closest("[data-audit]");
    if (au) return auditDetail(au.dataset.audit);
    if (e.target.closest("#audit-cancel")) return $("#audit-toggle").click();
    if (e.target.closest("#audit-save")) {
      const items = Object.entries(st.counts).map(([id, v]) => ({ id: Number(id), actual: Number(v) }));
      if (!items.length) return toast("Hãy nhập số thực tế ít nhất một món", "err");
      if (items.some((i) => !Number.isInteger(i.actual) || i.actual < 0)) return toast("Số thực tế phải là số nguyên từ 0 trở lên", "err");
      const lech = items.filter((i) => i.actual !== rows.find((r) => r.id === i.id).stock).length;
      if (!confirm(`Lưu kiểm kê ${items.length} món (lệch ${lech} món)? Tồn kho sẽ được cập nhật theo số thực tế.`)) return;
      await busy(e.target.closest("#audit-save"), async () => {
        try { const r = await api("/api/admin/inventory/audit", { method: "POST", body: { note: $("#audit-note").value, items } }); toast(`Đã lưu kiểm kê #${r.id}, lệch ${r.soLech} món`); route(); }
        catch (x) { fail(x); }
      });
    }
  });

  function receiveModal(r) {
    openModal(`<form class="form" id="recv-form" novalidate><h2>Nhập hàng</h2><p class="sub">${esc(r.name)} · đang tồn <b>${r.stock}</b></p>
      <div class="field"><label>Số lượng nhập thêm</label><input name="qty" type="number" min="1" step="1" inputmode="numeric"><span class="msg-err"></span></div>
      <div class="field"><label>Ghi chú (không bắt buộc)</label><input name="note" placeholder="vd: lô hàng ngày 26/11"></div>
      <div class="form-act"><button type="button" class="btn-ghost" data-mclose>Hủy</button><button class="btn-main" type="submit">Nhập kho</button></div></form>`, "sm");
    $("#recv-form").onsubmit = async (e) => {
      e.preventDefault();
      const qty = Number(e.target.qty.value), f = e.target.qty.closest(".field");
      if (!Number.isInteger(qty) || qty < 1) { f.classList.add("err"); f.querySelector(".msg-err").textContent = "Nhập số nguyên lớn hơn 0"; return; }
      await busy(e.target.querySelector("[type=submit]"), async () => {
        try { const d = await api("/api/admin/inventory/receive", { method: "POST", body: { id: r.id, qty, note: e.target.note.value } }); closeModal(); toast(`Đã nhập kho, ${r.name} còn ${d.stock}`); route(); }
        catch (x) { fail(x); }
      });
    };
  }
  async function auditDetail(id) {
    try {
      const d = await api("/api/admin/inventory/audits/" + id);
      openModal(`<div class="form"><h2>Kiểm kê #${esc(id)}</h2><div class="table-wrap" style="max-height:60vh;overflow:auto"><table class="t"><thead><tr><th>Món</th><th class="num">Sổ sách</th><th class="num">Thực tế</th><th class="num">Lệch</th></tr></thead><tbody>
        ${d.map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${x.book}</td><td class="num">${x.actual}</td><td class="num ${x.diff > 0 ? "diff-pos" : x.diff < 0 ? "diff-neg" : ""}">${x.diff > 0 ? "+" : ""}${x.diff}</td></tr>`).join("")}</tbody></table></div></div>`);
    } catch (x) { fail(x); }
  }
  setTab("list");
}

/* =====================================================================
   MÓN ĂN: danh sách + thêm/sửa
   ===================================================================== */
async function pgDishes(arg, alive) {
  if (arg) return pgDishForm(arg, alive);
  setActive("dishes", "Món ăn");
  const dishes = await api("/api/admin/dishes");
  if (!alive()) return;
  const st = { q: "", group: "" };
  const groups = [...new Set(dishes.map((d) => d.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, "vi"));
  view().innerHTML = `<div class="panelbox"><div class="bar">
      <input type="search" id="d-q" placeholder="Tìm món..."><select id="d-g"><option value="">Tất cả nhóm</option>${groups.map((g) => `<option>${esc(g)}</option>`).join("")}</select>
      <span class="grow"></span><a class="btn-main sm" href="#/dishes/new"><i class="ti ti-plus"></i> Thêm món</a></div>
      <div id="d-body"></div></div>`;
  const draw = () => {
    const list = dishes.filter((d) => (!st.q || slug(d.name).includes(slug(st.q))) && (!st.group || d.group === st.group));
    $("#d-body").innerHTML = `<div class="table-wrap"><table class="t"><thead><tr><th>Món</th><th>Nhóm</th><th class="num">Giá</th><th class="num">Tồn</th><th>Hiển thị</th><th></th></tr></thead><tbody>
      ${list.length ? list.map((d) => `<tr><td><div class="cellname">${thumb(d.image)}<div><b>${esc(d.name)}</b><div class="sub">${esc(d.unit || "")}</div></div></div></td><td>${esc(d.group || "")}</td><td class="num">${money(d.price)}</td><td class="num">${d.stock}</td>
        <td><label class="sw" style="margin:0"><input type="checkbox" data-vis="${d.id}" ${d.visible ? "checked" : ""}> <span>${d.visible ? "Đang bán" : "Đang ẩn"}</span></label></td>
        <td class="actions"><a class="btn-s" href="#/dishes/${d.id}"><i class="ti ti-pencil"></i> Sửa</a></td></tr>`).join("") : '<tr><td colspan="6" class="empty-row">Không có món phù hợp.</td></tr>'}</tbody></table></div>`;
  };
  draw();
  $("#d-q").oninput = (e) => { st.q = e.target.value; draw(); };
  $("#d-g").onchange = (e) => { st.group = e.target.value; draw(); };
  $("#d-body").addEventListener("change", async (e) => {
    const id = e.target.dataset.vis; if (!id) return;
    const d = dishes.find((x) => x.id === Number(id)), want = e.target.checked;
    try { await api(`/api/admin/dishes/${id}/visibility`, { method: "PUT", body: { visible: want } }); d.visible = want; e.target.nextElementSibling.textContent = want ? "Đang bán" : "Đang ẩn"; toast(want ? "Món đã hiện trên cửa hàng" : "Món đã ẩn khỏi cửa hàng"); }
    catch (x) { e.target.checked = !want; toast(x.message, "err"); }
  });
}

async function pgDishForm(arg, alive) {
  const isNew = arg === "new";
  setActive("dishes", isNew ? "Thêm món mới" : "Sửa món");
  const [all, d] = await Promise.all([api("/api/admin/dishes"), isNew ? Promise.resolve({ visible: true, gift: false, stock: 0, threshold: 15 }) : api("/api/admin/dishes/" + encodeURIComponent(arg))]);
  if (!alive()) return;
  const groups = [...new Set(all.map((x) => x.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, "vi"));
  const v = (k) => esc(d[k] ?? "");
  view().innerHTML = `<div class="crumb"><a href="#/dishes">Món ăn</a> <i class="ti ti-chevron-right"></i> ${isNew ? "Thêm món mới" : esc(d.name)}</div>
    <form class="box" id="dish-form" novalidate>
      <div class="formgrid">
        <div class="field full"><label for="f-name">Tên món *</label><input id="f-name" name="name" value="${v("name")}" maxlength="200"><span class="msg-err"></span></div>
        <div class="field"><label for="f-group">Nhóm món *</label><input id="f-group" name="group" list="groups" value="${v("group")}" placeholder="Chọn hoặc gõ nhóm mới"><datalist id="groups">${groups.map((g) => `<option value="${esc(g)}">`).join("")}</datalist><span class="msg-err"></span></div>
        <div class="field"><label for="f-unit">Đơn vị / quy cách</label><input id="f-unit" name="unit" value="${v("unit")}" placeholder="vd: hộp 10 cái"></div>
        <div class="field"><label for="f-price">Giá bán (đồng) *</label><input id="f-price" name="price" type="number" min="0" step="1000" inputmode="numeric" value="${v("price")}"><span class="msg-err"></span></div>
        <div class="field"><label for="f-stock">Tồn kho</label><input id="f-stock" name="stock" type="number" min="0" step="1" inputmode="numeric" value="${v("stock")}"><small>${isNew ? "Số lượng ban đầu, được ghi vào lịch sử kho." : "Đổi số này sẽ được ghi vào lịch sử kho (điều chỉnh)."}</small><span class="msg-err"></span></div>
        <div class="field"><label for="f-th">Báo sắp hết khi tồn ≤</label><input id="f-th" name="threshold" type="number" min="0" step="1" value="${v("threshold")}"><span class="msg-err"></span></div>
        <div class="field"><label for="f-shelf">Hạn dùng (số ngày)</label><input id="f-shelf" name="shelfLife" type="number" min="0" step="1" value="${v("shelfLife")}"><span class="msg-err"></span></div>
        <div class="field full"><label>Hình ảnh</label>
          <div class="imgbox"><div class="imgprev" id="img-prev">${d.image ? `<img src="${esc(imgUrl(d.image))}" alt="">` : '<i class="ti ti-photo"></i>'}</div>
            <div style="flex:1;display:grid;gap:8px"><div><label class="btn-s" style="display:inline-block;cursor:pointer"><i class="ti ti-upload"></i> Tải ảnh lên<input id="f-file" type="file" accept="image/jpeg,image/png,image/webp" hidden></label> <small>JPG, PNG hoặc WebP, tối đa 2MB</small></div>
              <input class="in" style="border-radius:10px;width:100%" id="f-image" name="image" value="${v("image")}" placeholder="hoặc dán đường dẫn ảnh (vd: images/nem-chua.jpg)"><span class="msg-err" style="color:var(--red);font-size:12px"></span></div></div></div>
        <div class="field full"><label for="f-desc">Mô tả</label><textarea id="f-desc" name="desc" maxlength="1000">${v("desc")}</textarea></div>
        <div class="field"><label for="f-flavor">Hương vị</label><input id="f-flavor" name="flavor" value="${v("flavor")}"></div>
        <div class="field"><label for="f-origin">Xuất xứ</label><input id="f-origin" name="origin" value="${v("origin")}"></div>
        <div class="field"><label for="f-usage">Cách dùng</label><input id="f-usage" name="usage" value="${v("usage")}"></div>
        <div class="field"><label for="f-storage">Bảo quản</label><input id="f-storage" name="storage" value="${v("storage")}"></div>
        <div class="field full"><label for="f-allergy">Lưu ý dị ứng</label><input id="f-allergy" name="allergy" value="${v("allergy")}"></div>
        <div class="full"><label class="sw"><input type="checkbox" name="gift" ${d.gift ? "checked" : ""}> Có hộp làm quà biếu</label>
          <label class="sw"><input type="checkbox" name="visible" ${d.visible ? "checked" : ""}> Hiển thị trên cửa hàng (bỏ chọn để ngừng bán)</label></div>
      </div>
      <p class="form-err" id="dish-err" hidden style="background:#FCEBEB;color:var(--red);padding:9px 12px;border-radius:10px;margin-bottom:10px"></p>
      <div class="formbar">${!isNew && isManager() ? '<button type="button" class="btn-danger" id="dish-del" style="margin-right:auto"><i class="ti ti-trash"></i> Xóa món</button>' : ""}
        <a class="btn-ghost" href="#/dishes">Hủy</a><button class="btn-main" type="submit">${isNew ? "Thêm món" : "Lưu thay đổi"}</button></div>
    </form>`;

  const form = $("#dish-form");
  const setErr = (name, msg) => { const el = form.elements[name]; if (!el) return true; const f = el.closest(".field"); f.classList.toggle("err", !!msg); const m = f.querySelector(".msg-err"); if (m) m.textContent = msg || ""; return !msg; };
  const prev = () => { const u = $("#f-image").value.trim(); $("#img-prev").innerHTML = u ? `<img src="${esc(imgUrl(u))}" alt="" onerror="this.parentNode.innerHTML='<i class=\\'ti ti-photo-off\\'></i>'">` : '<i class="ti ti-photo"></i>'; };
  $("#f-image").addEventListener("change", prev);
  $("#f-file").onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return toast("Chỉ nhận ảnh JPG, PNG hoặc WebP", "err");
    if (file.size > 2 * 1024 * 1024) return toast("Ảnh quá lớn, tối đa 2MB", "err");
    const rd = new FileReader();
    rd.onload = async () => {
      try { const r = await api("/api/admin/upload-image", { method: "POST", body: { dataUrl: rd.result } }); $("#f-image").value = r.url; prev(); toast("Đã tải ảnh lên"); }
      catch (x) { toast(x.message, "err"); }
    };
    rd.readAsDataURL(file);
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const x = Object.fromEntries(new FormData(form));
    const int = (s) => s === "" || /^\d+$/.test(String(s).trim());
    const checks = [
      setErr("name", x.name.trim().length >= 2 ? "" : "Tên món cần ít nhất 2 ký tự"),
      setErr("group", x.group.trim() ? "" : "Chọn hoặc nhập nhóm món"),
      setErr("price", x.price !== "" && Number(x.price) >= 0 ? "" : "Nhập giá bán hợp lệ"),
      setErr("stock", int(x.stock) ? "" : "Tồn kho là số nguyên từ 0"),
      setErr("threshold", int(x.threshold) ? "" : "Nhập số nguyên từ 0"),
      setErr("shelfLife", int(x.shelfLife) ? "" : "Nhập số ngày nguyên"),
    ];
    const err = $("#dish-err"); err.hidden = true;
    if (checks.includes(false)) return toast("Hãy kiểm tra các ô báo đỏ", "err");
    const body = { ...x, price: Number(x.price), stock: x.stock === "" ? 0 : Number(x.stock), threshold: x.threshold === "" ? 15 : Number(x.threshold), gift: !!x.gift, visible: !!x.visible };
    await busy(form.querySelector("[type=submit]"), async () => {
      try {
        if (isNew) await api("/api/admin/dishes", { method: "POST", body }); else await api("/api/admin/dishes/" + d.id, { method: "PUT", body });
        toast(isNew ? "Đã thêm món mới" : "Đã lưu thay đổi"); location.hash = "#/dishes";
      } catch (ex) { if (ex.expired) return gotoLogin(); err.textContent = ex.message; err.hidden = false; err.scrollIntoView({ block: "center" }); }
    });
  });
  const del = $("#dish-del");
  if (del) del.onclick = async () => {
    if (!confirm(`Xóa vĩnh viễn món "${d.name}"? Không thể hoàn tác.`)) return;
    try { await api("/api/admin/dishes/" + d.id, { method: "DELETE" }); toast("Đã xóa món"); location.hash = "#/dishes"; }
    catch (ex) { const err = $("#dish-err"); err.textContent = ex.message; err.hidden = false; }
  };
}

/* =====================================================================
   ĐƠN ĐẶT HÀNG
   ===================================================================== */
async function pgOrders(arg, alive) {
  if (arg) return pgOrderDetail(arg, alive);
  setActive("orders", "Đơn đặt hàng");
  const st = { status: sessionStorage.getItem("adm_ostatus") || "", q: "" };
  view().innerHTML = `<div class="panelbox"><div class="bar"><div class="tabs" id="o-tabs"></div><span class="grow"></span><input type="search" id="o-q" placeholder="Mã đơn, tên hoặc số điện thoại"></div><div id="o-body"></div></div>`;
  async function load() {
    const qs = new URLSearchParams(); if (st.status) qs.set("status", st.status); if (st.q) qs.set("q", st.q);
    const d = await api("/api/admin/orders?" + qs);
    if (!alive()) return;
    $("#o-tabs").innerHTML = [["", "Tất cả", d.counts.all], ...Object.entries(STATUS).map(([k, l]) => [k, l, d.counts[k]])].map(([k, l, n]) => `<button class="chip ${st.status === k ? "on" : ""}" data-s="${k}">${l} <b>${n || 0}</b></button>`).join("");
    $("#o-body").innerHTML = `<div class="table-wrap"><table class="t"><thead><tr><th>Mã đơn</th><th>Khách hàng</th><th>Thời gian</th><th class="num">Số món</th><th class="num">Tổng tiền</th><th>Trạng thái</th></tr></thead><tbody>
      ${d.orders.length ? d.orders.map((o) => `<tr class="click" data-o="${o.id}"><td><b>#${o.id}</b></td><td>${esc(o.name)}<div class="sub">${esc(o.phone)}</div></td><td>${fmtDate(o.createdAt)}</td><td class="num">${o.itemCount}</td><td class="num"><b>${money(o.total)}</b></td><td>${statusBadge(o.status)}</td></tr>`).join("") : '<tr><td colspan="6" class="empty-row">Không có đơn hàng phù hợp.</td></tr>'}</tbody></table></div>`;
  }
  await load();
  $("#o-tabs").onclick = (e) => { const b = e.target.closest("[data-s]"); if (!b) return; st.status = b.dataset.s; try { sessionStorage.setItem("adm_ostatus", st.status); } catch { /* bỏ qua */ } load().catch((x) => toast(x.message, "err")); };
  let t; $("#o-q").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); load().catch((x) => toast(x.message, "err")); }, 250); };
  $("#o-body").onclick = (e) => { const r = e.target.closest("[data-o]"); if (r) location.hash = "#/orders/" + r.dataset.o; };
}

async function pgOrderDetail(id, alive) {
  setActive("orders", "Đơn #" + id);
  const o = await api("/api/admin/orders/" + encodeURIComponent(id));
  if (!alive()) return;
  setActive("orders", "Đơn #" + o.id);
  view().innerHTML = `<div class="crumb"><a href="#/orders">Đơn đặt hàng</a> <i class="ti ti-chevron-right"></i> #${o.id}</div>
    <div class="cols"><div style="display:grid;gap:16px">
      <div class="box"><h3>Món đã đặt</h3><div class="table-wrap"><table class="t"><thead><tr><th>Món</th><th class="num">Đơn giá</th><th class="num">SL</th><th class="num">Thành tiền</th></tr></thead><tbody>
        ${o.items.map((i) => `<tr><td>${esc(i.name)}<div class="sub">${esc(i.unit || "")}</div></td><td class="num">${money(i.price)}</td><td class="num">${i.qty}</td><td class="num">${money(i.sum)}</td></tr>`).join("")}
        <tr><td colspan="3" class="num"><b>Tổng cộng</b></td><td class="num"><b style="color:var(--red);font-size:16px">${money(o.total)}</b></td></tr></tbody></table></div></div>
      <div class="box"><h3>Lịch sử xử lý</h3><ul class="timeline">${o.history.map((h) => `<li><b>${h.from ? `${STATUS[h.from]} → ` : ""}${STATUS[h.to]}</b>${h.note ? ` · ${esc(h.note)}` : ""}<small>${fmtDate(h.at)}${h.staff ? " · " + esc(h.staff) : ""}</small></li>`).join("")}</ul></div></div>
      <div style="display:grid;gap:16px"><div class="box"><h3>Trạng thái</h3><p>${statusBadge(o.status)}</p>${o.cancelReason ? `<p class="sub" style="color:var(--muted);margin-top:6px">Lý do hủy: ${esc(o.cancelReason)}</p>` : ""}
        <div class="act-row" id="o-acts">${o.next.map((n) => n === "da_huy" ? '<button class="btn-danger" data-to="da_huy">Hủy đơn</button>' : `<button class="btn-main sm" data-to="${n}">${STATUS_ACT[n] || STATUS[n]}</button>`).join("") || '<span class="sub" style="color:var(--muted)">Đơn đã kết thúc.</span>'}</div></div>
      <div class="box"><h3>Người nhận</h3><dl class="kv"><dt>Họ tên</dt><dd>${esc(o.name)}</dd><dt>Điện thoại</dt><dd><a href="tel:${esc(o.phone)}" style="color:var(--green);font-weight:600">${esc(o.phone)}</a></dd><dt>Địa chỉ</dt><dd>${esc(o.address)}</dd><dt>Ghi chú</dt><dd>${esc(o.note || "Không có")}</dd><dt>Đặt lúc</dt><dd>${fmtDate(o.createdAt)}</dd>${o.handledBy ? `<dt>Xử lý bởi</dt><dd>${esc(o.handledBy)}</dd>` : ""}</dl>
        ${o.customerId ? `<div class="act-row"><a class="btn-s" href="#/customers/${o.customerId}">Xem hồ sơ khách</a></div>` : ""}</div></div></div>`;
  $("#o-acts").onclick = async (e) => {
    const b = e.target.closest("[data-to]"); if (!b) return;
    let note = "";
    if (b.dataset.to === "da_huy") { note = prompt("Lý do hủy đơn (không bắt buộc). Hàng trong đơn sẽ được cộng lại vào kho."); if (note === null) return; }
    await busy(b, async () => {
      try { await api(`/api/admin/orders/${o.id}/status`, { method: "PATCH", body: { status: b.dataset.to, note } }); toast("Đã cập nhật trạng thái đơn"); refreshBadge(); route(); }
      catch (x) { if (x.expired) return gotoLogin(); toast(x.message, "err"); if (x.status === 409) route(); }
    });
  };
}

/* =====================================================================
   KHÁCH HÀNG
   ===================================================================== */
async function pgCustomers(arg, alive) {
  if (arg) return pgCustomerDetail(arg, alive);
  setActive("customers", "Thông tin khách hàng");
  let all = await api("/api/admin/customers");
  if (!alive()) return;
  const st = { q: "", tier: "" };
  view().innerHTML = `<div class="stats" id="c-stats"></div><div class="panelbox"><div class="bar"><input type="search" id="c-q" placeholder="Tìm tên, số điện thoại, email"><select id="c-t"><option value="">Mọi loại khách</option><option value="than_thiet">Khách thân thiết</option><option value="quen">Khách quen</option><option value="moi">Khách mới</option></select><span class="grow"></span><button class="btn-s" id="c-csv"><i class="ti ti-download"></i> Xuất Excel (.csv)</button></div><div id="c-body"></div></div>`;
  const list = () => all.filter((c) => (!st.tier || c.tier === st.tier));
  $("#c-stats").innerHTML = `<div class="stat"><span>Tổng khách hàng</span><strong>${all.length}</strong></div><div class="stat"><span>Có tài khoản</span><strong>${all.filter((c) => c.hasAccount).length}</strong></div><div class="stat"><span>Khách thân thiết</span><strong>${all.filter((c) => c.tier === "than_thiet").length}</strong></div><div class="stat"><span>Tổng chi tiêu</span><strong>${money(all.reduce((s, c) => s + c.totalSpent, 0))}</strong></div>`;
  const draw = () => {
    const l = list();
    $("#c-body").innerHTML = `<div class="table-wrap"><table class="t"><thead><tr><th>Khách hàng</th><th>Liên hệ</th><th class="num">Số đơn</th><th class="num">Tổng chi tiêu</th><th>Đơn gần nhất</th><th>Loại</th></tr></thead><tbody>
      ${l.length ? l.map((c) => `<tr class="click" data-c="${c.id}"><td><b>${esc(c.name)}</b>${c.hasAccount ? ' <span class="badge2 b-reg">Có tài khoản</span>' : ""}</td><td>${esc(c.phone)}<div class="sub">${esc(c.email || "")}</div></td><td class="num">${c.orderCount}</td><td class="num">${money(c.totalSpent)}</td><td>${fmtDay(c.lastOrderAt) || '<span class="sub">Chưa có</span>'}</td><td><span class="badge2 ${TIER[c.tier][0]}">${TIER[c.tier][1]}</span></td></tr>`).join("") : '<tr><td colspan="6" class="empty-row">Không có khách hàng phù hợp.</td></tr>'}</tbody></table></div>`;
  };
  draw();
  let t; $("#c-q").oninput = (e) => { clearTimeout(t); t = setTimeout(async () => { try { all = await api("/api/admin/customers" + (e.target.value.trim() ? "?q=" + encodeURIComponent(e.target.value.trim()) : "")); if (alive()) draw(); } catch (x) { toast(x.message, "err"); } }, 250); };
  $("#c-t").onchange = (e) => { st.tier = e.target.value; draw(); };
  $("#c-body").onclick = (e) => { const r = e.target.closest("[data-c]"); if (r) location.hash = "#/customers/" + r.dataset.c; };
  $("#c-csv").onclick = () => downloadCsv("khach-hang.csv", [["Mã", "Họ tên", "Điện thoại", "Email", "Địa chỉ", "Số đơn", "Tổng chi tiêu", "Loại", "Có tài khoản"], ...list().map((c) => [c.id, c.name, c.phone, c.email, c.address, c.orderCount, c.totalSpent, TIER[c.tier][1], c.hasAccount ? "Có" : "Không"])]);
}

async function pgCustomerDetail(id, alive) {
  setActive("customers", "Khách hàng");
  const c = await api("/api/admin/customers/" + encodeURIComponent(id));
  if (!alive()) return;
  setActive("customers", c.name);
  view().innerHTML = `<div class="crumb"><a href="#/customers">Khách hàng</a> <i class="ti ti-chevron-right"></i> ${esc(c.name)}</div>
    <div class="stats"><div class="stat"><span>Số đơn</span><strong>${c.orderCount}</strong></div><div class="stat"><span>Tổng chi tiêu</span><strong>${money(c.totalSpent)}</strong></div><div class="stat"><span>Đơn gần nhất</span><strong style="font-size:16px">${fmtDay(c.lastOrderAt) || "Chưa có"}</strong></div><div class="stat"><span>Phân loại</span><strong style="font-size:16px"><span class="badge2 ${TIER[c.tier][0]}">${TIER[c.tier][1]}</span></strong></div></div>
    <div class="cols"><div class="box"><h3>Lịch sử đơn hàng</h3><div class="table-wrap"><table class="t"><thead><tr><th>Mã đơn</th><th>Thời gian</th><th class="num">Tổng tiền</th><th>Trạng thái</th></tr></thead><tbody>
      ${c.orders.length ? c.orders.map((o) => `<tr class="click" data-o="${o.id}"><td><b>#${o.id}</b></td><td>${fmtDate(o.createdAt)}</td><td class="num">${money(o.total)}</td><td>${statusBadge(o.status)}</td></tr>`).join("") : '<tr><td colspan="4" class="empty-row">Chưa có đơn hàng.</td></tr>'}</tbody></table></div>
      ${c.topGroups.length ? `<p class="sub" style="margin-top:10px;color:var(--muted)">Hay mua: ${c.topGroups.map(esc).join(", ")}</p>` : ""}</div>
    <form class="box" id="c-form" novalidate><h3>Thông tin khách</h3>
      <div class="field"><label>Họ và tên</label><input name="name" value="${esc(c.name)}"></div>
      <div class="field"><label>Số điện thoại</label><input value="${esc(c.phone)}" disabled><small>Số điện thoại là mã định danh, không sửa được.</small></div>
      <div class="field"><label>Email</label><input name="email" type="email" value="${esc(c.email || "")}"></div>
      <div class="field"><label>Địa chỉ</label><input name="address" value="${esc(c.address || "")}"></div>
      <div class="field"><label>Ghi chú nội bộ</label><textarea name="note" placeholder="vd: thích nem chua cay, hay mua quà biếu">${esc(c.note || "")}</textarea></div>
      <p class="sub" style="color:var(--muted);font-size:12px;margin-bottom:10px">Khách từ ${fmtDay(c.createdAt)} · ${c.hasAccount ? "đã có tài khoản" : "chưa có tài khoản"}</p>
      <button class="btn-main sm" type="submit">Lưu thông tin</button></form></div>`;
  view().querySelector("tbody").onclick = (e) => { const r = e.target.closest("[data-o]"); if (r) location.hash = "#/orders/" + r.dataset.o; };
  $("#c-form").onsubmit = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    if (v.name.trim().length < 2) return toast("Nhập họ và tên", "err");
    await busy(e.target.querySelector("[type=submit]"), async () => {
      try { await api("/api/admin/customers/" + c.id, { method: "PUT", body: v }); toast("Đã lưu thông tin khách"); }
      catch (x) { if (x.expired) return gotoLogin(); toast(x.message, "err"); }
    });
  };
}

/* =====================================================================
   NHÂN VIÊN (chỉ quản lý)
   ===================================================================== */
async function pgStaff(arg, alive) {
  setActive("staff", "Tài khoản nhân viên");
  const [list, metrics] = await Promise.all([
    api("/api/admin/staff"),
    api("/api/admin/chatbot/metrics").catch(() => null),
  ]);
  if (!alive()) return;
  const renderMetrics = (m) => {
    if (!m) return '<p class="sub" style="color:var(--muted)">Chưa tải được chỉ số kỹ thuật.</p>';
    const eng = m.engine || {};
    const lat = m.latency || {};
    const llm = m.llm || {};
    const rg = m.rag || {};
    return `<div class="stats" style="margin-bottom:12px">
        <div class="stat"><span>Tổng lượt hỏi</span><strong>${m.sampleSize || 0}</strong></div>
        <div class="stat"><span>Tỷ lệ Fast-Path</span><strong>${m.fastPathHitRate || 0}%</strong></div>
        <div class="stat"><span>Độ trễ TB / P95</span><strong>${lat.avgMs || 0} / ${lat.p95Ms || 0} ms</strong></div>
        <div class="stat"><span>Grounding (không bịa giá)</span><strong>${m.groundingRate ?? 100}%</strong></div>
      </div>
      <p class="sub" style="color:var(--muted);font-size:12px">
        Engine: <b>${esc(eng.provider || "ollama")}</b> (${esc(eng.model || "")}) ·
        RAG TB: <b>${rg.avgSearchMs || 0} ms</b> ·
        AI TTFT TB: <b>${llm.avgTtftMs || 0} ms</b> ·
        Tốc độ sinh: <b>${llm.avgTokPerSec || 0} tok/s</b> ·
        Fast: ${m.byRoute?.fast || 0}, Cache: ${m.byRoute?.cache || 0}, AI: ${m.byRoute?.ai || 0}
      </p>`;
  };
  view().innerHTML = `<div class="panelbox"><div class="bar"><span class="grow"></span><button class="btn-main sm" id="s-add"><i class="ti ti-user-plus"></i> Thêm nhân viên</button></div>
    <div class="table-wrap"><table class="t"><thead><tr><th>Nhân viên</th><th>Tên đăng nhập</th><th>Vai trò</th><th>Đăng nhập gần nhất</th><th>Trạng thái</th><th></th></tr></thead><tbody>
    ${list.map((s) => `<tr><td><b>${esc(s.name)}</b><div class="sub">${esc(s.phone || "")}</div></td><td>${esc(s.username)}</td><td>${s.role === "quanly" ? "Quản lý" : "Nhân viên"}</td><td>${fmtDate(s.lastLoginAt) || '<span class="sub">Chưa đăng nhập</span>'}</td><td>${s.active ? '<span class="badge2 b-ok">Hoạt động</span>' : '<span class="badge2 b-out">Đã khóa</span>'}</td>
      <td class="actions"><button class="btn-s" data-edit="${s.id}">Sửa</button> <button class="btn-s" data-reset="${s.id}">Đặt lại mật khẩu</button></td></tr>`).join("")}</tbody></table></div></div>
    <div class="box"><div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px"><h3 style="margin:0">Chỉ số kỹ thuật Chatbot & Hybrid RAG</h3><button class="btn-s" id="metrics-refresh"><i class="ti ti-chart-bar"></i> Làm mới chỉ số</button></div>
      <div id="chatbot-metrics">${renderMetrics(metrics)}</div></div>
    <div class="box"><h3>Cập nhật dữ liệu cho chatbot</h3><p class="sub" style="color:var(--muted);margin-bottom:10px">Sau khi sửa nhiều món hoặc thêm tài liệu vào docs/, bấm để chatbot tạo lại vector index (cần Ollama đang chạy). Giá, tồn kho và tài liệu Markdown luôn được Hybrid BM25 đọc trực tiếp.</p><button class="btn-s" id="reindex"><i class="ti ti-refresh"></i> Cập nhật chatbot</button></div>`;

  const form = (s) => `<form class="form" id="staff-form" novalidate><h2>${s ? "Sửa nhân viên" : "Thêm nhân viên"}</h2>
    <div class="field"><label>Tên đăng nhập${s ? "" : " *"}</label><input name="username" value="${esc(s ? s.username : "")}" ${s ? "disabled" : ""} placeholder="chữ không dấu, vd: nv.lan"></div>
    <div class="field"><label>Họ và tên *</label><input name="name" value="${esc(s ? s.name : "")}"></div>
    <div class="field"><label>Số điện thoại</label><input name="phone" value="${esc(s ? s.phone || "" : "")}"></div>
    <div class="field"><label>Vai trò</label><select name="role" class="in" style="border-radius:10px"><option value="nhanvien" ${s && s.role === "nhanvien" || !s ? "selected" : ""}>Nhân viên (kho, đơn, khách, món)</option><option value="quanly" ${s && s.role === "quanly" ? "selected" : ""}>Quản lý (thêm xóa món, quản lý nhân viên)</option></select></div>
    ${s ? `<label class="sw"><input type="checkbox" name="active" ${s.active ? "checked" : ""}> Cho phép đăng nhập</label>` : '<div class="field"><label>Mật khẩu (để trống: hệ thống tự tạo)</label><input name="password" type="text" autocomplete="off" placeholder="từ 8 ký tự"></div>'}
    <p class="form-err" id="staff-err" hidden style="background:#FCEBEB;color:var(--red);padding:9px 12px;border-radius:10px;margin-bottom:10px"></p>
    <div class="form-act"><button type="button" class="btn-ghost" data-mclose>Hủy</button><button class="btn-main" type="submit">Lưu</button></div></form>`;
  const showPw = (title, name, pw) => openModal(`<div class="form"><h2>${title}</h2><p class="sub">Tài khoản: <b>${esc(name)}</b></p><div class="pwbox">Mật khẩu: <code>${esc(pw)}</code></div><p class="sub">Hãy ghi lại và gửi cho nhân viên ngay, mật khẩu này sẽ không hiển thị lại.</p><div class="form-act"><button class="btn-main" data-mclose>Đã ghi lại</button></div></div>`, "sm");

  $("#s-add").onclick = () => {
    openModal(form(null), "sm");
    $("#staff-form").onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(e.target)), err = $("#staff-err");
      await busy(e.target.querySelector("[type=submit]"), async () => {
        try { const r = await api("/api/admin/staff", { method: "POST", body: v }); closeModal(); route(); if (r.password) showPw("Đã tạo tài khoản", v.username, r.password); else toast("Đã tạo tài khoản"); }
        catch (x) { err.textContent = x.message; err.hidden = false; }
      });
    };
  };
  $("#view").onclick = async (e) => {
    const ed = e.target.closest("[data-edit]"), rs = e.target.closest("[data-reset]");
    if (ed) {
      const s = list.find((x) => x.id === Number(ed.dataset.edit));
      openModal(form(s), "sm");
      $("#staff-form").onsubmit = async (ev) => {
        ev.preventDefault();
        const v = Object.fromEntries(new FormData(ev.target)), err = $("#staff-err");
        await busy(ev.target.querySelector("[type=submit]"), async () => {
          try { await api("/api/admin/staff/" + s.id, { method: "PUT", body: { name: v.name, phone: v.phone, role: v.role, active: !!v.active } }); closeModal(); toast("Đã lưu"); route(); }
          catch (x) { err.textContent = x.message; err.hidden = false; }
        });
      };
    } else if (rs) {
      const s = list.find((x) => x.id === Number(rs.dataset.reset));
      if (!confirm(`Đặt lại mật khẩu cho ${s.name}? Nhân viên sẽ bị đăng xuất khỏi mọi thiết bị.`)) return;
      try { const r = await api(`/api/admin/staff/${s.id}/reset-password`, { method: "POST", body: {} }); showPw("Đã đặt lại mật khẩu", s.username, r.password); }
      catch (x) { toast(x.message, "err"); }
    } else if (e.target.closest("#metrics-refresh")) {
      const b = e.target.closest("#metrics-refresh");
      await busy(b, async () => {
        try { $("#chatbot-metrics").innerHTML = renderMetrics(await api("/api/admin/chatbot/metrics")); toast("Đã cập nhật chỉ số"); }
        catch (x) { toast(x.message, "err"); }
      });
    } else if (e.target.closest("#reindex")) {
      const b = e.target.closest("#reindex");
      await busy(b, async () => { b.textContent = "Đang cập nhật..."; try { const r = await api("/api/admin/chatbot/reindex", { method: "POST", body: {} }); toast(`Chatbot đã đọc lại ${r.count} đoạn dữ liệu`); } catch (x) { toast(x.message, "err"); } });
    }
  };
}

boot();
