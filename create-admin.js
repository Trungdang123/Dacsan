// Tạo hoặc đặt lại mật khẩu tài khoản nhân viên từ dòng lệnh (dùng khi quên mật khẩu quản lý).
//   node create-admin.js <tendangnhap> [matkhau] [quanly|nhanvien]
// Không nhập mật khẩu thì chương trình tự tạo và in ra một lần.
const { db } = require("./db");
const { hashPassword, randomPassword } = require("./security");

const [user, pw, role] = process.argv.slice(2);
if (!user) { console.log("Cách dùng: node create-admin.js <tendangnhap> [matkhau] [quanly|nhanvien]"); process.exit(1); }
const password = pw || randomPassword(12);
if (password.length < 8) { console.error("Mật khẩu cần từ 8 ký tự"); process.exit(1); }
const vaiTro = role === "nhanvien" ? "nhanvien" : "quanly";
const cur = db.prepare("SELECT MaNV FROM NhanVien WHERE TenDangNhap = ?").get(user);
if (cur) {
  db.prepare("UPDATE NhanVien SET MatKhauHash = ?, HoatDong = 1 WHERE MaNV = ?").run(hashPassword(password), cur.MaNV);
  db.prepare("DELETE FROM PhienDangNhap WHERE LoaiTK = 'nhanvien' AND MaTK = ?").run(cur.MaNV);
  console.log(`Đã đặt lại mật khẩu cho "${user}".`);
} else {
  db.prepare("INSERT INTO NhanVien (TenDangNhap, MatKhauHash, HoTen, VaiTro) VALUES (?, ?, ?, ?)").run(user, hashPassword(password), user, vaiTro);
  console.log(`Đã tạo tài khoản "${user}" (${vaiTro}).`);
}
if (!pw) console.log("Mật khẩu:", password);
