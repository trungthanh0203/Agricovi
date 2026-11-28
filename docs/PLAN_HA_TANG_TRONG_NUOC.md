# Kế hoạch: đưa máy chủ và cơ sở dữ liệu về Việt Nam

Ngày soạn: 28/11/2026. Dùng chung APP và WEB. **Mới là kế hoạch, chưa đổi mã, chưa dựng máy.** Giá và quy định lấy từ tìm kiếm ngày soạn, phải hỏi lại nhà cung cấp và luật sư trước khi quyết.

## 1. Kết luận ngắn

- **Làm được, không phải viết lại phần mềm.** Tự vận hành **Supabase mã nguồn mở bằng Docker** trên máy chủ đám mây trong nước: giữ nguyên CSDL, 237 migration, phân quyền RLS, đăng nhập, kho ảnh, hàm máy chủ.
- **Phải thuê máy chủ có toàn quyền (cloud server / VPS)**. Hosting chia sẻ (cPanel) không chạy được.
- **Không rẻ hơn hiện nay** và thêm việc vận hành (cập nhật, sao lưu, trực sự cố). Chỉ chuyển khi có lý do thật: luật, khách hàng hoặc hồ sơ thầu yêu cầu, hoặc muốn truy cập ổn định trong nước.

## 2. Pháp lý (hỏi luật sư để xác nhận)

| Quy định | Điểm liên quan |
|---|---|
| Luật An ninh mạng 116/2025/QH15 (hiệu lực 01/07/2026), Nghị định 53/2022 | Dịch vụ trên Internet phải lưu dữ liệu người dùng và nhật ký hệ thống tại Việt Nam (nhật ký tối thiểu 12 tháng, dữ liệu tối thiểu 24 tháng). Chưa thấy nghị định mới thay NĐ 53 |
| Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15, Nghị định 356/2025 | Đưa dữ liệu ra ngoài (kể cả đám mây ở nước ngoài) phải lập **hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới**, nộp trong 60 ngày từ lần chuyển đầu. App có dữ liệu **khuôn mặt, vị trí** (loại nhạy cảm) nên đừng cho rằng mình được miễn vì là doanh nghiệp nhỏ |

Việc cần làm ngay dù chưa chuyển: hỏi luật sư xem hệ thống hiện tại (máy chủ ngoài Việt Nam) phải nộp hồ sơ gì. Chuyển về trong nước **không** tự động làm xong các nghĩa vụ khác (đồng ý, thông báo, quyền xóa, người phụ trách dữ liệu).

## 3. Ba phương án

| Phương án | Nội dung | Chi phí thêm mỗi tháng (ước lượng) | Khi nào chọn |
|---|---|---|---|
| **0. Giữ nguyên, thêm bản sao trong nước** | Mỗi đêm sao lưu CSDL và ảnh về kho lưu trữ Việt Nam | 100–500 nghìn | Chưa ai bắt buộc; muốn an toàn dữ liệu. Có thể đủ phần "lưu tại Việt Nam" **nếu luật sư đồng ý**, nhưng dữ liệu vẫn ở nước ngoài nên vẫn cần hồ sơ chuyển dữ liệu |
| **1. Một máy chính + một máy dự phòng (khuyến nghị)** | Toàn bộ chạy trong nước | 1,2–3 triệu | Bắt buộc về trong nước, vài trăm đến vài nghìn cơ sở |
| **2. Tách máy, có bản sao nóng** | Máy CSDL riêng, bản sao liên tục, máy web riêng | 4–10 triệu | Nhiều khách trả phí, không chấp nhận ngừng quá vài phút |

Không chọn: bỏ Supabase để tự viết máy chủ (phải viết lại đăng nhập, phân quyền, hàng trăm hàm: tốn nhiều tháng, rủi ro cao).

## 4. Kiến trúc phương án 1

| Thành phần hiện nay | Chuyển thành |
|---|---|
| Supabase đám mây (CSDL, đăng nhập, API, ảnh) | Supabase Docker tại `api.acovin.com` |
| 7 hàm máy chủ | Edge Runtime trong cùng bộ Docker (chép mã vào, đặt khóa bí mật trong `.env`) |
| App và quản trị trên Cloudflare | Tệp tĩnh do Caddy phục vụ, `app.acovin.com` |
| Website Astro trên Cloudflare Workers | Đổi bộ chuyển sang `@astrojs/node`, chạy trong Docker (đổi cấu hình nhỏ) |
| Lịch lấy tin (GitHub Actions) | `pg_cron` hoặc cron trên máy chủ |
| Bản tin sáng (`pg_cron`, `pg_net`) | Chạy lại `schedule_morning_digest.sql` với địa chỉ mới |
| Kho ảnh `org-media`, `site-images` | Đĩa máy chủ lúc đầu; ảnh nhiều thì kho S3 trong nước |

Dịch vụ còn đi ra nước ngoài (quyết từng cái, khai trong hồ sơ):

| Dịch vụ | Dữ liệu đi ra | Đề xuất |
|---|---|---|
| Cloudflare Workers AI (đọc ảnh) | Ảnh hóa đơn, bảng chấm công (có tên người) | Giai đoạn đầu **giữ**, nói rõ khi xin đồng ý; nếu luật sư không cho thì đổi sang dịch vụ đọc ảnh trong nước (trả theo lượt) hoặc tạm tắt. Tự chạy mô hình cần GPU, đắt |
| Resend (thư) | Email người nhận | Đổi sang dịch vụ SMTP trong nước |
| Turnstile (chống bot) | Địa chỉ IP, dấu hiệu trình duyệt | Giữ hoặc thay bằng ALTCHA tự chạy |
| Thông báo đẩy | Qua máy chủ của Google, Apple | Không thay được; nội dung đã mã hóa, tránh ghi thông tin nhạy cảm |
| DNS, chống tấn công | Nếu bật proxy Cloudflare thì lưu lượng đi qua họ | Chỉ dùng DNS, hoặc mua chống DDoS của nhà cung cấp trong nước |
| GitHub | Mã nguồn, không có dữ liệu người dùng | Giữ |

Nhận diện khuôn mặt chạy trên thiết bị (mô hình đi kèm app); dữ liệu đặc trưng lưu trong CSDL nên sẽ nằm trong nước.

## 5. Thuê gì và giá tham khảo

| Mục | Cấu hình | Giá tham khảo mỗi tháng |
|---|---|---|
| Máy chính | 4 vCPU, 8 GB RAM, 100–160 GB NVMe (mức Supabase khuyến nghị; tối thiểu 2 vCPU, 4 GB) | 0,5–1,5 triệu |
| Máy dự phòng, thử nghiệm | 2 vCPU, 4 GB, **khác nhà cung cấp hoặc khác trung tâm** | 0,2–0,6 triệu |
| Kho lưu bản sao | 100–500 GB S3, khác nhà cung cấp với máy chính | 0,05–0,3 triệu |
| Gửi thư, chống DDoS | Tùy nhà cung cấp | 0–0,6 triệu |

Nơi để hỏi giá: Viettel IDC, VNPT Cloud, FPT Cloud, CMC Cloud, Bizfly Cloud, Vietnix, VinaHost.

Tiêu chí chọn: trung tâm dữ liệu đặt tại Việt Nam (ghi trong hợp đồng); chứng nhận ISO 27001, Tier III; cam kết thời gian hoạt động; chụp nhanh ổ đĩa; tường lửa, chống DDoS; hỗ trợ 24/7; hóa đơn; thỏa thuận xử lý dữ liệu; **so giá gia hạn, không chỉ giá khuyến mãi**.

## 6. Các bước triển khai

Ước lượng: 2–3 tuần theo lịch; Claude 4–6 phiên (viết tập lệnh, đổi cấu hình, hướng dẫn). **[Bạn]** tự chạy mọi lệnh trên máy chủ và CSDL thật.

### Bước 1. Chuẩn bị
1. [Bạn] Hỏi luật sư (mục 2), chọn phương án, thuê máy, chốt tên miền.
2. [Bạn] Ghi lại bản PostgreSQL đang dùng (`select version();`) và dung lượng CSDL, ảnh. Bản mới **phải cùng hoặc cao hơn** bản chính.
3. [Claude] Thư mục `deploy/vn/`: Docker Compose, Caddyfile, mẫu `.env` (không chứa khóa thật), tập lệnh sao lưu, khôi phục.

### Bước 2. Dựng máy và khóa an toàn
Làm **trước khi** đưa dữ liệu thật vào (xem mục 7). Cài Docker, lấy bộ Supabase tự vận hành đúng phiên bản cố định, **tạo mới toàn bộ mật khẩu và khóa** (giá trị mẫu là công khai).

### Bước 3. Chuyển thử (dựng lại được nhiều lần)
Chạy trên máy có Supabase CLI. `OLD` là chuỗi kết nối dự án hiện tại, `NEW` là máy mới qua đường hầm SSH.

```bash
supabase db dump --db-url "$OLD" -f roles.sql --role-only
supabase db dump --db-url "$OLD" -f schema.sql
supabase db dump --db-url "$OLD" -f data.sql --use-copy --data-only
supabase db dump --db-url "$OLD" -f history_schema.sql --schema supabase_migrations
supabase db dump --db-url "$OLD" -f history_data.sql --use-copy --data-only --schema supabase_migrations
psql --single-transaction --variable ON_ERROR_STOP=1 --file roles.sql --file schema.sql --command 'SET session_replication_role = replica' --file data.sql --dbname "$NEW"
psql --single-transaction --variable ON_ERROR_STOP=1 --file history_schema.sql --file history_data.sql --dbname "$NEW"
```

Sau đó:
1. Đối chiếu số dòng các bảng chính và số chính sách quyền (`pg_policies`), **nhất là chính sách trên `storage` và trigger trên `auth.users`**: bản xuất có thể bỏ sót, phải chạy lại phần đó từ migration.
2. Chép tệp ảnh qua Storage API bằng tập lệnh (bản xuất CSDL **không** kèm tệp).
3. Triển khai 7 hàm, đặt khóa bí mật; kiểm từng hàm yêu cầu đăng nhập đúng như trước.
4. Tạo lại lịch `pg_cron`.
5. Từ đây, migration mới: `npx supabase db push --db-url "$NEW"`.
6. Dữ liệu thử là dữ liệu thật của người dùng: máy thử cũng phải khóa như máy thật, xong thì xóa.

### Bước 4. Kiểm thử trên địa chỉ thử
Đăng nhập (email, số điện thoại, tài khoản nhân viên) bằng mật khẩu cũ · ghi việc khi mất mạng rồi gửi · tải và xem ảnh · tạo nhân viên · đọc ảnh hóa đơn · thông báo đẩy · máy chấm công · website công khai, QR truy xuất · hai trang quản trị · nhân viên không xem được phần bị cấm · khôi phục từ bản sao lưu ra một máy trống.

### Bước 5. Chuyển thật (chọn giờ vắng, khoảng 1–3 giờ)
1. Báo trước 3–7 ngày: **mở app khi có mạng để gửi hết bản ghi "chờ gửi"**.
2. Hạ thời gian sống DNS (TTL) từ hôm trước.
3. Khóa ghi ở hệ thống cũ, xuất lần cuối, nạp, chép ảnh mới, đối chiếu.
4. Build lại app và website với địa chỉ và khóa mới, đổi DNS.
5. Hệ quả: **mọi người phải đăng nhập lại**, máy chấm công ghép lại, người dùng bật lại thông báo nếu cần. Giữ nguyên tên miền app để dữ liệu trên thiết bị không mất.
6. Giữ hệ thống cũ **chỉ đọc 2–4 tuần** rồi mới xóa. Quay lui chỉ an toàn trong vài giờ đầu (sau đó mất dữ liệu mới); quyết định giữ hay lui trước khi mở cho người dùng ghi.

## 7. An toàn (bắt buộc trước khi chạy thật)

- Chỉ mở cổng 80, 443; SSH bằng khóa, tắt mật khẩu, giới hạn địa chỉ hoặc qua VPN.
- **Không mở cổng PostgreSQL và trang Studio ra Internet.**
- HTTPS tự gia hạn; cập nhật bảo mật tự động; fail2ban; giới hạn tần suất đăng nhập.
- Khóa `service_role`, `.env` chỉ nằm trên máy chủ, không vào git; lưu bản dự phòng trong trình quản lý mật khẩu.
- Sao lưu: toàn bộ mỗi đêm **và** lưu nhật ký ghi liên tục (WAL-G hoặc pgBackRest) để mất tối đa vài phút; mã hóa; 3 bản, 2 nơi, 1 bản khác nhà cung cấp; giữ 30 ngày + bản tháng; **tập khôi phục mỗi tháng**.
- Theo dõi: web có sống, đĩa, bộ nhớ, sao lưu có chạy; cảnh báo qua Zalo, thư.
- Giữ nhật ký hệ thống tối thiểu 12 tháng.
- Viết sẵn quy trình sự cố: ai làm gì khi máy hỏng, lộ khóa, lộ dữ liệu (kể cả thời hạn báo cơ quan chức năng).
- Cần ít nhất **một người vận hành** biết Linux, Docker, PostgreSQL (kiêm nhiệm hoặc thuê dịch vụ). Đây là rủi ro lớn nhất của phương án tự vận hành: bản tự vận hành không có hỗ trợ chính thức của Supabase.

## 8. Cần chốt

1. Lý do chuyển: bắt buộc (luật, khách) hay phòng xa?
2. Phương án 0, 1 hay 2? Đề xuất: **chưa bắt buộc thì làm 0 ngay**, dựng thử phương án 1 khi rảnh; bắt buộc thì 1.
3. Ai vận hành máy chủ?
4. Giữ đọc ảnh qua Cloudflare không?
5. Nên chuyển **sớm khi còn ít người dùng**, và cùng đợt đổi sang `acovin.com`, **trước** khi nộp app lên cửa hàng.

## Nguồn (đọc bản gốc trước khi quyết)

- Supabase tự vận hành: https://supabase.com/docs/guides/self-hosting/docker
- Chuyển dự án đám mây sang tự vận hành: https://supabase.com/docs/guides/self-hosting/restore-from-platform
- Luật 91/2025/QH15: https://thuvienphapluat.vn/van-ban/Bo-may-hanh-chinh/Luat-Bao-ve-du-lieu-ca-nhan-2025-so-91-2025-QH15-625628.aspx
- Nghị định 356/2025: https://thuvienphapluat.vn/van-ban/Quyen-dan-su/Nghi-dinh-356-2025-ND-CP-huong-dan-Luat-Bao-ve-du-lieu-ca-nhan-687428.aspx
- Luật An ninh mạng 2025: https://www.ey.com/vi_vn/technical/tax/tax-and-law-updates/luat-an-ninh-mang-2025-cua-viet-nam-cac-diem-chinh-va-yeu-cau-tuan-thu
- Giá tham khảo: https://vinahost.vn/gia-thue-cloud-server/
