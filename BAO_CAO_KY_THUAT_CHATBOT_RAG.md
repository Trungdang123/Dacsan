# Báo cáo Kỹ thuật Chatbot AI & Kiến trúc Hybrid RAG — Đặc sản Thanh Hóa

Tài liệu này tổng hợp chi tiết các thành phần kỹ thuật, bộ dữ liệu (dataset), kiến trúc RAG đa tầng, tùy biến mô hình sâu, bảng so sánh lựa chọn mô hình tiếng Việt và hệ thống độ đo kỹ thuật của chatbot.

---

## 1. Bộ dữ liệu (Dataset) & Nguồn tri thức

Hệ thống sử dụng 3 lớp dữ liệu rõ ràng thay vì chỉ dựa vào prompt đơn lẻ:

1. **Dữ liệu sản phẩm sống (`MonAn` trong `shop.db`, 50 món đặc sản)**:
   - Cung cấp thông tin chuẩn xác theo thời gian thực: tên món, nhóm món, giá bán, đơn vị, tồn kho, cờ hộp quà biếu, mô tả, hương vị, xuất xứ, cách dùng, bảo quản, hạn dùng, lưu ý dị ứng.
2. **Tài liệu tri thức miền (`backend/docs/`)**:
   - `chinh_sach_cua_hang.md`: Chính sách freeship từ 500.000đ, biểu phí giao hàng, đóng gói thùng xốp/đá gel cho hải sản đông lạnh & nem chua, thanh toán COD/chuyển khoản, chính sách đổi trả 24h.
   - `cam_nang_qua_bieu_va_bao_quan.md`: Tư vấn quà biếu theo ngân sách (<150k, 150k–350k, >350k), quy định mang chất lỏng/mắm/rượu khi đi máy bay, phân biệt các món dễ nhầm (*Mực khô vs Mực một nắng*, *Nem chua vs Nem thính*, *Bánh gai Tứ Trụ vs Bánh ít lá gai*).
   - Cắt đoạn bằng **Sliding-Window Overlap Chunking** (`size = 650 ký tự`, `overlap = 120 ký tự` trong `backend/ingest.js`) để không bị đứt ngữ cảnh ở ranh giới đoạn.
3. **Bộ dữ liệu đánh giá chuẩn (`backend/dataset/qa_eval.json`, 30 mẫu có gán nhãn)**:
   - Chia thành 8 nhóm nghiệp vụ: `greeting`, `product_fact`, `price_filter`, `gift_advice`, `comparison`, `policy_shipping`, `followup_context` (đa lượt), `customer_order`, `catalog`, `out_of_scope`.
   - Mỗi mẫu có `query`, `history` (nếu đa lượt), `expectedRoute` (`fast` | `rag_ai`), `expectedDocSubstr`, `expectedKeywords`, `referenceAnswer`.

---

## 2. Kiến trúc Hybrid RAG đa tầng & Can thiệp sâu ngoài Ollama mặc định

Thay vì chỉ gửi nguyên câu hỏi vào Ollama + vector cosine đơn giản, hệ thống được thiết kế theo pipeline 5 tầng:

1. **Bộ định tuyến nhanh có ngữ cảnh (`fast.js`)**:
   - Xử lý ngay (< 3 ms) các truy vấn xác định (giá, tồn kho, bảo quản, hạn dùng, lọc khoảng giá, quà biếu, tra cứu đơn hàng cá nhân, câu hỏi nối tiếp từ `history`) trực tiếp từ SQLite, giảm tải GPU/CPU và tránh rủi ro AI bịa số liệu.
2. **Stage 1 — Chuẩn hóa & Mở rộng truy vấn tiếng Việt (`rag.js: expandQuery`)**:
   - Chuẩn hóa chữ thường + bỏ dấu tiếng Việt (xử lý chuẩn cả chữ `Đ`/`đ`), loại bỏ stop-word nhiễu, và mở rộng từ đồng nghĩa/khẩu ngữ thương mại (vd: `ship` -> `van chuyen giao hang freeship thung xop da gel`, `hsd` -> `han dung`, `tieu duong/an kieng` -> `che dang tra thao moc`).
3. **Stage 2 — Truy xuất lai (BM25 + Dense Vector Embedding)**:
   - **BM25 (`k1 = 1.5, b = 0.75`)** trên cả unigram và bigram (trọng số bigram `1.5x`) trực tiếp trên bảng `MonAn` sống và các chunk trong `docs/`.
   - **Dense Vector Cosine (`bge-m3`)** từ `index.json` khi truy vấn cần hiểu ngữ nghĩa sâu (`topBm25 < 3.5`), với cơ chế timeout 5s và fallback an toàn để không làm treo chat hoặc đẩy model chat khỏi VRAM.
4. **Stage 3 — Hợp nhất xếp hạng RRF (Reciprocal Rank Fusion) & Business Reranking**:
   - Công thức RRF: $\text{RRF}(d) = \frac{1}{60 + \text{rank}_{\text{BM25}}(d)} + \frac{1}{60 + \text{rank}_{\text{Vec}}(d)} + \text{Bonus}(q, d)$.
   - `rerankBonus` cộng điểm ưu tiên theo ngữ cảnh nghiệp vụ: món khớp trọn tên sản phẩm, món còn hàng, món có hộp quà biếu, phân khúc giá cao cấp khi hỏi quà biếu sếp, hoặc tài liệu chính sách khi hỏi ship/COD/máy bay.
5. **Stage 4 & 5 — Tùy biến LLM sâu, Guardrail chống bịa giá & Ghi nhớ hai tầng**:
   - **Custom Modelfile (`backend/Modelfile.thanhhoa`)**: Đóng gói tham số suy luận riêng (`temperature=0.2`, `top_p=0.85`, `repeat_penalty=1.12`, `num_ctx=2048`, `num_predict=180`) và `SYSTEM` prompt tiếng Việt chuẩn hóa.
   - **Trừu tượng hóa đa nhà cung cấp (`backend/ollama.js`)**: Hỗ trợ chuyển đổi giữa `ollama` local và bất kỳ server chuẩn `openai_compatible` (vLLM, LM Studio, Gemini/OpenAI, server chạy Vistral/PhoGPT) qua biến môi trường `LLM_PROVIDER`.
   - **Post-generation Grounding Guardrail (`metrics.js: checkPriceGrounding`)**: Kiểm tra các con số tiền tệ trong câu trả lời của LLM có khớp với bảng giá `MonAn` / dữ liệu RAG hay không, tự động ghi nhận tỷ lệ Grounding.
   - **Dual-Layer Memory (`chatStore.js` + `db.js`)**: Lưu cuộc trò chuyện theo từng tài khoản khách hàng (`CuocTroChuyen`, `TinNhanChat`) trong SQLite và ghi nhớ phiên đang trò chuyện trên trình duyệt (`localStorage` + `guestSessions`).

---

## 3. So sánh lựa chọn mô hình & kiến trúc (Tại sao chọn cái này mà không chọn cái kia?)

### 3.1. So sánh Mô hình Ngôn ngữ Lớn (LLM) hỗ trợ tiếng Việt

| Tiêu chí | **Qwen 2.5 (3B / 7B)** *(Đang chọn)* | **PhoGPT-4B-Chat** (VinAI) | **Vistral-7B-Chat** | **SeaLLM-7B-v2.5** | **Llama-3.1-8B-Instruct** | **Cloud API (GPT-4o-mini / Gemini Flash)** |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tiếng Việt tự nhiên** | Rất tốt, mạch lạc, xưng hô tự nhiên | Rất tốt (huấn luyện riêng cho tiếng Việt) | Tốt (tiếp tục pretrain Mistral trên tiếng Việt) | Tốt cho nhóm ngôn ngữ ĐNÁ | Khá, đôi khi lẫn cấu trúc tiếng Anh | Xuất sắc |
| **Khả năng bám sát RAG & suy luận bảng giá** | **Rất mạnh** (hiểu bảng dữ liệu, số liệu, từ chối ngoài phạm vi chính xác) | Trung bình — dễ lạc đề hoặc lặp chữ với prompt phức tạp | Khá, nhưng tuân thủ chỉ thị chặt (strict JSON/context) kém hơn Qwen 2.5 | Khá | Tốt ở tiếng Anh, tiếng Việt hay suy diễn thêm | Rất mạnh |
| **Hỗ trợ trên Ollama / GGUF sẵn có** | **Chính thức & phổ biến**, tối ưu lượng tử hóa Q4_K_M rất tốt | Hỗ trợ hạn chế trên Ollama (phải tự convert/build GGUF từ HF) | Không có bản official trên Ollama registry, phải tự nhập GGUF | Ít bản GGUF chuẩn cập nhật | Có sẵn chính thức | Không chạy local (phụ thuộc Internet) |
| **Yêu cầu phần cứng (RAM/VRAM)** | Bản 3B ~2.2GB; bản 7B Q4 ~4.7GB (chạy mượt trên laptop/PC phổ thông) | ~3–4GB nhưng tốc độ/tối ưu inference kém hơn llama.cpp/Ollama | ~4.7–5.5GB | ~4.7GB | ~5.5GB (nặng hơn bản 7B) | 0GB local, nhưng tốn phí API & lộ dữ liệu nội bộ |
| **Chi phí & Bảo mật dữ liệu** | **0đ**, dữ liệu đơn hàng/khách hàng hoàn toàn nội bộ | 0đ, nội bộ | 0đ, nội bộ | 0đ, nội bộ | 0đ, nội bộ | Trả phí theo token, gửi dữ liệu qua bên thứ 3 |

**Kết luận chọn Qwen 2.5 (3B/7B):**
- Mặc dù **PhoGPT-4B** và **Vistral-7B** là các mô hình thuần/chuyên tiếng Việt, trong bài toán **RAG bán hàng (cần đọc chính xác giá tiền, tồn kho, so sánh điều kiện và tuân thủ nghiêm ngặt quy tắc không bịa đặt)**, **Qwen 2.5** vượt trội ở khả năng bám sát ngữ cảnh (Instruction Following & Grounded RAG), có hỗ trợ lượng tử hóa chính thức trên Ollama và chạy ổn định trên phần cứng sinh viên/cửa hàng nhỏ.
- Khi cần nâng cấp lên mô hình tiếng Việt chuyên biệt triển khai qua vLLM (như Vistral/PhoGPT) hoặc Cloud API (Gemini/GPT), tầng `LLM_PROVIDER=openai_compatible` trong `ollama.js` cho phép chuyển đổi chỉ bằng cấu hình `.env` mà không sửa code nghiệp vụ.

### 3.2. So sánh Mô hình Embedding & Cơ chế Truy xuất (Retrieval)

| Phương pháp | Ưu điểm | Nhược điểm | Quyết định |
| :--- | :--- | :--- | :--- |
| **Chỉ Vector Embedding (`all-MiniLM-L6-v2`)** | Nhẹ (~90MB) | Rất yếu với tiếng Việt và tên món địa phương | Không dùng |
| **Chỉ Vector Embedding (`bge-m3` / `vietnamese-bi-encoder`)** | Hiểu đồng nghĩa/ngữ cảnh tốt | Khớp chính xác mã/giá/tên riêng kém; trên máy 4–8GB VRAM, gọi `bge-m3` mỗi lượt chat ép Ollama **đổi model khỏi VRAM** làm chậm thêm 5–15 giây | Không dùng đơn lẻ |
| **Chỉ từ khóa đơn giản (`LIKE` / word overlap)** | Cực nhanh | Không hiểu từ đồng nghĩa (`ship`, `hsd`, `tiểu đường`) | Không đủ |
| **Hybrid RAG: Query Expansion + BM25 + BGE-M3 + RRF + Rerank** *(Đang chọn)* | Kết hợp độ chính xác tên riêng/giá của **BM25**, khả năng hiểu khẩu ngữ từ **Query Expansion**, ngữ nghĩa sâu từ **BGE-M3** (chỉ gọi khi cần) và tối ưu thứ hạng qua **RRF + Rerank** | Phức tạp hơn khi cài đặt ban đầu | **Giải pháp tối ưu** cho cả tốc độ (< 10ms) lẫn độ chính xác |

### 3.3. So sánh Hạ tầng Chạy Mô hình (Runtime)

- **Ollama (local) + Fast-Path Engine**: Dễ cài đặt trên Windows, quản lý RAM/VRAM tự động (`keep_alive`), hỗ trợ streaming và custom `Modelfile`. Khi kết hợp `fast.js`, ~60–70% câu hỏi phổ thông được trả lời trong `< 3 ms` không tốn tài nguyên LLM.
- **HuggingFace Transformers (Python)**: Cần cài PyTorch/CUDA phức tạp, tốn thêm server Python riêng, khó tối ưu GGUF trên CPU/VRAM nhỏ bằng llama.cpp/Ollama.
- **vLLM**: Tốc độ phục vụ đồng thời rất cao nhưng chủ yếu tối ưu cho Linux + GPU server VRAM lớn, không phù hợp máy Windows thông thường.

---

## 4. Hệ thống Độ đo Kỹ thuật (Technical Metrics)

Hệ thống tự động ghi log vào bảng `ChatMetrics` (`shop.db`), hiển thị trực tiếp trên trang quản trị (`/api/admin/chatbot/metrics` -> mục Nhân viên/Hệ thống) và có bộ benchmark định lượng `npm run eval` (`backend/eval.js`):

1. **Nhóm độ đo Tốc độ & Hiệu năng (Latency & Throughput)**:
   - **Avg / P50 / P95 Latency (ms)**: Thời gian phản hồi trung bình, trung vị (50%) và phân vị 95% (đảm bảo phần lớn yêu cầu không bị chậm bất thường).
   - **TTFT (Time To First Token)**: Thời gian từ lúc gửi câu hỏi đến khi ký tự đầu tiên hiện ra trên khung chat.
   - **Generation Throughput (`Tokens/s`)**: Tốc độ sinh token thực tế đo trực tiếp từ `eval_count / eval_duration` của Ollama.
   - **Fast-Path Hit Rate (%)**: Tỷ lệ câu hỏi được giải quyết tức thì bằng tầng rule/SQLite mà không cần gọi LLM.
2. **Nhóm độ đo Chất lượng Truy xuất RAG**:
   - **Hit Rate@k (Recall@k)**: $\frac{\text{Số câu tìm thấy tài liệu đúng trong top } k}{\text{Tổng số câu kiểm thử}}$ (với $k=3$).
   - **Precision@k**: Tỷ lệ tài liệu thực sự liên quan trong top $k$ kết quả trả về.
   - **MRR (Mean Reciprocal Rank)**: $\text{MRR} = \frac{1}{|Q|} \sum_{i=1}^{|Q|} \frac{1}{\text{rank}_i}$ (đo mức độ ưu tiên đưa kết quả đúng lên vị trí #1).
3. **Nhóm độ đo Độ tin cậy (Reliability & Grounding)**:
   - **Route Accuracy (%)**: Tỷ lệ phân luồng chính xác giữa `fast` và `rag_ai`.
   - **Price Grounding Rate (%)**: Tỷ lệ câu trả lời không chứa giá tiền bịa đặt ngoài dữ liệu `MonAn` và tài liệu RAG.

### Kết quả đo kiểm thực nghiệm (trên bộ 30 mẫu `qa_eval.json`, 50 sản phẩm + 2 tài liệu `docs/`):
- **Route Accuracy (Fast vs RAG+AI)**: `100.0% (30/30)`
- **Fast-Path Keyword Accuracy**: `100.0% (19/19)`
- **Fast-Path Latency (Avg / P50 / P95)**: `2.69 ms / 0.90 ms / 33.53 ms`
- **RAG Hit Rate@3 (Recall@3)**: `100.0% (19/19)`
- **RAG Precision@3**: `43.9%`
- **RAG MRR**: `0.965`
- **RAG Retrieval Latency (Avg / P50 / P95)**: `9.23 ms / 7.44 ms / 24.76 ms`

*(Có thể chạy lại bất cứ lúc nào bằng lệnh `npm run eval`, hoặc `node eval.js --live` khi Ollama đang chạy để đo thêm TTFT, Tokens/s và Price Grounding thực tế từ mô hình LLM).*
