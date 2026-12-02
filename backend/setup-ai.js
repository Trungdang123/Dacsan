// Script tự động chuẩn bị toàn bộ mô hình AI & cấu hình cho người mới clone dự án về máy.
// Chạy: npm run setup   (hoặc thêm --small nếu máy RAM < 12GB muốn dùng bản nhẹ qwen2.5:3b)
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync, spawn } = require("child_process");

const ROOT = __dirname;
const ENV_FILE = path.join(ROOT, ".env");
const ENV_EXAMPLE = path.join(ROOT, ".env.example");
const MODELFILE = path.join(ROOT, "Modelfile.thanhhoa");

function hasOllamaCli() {
  try {
    execFileSync("ollama", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function isOllamaAlive(host = "http://localhost:11434") {
  try {
    const r = await fetch(host + "/api/tags", { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function ensureOllamaRunning() {
  if (await isOllamaAlive()) return true;
  console.log("Đang khởi động dịch vụ Ollama nền...");
  const child = spawn("ollama", ["serve"], { detached: true, stdio: "ignore" });
  child.unref();
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await isOllamaAlive()) return true;
  }
  return false;
}

function runOllama(args) {
  console.log("> ollama " + args.join(" "));
  execFileSync("ollama", args, { stdio: "inherit" });
}

async function main() {
  console.log("=== THIẾT LẬP TỰ ĐỘNG MÔ HÌNH AI - ĐẶC SẢN THANH HÓA ===\n");

  // 1. Tạo .env từ .env.example nếu chưa có
  if (!fs.existsSync(ENV_FILE) && fs.existsSync(ENV_EXAMPLE)) {
    fs.copyFileSync(ENV_EXAMPLE, ENV_FILE);
    console.log("Đã tạo file backend/.env từ .env.example");
  }

  // 2. Chọn model chat phù hợp theo RAM máy (trừ khi người dùng truyền --small hoặc --7b)
  const ramGb = Math.round(os.totalmem() / (1024 ** 3));
  const useSmall = process.argv.includes("--small") || (!process.argv.includes("--7b") && ramGb < 12);
  const baseModel = useSmall ? "qwen2.5:3b" : "qwen2.5:7b";
  const embedModel = "bge-m3";
  console.log(`RAM hệ thống: ~${ramGb} GB -> Chọn model chat: ${baseModel} (có thể đổi trong .env)`);

  // 3. Kiểm tra Ollama CLI
  if (!hasOllamaCli()) {
    console.error("\n[Chưa cài Ollama]");
    console.error("Hãy tải và cài Ollama miễn phí tại: https://ollama.com/download");
    console.error("Sau khi cài xong, mở lại terminal và chạy: npm run setup");
    process.exit(1);
  }

  // 4. Đảm bảo Ollama server đang chạy
  const alive = await ensureOllamaRunning();
  if (!alive) {
    console.error("Không khởi động được Ollama server. Hãy mở ứng dụng Ollama rồi chạy lại: npm run setup");
    process.exit(1);
  }

  // 5. Tải model chat & embedding
  runOllama(["pull", baseModel]);
  runOllama(["pull", embedModel]);

  // 6. Tạo custom model thanhhoa-bot từ Modelfile.thanhhoa
  if (fs.existsSync(MODELFILE)) {
    const tmpModelfile = path.join(os.tmpdir(), "Modelfile.thanhhoa.gen");
    const raw = fs.readFileSync(MODELFILE, "utf8").replace(/^FROM\s+.+$/m, `FROM ${baseModel}`);
    fs.writeFileSync(tmpModelfile, raw, "utf8");
    runOllama(["create", "thanhhoa-bot", "-f", tmpModelfile]);
    fs.unlinkSync(tmpModelfile);
  }

  // 7. Ghi OLLAMA_MODEL=thanhhoa-bot vào .env nếu chưa cấu hình
  if (fs.existsSync(ENV_FILE)) {
    let envTxt = fs.readFileSync(ENV_FILE, "utf8");
    if (!/^OLLAMA_MODEL=/m.test(envTxt)) {
      envTxt = envTxt.trimEnd() + `\nOLLAMA_MODEL=thanhhoa-bot\nOLLAMA_EMBED_MODEL=${embedModel}\n`;
      fs.writeFileSync(ENV_FILE, envTxt, "utf8");
      console.log("Đã cấu hình OLLAMA_MODEL=thanhhoa-bot trong backend/.env");
    }
  }

  // 8. Nạp lại vector index từ database + docs/
  console.log("\nĐang tạo lại vector index (index.json) từ MonAn và docs/...");
  const { ingest } = require("./ingest");
  const n = await ingest();
  console.log(`\nHoàn tất! Đã sẵn sàng ${n} đoạn dữ liệu và mô hình AI. Chạy "npm start" để khởi động web.`);
}

main().catch((e) => {
  console.error("Lỗi thiết lập:", e.message);
  process.exit(1);
});
