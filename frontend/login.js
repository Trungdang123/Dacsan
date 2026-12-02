let role = "khachhang";
const LABEL = { khachhang: ["Số điện thoại hoặc email", "09xxxxxxxx", "Đăng nhập khách hàng"], nhanvien: ["Tên đăng nhập nhân viên", "vd: quanly", "Đăng nhập nhân viên"] };

// Chỉ cho chuyển tới trang trong thư mục này (chặn ?next=http://trang-la)
const nextPage = () => {
  const n = new URLSearchParams(location.search).get("next") || "";
  return /^[a-z0-9_-]+\.html$/i.test(n) ? n : "";
};
const home = (r) => (r === "nhanvien" ? "admin.html" : nextPage() || "index.html");

function setRole(r) {
  role = r;
  $$(".seg button").forEach((b) => { const on = b.dataset.role === r; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
  const [label, ph, title] = LABEL[r];
  $("#l-user-label").textContent = label; $("#l-user").placeholder = ph; $("#login-title").textContent = title;
  $("#to-register-wrap").hidden = r !== "khachhang";
  showLogin();
  $("#login-err").hidden = true; $("#forgot-info").hidden = true;
}
function showLogin() { $("#login-form").hidden = false; $("#reg-form").hidden = true; }
function showReg() { $("#login-form").hidden = true; $("#reg-form").hidden = false; $("#r-name").focus(); }

$(".seg").addEventListener("click", (e) => { const b = e.target.closest("[data-role]"); if (b) setRole(b.dataset.role); });
$("#to-register").onclick = showReg;
$("#to-login").onclick = showLogin;
$(".pw-toggle").onclick = () => {
  const i = $("#l-pass"), show = i.type === "password";
  i.type = show ? "text" : "password";
  $(".pw-toggle i").className = "ti " + (show ? "ti-eye-off" : "ti-eye");
};
$("#forgot").onclick = () => {
  const p = $("#forgot-info");
  p.textContent = role === "nhanvien"
    ? "Hãy nhờ quản lý cửa hàng đặt lại mật khẩu cho bạn trong mục Nhân viên."
    : "Hãy liên hệ cửa hàng qua số điện thoại hoặc chatbot để được đặt lại mật khẩu.";
  p.hidden = false;
};

function fieldErr(input, msg) {
  const f = input.closest(".field");
  f.classList.toggle("err", !!msg);
  const m = f.querySelector(".msg-err");
  if (m) m.textContent = msg || "";
  return !msg;
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const user = $("#l-user").value.trim(), pass = $("#l-pass").value;
  const a = fieldErr($("#l-user"), user ? "" : "Nhập thông tin đăng nhập");
  const b = fieldErr($("#l-pass"), pass ? "" : "Nhập mật khẩu");
  const err = $("#login-err"); err.hidden = true;
  if (!a || !b) return;
  const btn = e.target.querySelector('button[type="submit"]');
  await busy(btn, async () => {
    btn.textContent = "Đang đăng nhập...";
    try {
      const d = await api("/api/auth/login", { method: "POST", auth: false, body: { role, username: user, password: pass, remember: $("#l-remember").checked } });
      store.set({ token: d.token, role: d.role, user: d.user, expires: d.expires });
      location.href = home(d.role);
    } catch (x) { err.textContent = x.message; err.hidden = false; $("#l-pass").select(); }
  });
});

$("#reg-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = { name: $("#r-name").value.trim(), phone: $("#r-phone").value.trim(), email: $("#r-email").value.trim(), address: $("#r-addr").value.trim(), pass: $("#r-pass").value, pass2: $("#r-pass2").value };
  const checks = [
    fieldErr($("#r-name"), v.name.length >= 2 ? "" : "Nhập họ và tên"),
    fieldErr($("#r-phone"), /^(0|\+84)\d{9,10}$/.test(v.phone.replace(/[\s.-]/g, "")) ? "" : "Số điện thoại không hợp lệ, ví dụ 0912345678"),
    fieldErr($("#r-email"), !v.email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) ? "" : "Email không hợp lệ"),
    fieldErr($("#r-pass"), v.pass.length >= 6 ? "" : "Mật khẩu cần từ 6 ký tự"),
    fieldErr($("#r-pass2"), v.pass === v.pass2 ? "" : "Mật khẩu nhập lại chưa khớp"),
  ];
  const err = $("#reg-err"); err.hidden = true;
  if (checks.includes(false)) return;
  const btn = e.target.querySelector('button[type="submit"]');
  await busy(btn, async () => {
    btn.textContent = "Đang tạo tài khoản...";
    try {
      const d = await api("/api/auth/register", { method: "POST", auth: false, body: { name: v.name, phone: v.phone, email: v.email, address: v.address, password: v.pass } });
      store.set({ token: d.token, role: d.role, user: d.user, expires: d.expires });
      location.href = home("khachhang");
    } catch (x) { err.textContent = x.message; err.hidden = false; }
  });
});

// Đã đăng nhập sẵn: hỏi tiếp tục hay đăng xuất (không tự chuyển trang để người dùng đổi được tài khoản)
(async function init() {
  const a = store.get();
  if (!a || !a.token) return;
  try {
    const me = await api("/api/auth/me");
    const box = $("#already");
    const who = me.user.name || me.user.username;
    box.innerHTML = `<span>Bạn đang đăng nhập là <strong>${esc(who)}</strong> (${me.role === "nhanvien" ? "nhân viên" : "khách hàng"}).</span>
      <div class="acts"><button class="btn-main" id="go-on">Tiếp tục</button><button class="btn-ghost" id="do-out">Đăng xuất</button></div>`;
    box.hidden = false;
    $("#go-on").onclick = () => (location.href = home(me.role));
    $("#do-out").onclick = async () => { try { await api("/api/auth/logout", { method: "POST" }); } catch { /* bỏ qua */ } store.clear(); box.hidden = true; };
  } catch { /* phiên hết hạn: api() đã xóa */ }
})();
