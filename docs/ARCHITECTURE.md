# Kiến trúc reddit-tui-grpc

## 1. Quyết định cốt lõi: gRPC không kết thúc trong Devvit sandbox

Yêu cầu ban đầu: frontend Go gọi gRPC tới backend Node dùng package
Devvit lấy dữ liệu Reddit. Kiểm chứng tài liệu Devvit (xem
[REDDIT-DEVKIT-NOTES.md](REDDIT-DEVKIT-NOTES.md)) cho thấy một ràng buộc
bắt buộc phải xử lý:

- `@devvit/web/server` chạy **bên trong hạ tầng Reddit**. Server chỉ
  nhận request qua custom post (webview trong Reddit) hoặc qua
  **external endpoints** — đều là HTTPS/JSON do Reddit proxy. Không có
  port/endpoint gRPC công khai để một process ngoài (TUI trên máy
  người dùng) dial vào.
- `@devvit/web/server` `reddit` client cần **context do Reddit inject**
  (app credentials, postId/userId...). Chạy `node server.js` ở máy local
  và gọi `reddit.getPostById(...)` sẽ không có context → lỗi.

Kết luận kiến trúc (vẫn giữ đúng ý định "backend dùng Devvit + gRPC"):

```
                        ┌─── reddit-json (OAuth/.json) ──► www.reddit.com
frontend ──gRPC──► backend (Node)
 (Go TUI)           │   data-source contract
                    └─── devvit ──► @devvit/web/server reddit
                                        │  chỉ chạy được trong sandbox:
                                        │  (a) trong custom post, hoặc
                                        │  (b) qua external endpoints HTTPS
                                        ▼
                              Devvit app (terminal-surf) trên Reddit
```

- **Local/dev (mặc định):** backend chạy cạnh TUI, data source
  `reddit-json` gọi Reddit JSON API (khuyến nghị OAuth password grant
  bằng script-app credentials). Đây là đường chạy được ngay hôm nay.
- **Deploy trong Reddit:** Devvit app expose `/external/v1/*`
  (external endpoints, managed token). Khi đó đặt một bridge nhỏ
  (chính backend này với data source `devvit`custom phía sau
  `externalEndpoints` client) — hoặc đơn giản hơn: backend gRPC chạy
  **cùng nơi** với service ngoài gọi external endpoints, và
  `DevvitDataSource` được thay bằng HTTP client tới
  `/external/v1/...`. Contract `RedditDataSource` đã tách sẵn để
  cắm implementation này mà không đổi frontend/proto.

## 2. Thành phần

| Thành phần | Vị trí | Ghi chú |
|---|---|---|
| Proto `reddit.v1.RedditService` | `proto/reddit/v1/reddit.proto` | Nguồn sự thật duy nhất; Go code generate vào `frontend/internal/pb/`, TS load runtime bằng `proto-loader` |
| gRPC server | `backend/src/server/grpcServer.ts`, `serveGrpc.ts` | `@grpc/grpc-js`, bind `127.0.0.1:50051`, token tuỳ chọn qua metadata `x-backend-token` |
| Data source `devvit` | `backend/src/server/devvitDataSource.ts` + `mapPost.ts` | Map `@devvit/reddit` models → proto shapes; flatten comment tree theo `replies` |
| Data source `reddit-json` | `backend/src/server/localRedditDataSource.ts` | JSON API + OAuth password grant (cache token), UA bắt buộc |
| External endpoints | `backend/src/server/externalEndpoints.ts` | Route `/external/v1/{health,posts,post,comments}` trên Devvit entry hiện có (`server.ts`), JSON đúng shape proto, đã khai báo trong `backend/devvit.json` dưới `server.externalEndpoints` với `scopes: ["global"]` (điều kiện để managed token gọi được) |
| gRPC client | `frontend/client/client.go` | Giữ nguyên signatures cũ (`GetHomePosts`/`GetSubredditPosts`/`GetComments`) để UI không đổi; thêm `GetImage`, `ErrNotFound` |
| Image viewer | `frontend/components/imageviewer/`, `frontend/utils/image.go` | Half-block truecolor renderer, cache đĩa, 3 tầng fetch |

## 3. Mapping dữ liệu quan trọng

- **Post**: Devvit `Post` (`@devvit/reddit` 0.15.x) có `id, title,
  authorName, subredditName, body, url, permalink, score,
  numberOfComments, createdAt, thumbnail, gallery, secureMedia, nsfw,
  stickied` — **không có** field `image_url`/`post_hint` riêng. Backend
  suy ra `image_url` theo thứ tự: gallery item đầu → `secureMedia`
  video fallback → URL ảnh trực tiếp (đuôi `.png/.jpg/.gif/.webp/.avif`
  hoặc host `*.redd.it`) → `hint == "image"` (`mapPost.deriveImageUrl`).
  Phía JSON API dùng thêm `post_hint` + `preview.images[0].source.url`
  (unescape `&amp;`) + `media_metadata` cho gallery.
- **Home feed**: không tồn tại user-scoped home trong Devvit API cho
  app (external caller không có user context). Cả hai data source map
  home → subreddit `popular`. Khi có user OAuth thật ở local mode,
  có thể đổi thành `/best.json` hoặc feed đăng ký — chỉ sửa backend.
- **Comments**: trả về **danh sách phẳng depth-first** kèm `depth`
  (0 = top-level) để frontend giữ nguyên renderer cũ. Devvit: đệ quy
  `comment.replies.all()` (giới hạn depth 10, cap số lượng). JSON API:
  đệ quy `replies` trong payload (bỏ qua `kind: "more"`).
  - Sort bình luận: JSON API hỗ trợ (`sort=`); Devvit SDK hiện tại
    không expose sort cho comment listing của một post → dùng thứ tự
    mặc định, tham số sort được nhận để tương thích về sau.
  - Sort `rising` ở Devvit mode fallback về `hot` (không có listing
    rising riêng trong SDK object đã kiểm chứng).
- **Pagination**: `ListPosts` dùng cursor `after` kiểu Reddit
  (`t3_...`). Devvit Listing dùng cursor nội bộ `next` — backend dịch
  hai chiều (`t3_` prefix), chấp nhận cả hai dạng khi nhận vào.

## 4. Luồng ảnh

1. Backend trả `image_url` (CDN `i.redd.it/...`) kèm mỗi post; list
   hiển thị `[image: i]` khi có.
2. Phím `i` → image viewer: cache đĩa `~/.cache/reddittui/images/`
   (key = sha256(URL)) → tải trực tiếp từ CDN (UA
   `reddit-tui-grpc/0.1`, cap 10 MiB) → lỗi thì gọi `GetImage` RPC
   (backend proxy, allowlist host `*.redd.it` + `styles.redditmedia.com`,
   cap 10 MiB đọc theo stream — không tin `Content-Length`).
3. Render: mỗi ô terminal = 2 pixel dọc (`▀` fg=top, bg=bottom),
   truecolor 24-bit, downscale box-average. Chọn half-block thay vì
   Kitty/iTerm2/Sixel để không phải negotiate protocol theo terminal;
   đánh đổi: độ phân giải bị giới hạn bởi lưới ô chữ (chấp nhận được
   cho TUI). Video/GIF động chỉ hiển thị frame đầu (decode tĩnh).

## 5. Bảo mật & vận hành

- gRPC mặc định bind `127.0.0.1`, `credentials.insecure` — chỉ nên
  publish ra ngoài qua SSH tunnel/VPN hoặc thêm TLS. Nếu bind ngoài
  localhost mà không có `GRPC_TOKEN`, server cảnh báo rõ ở log.
- `GRPC_TOKEN` ↔ frontend `[backend] token` (metadata
  `x-backend-token`): shared secret mức tối thiểu cho mạng LAN.
- `GetImage` allowlist host chống SSRF/open-proxy; frontend tự tải
  CDN nên RPC này hiếm khi dùng tới.
- **Trạng thái đăng ký prefs/apps (đầu 2026)**: Reddit đã đóng tự
  đăng ký OAuth app mới từ 11/11/2025 — mọi token mới cần duyệt theo
  Responsible Builder Policy, nhiều account bị quota 0 ở prefs/apps;
  access cũ không bị thu hồi. Hệ quả: local mode (`reddit-json`) chỉ
  chạy với account sẵn có app đã được duyệt; người dùng mới gần như
  không tự tạo được `client_id` nữa. Đường thay thế là Devvit thuần
  (Developer Portal, không dính prefs/apps) qua external endpoints —
  phía handler đã có trong backend, còn bridge HTTP datasource phía
  local gRPC server thì chưa làm.
- Devvit external endpoints: limited-access (đăng ký form Reddit),
  managed token dài hạn, giới hạn **5 req/s** — bridge phải cache/
  gộp request, không forward 1-1 lưu lượng gRPC bừa bãi.
- Reddit JSON API: tôn trọng rate limit, luôn gửi User-Agent mô tả
  ứng dụng; unauthenticated `.json` hiện thường bị `403` (quan sát
  2026-12-12 từ host dev) → local mode cần OAuth script-app.
- **Login (`reddit-tui login`)**: hai đường, cùng nguyên tắc
  **không lưu gì xuống đĩa** — credentials sống trong RAM của backend
  tới khi logout/restart (restart là login lại). Không lưu hash
  password vì hash một chiều không dùng để xin token mới được:
  password grant phải trình password gốc qua TLS mỗi lần renewal.
  1. **Browser OAuth (mặc định)** — authorization-code flow: frontend
     hỏi `client_id` của *installed app* (loại app công khai, **không
     có client_secret** — app do người dùng tự đăng ký ở prefs/apps
     với redirect `http://127.0.0.1:8765/auth/callback`), mở trang
     authorize của Reddit trong browser. Người dùng đăng nhập +
     approve **kể cả khi bật 2FA** (việc xác thực diễn ra trên
     reddit.com, không qua ta). Backend nghe callback loopback,
     đổi `code` lấy access+refresh token, giữ refresh token trong
     RAM để tự renewal. Password không hề qua tay frontend/backend.
  2. **`login --script` (fallback)** — script app + username/password
     nhập không echo, gửi backend làm password grant. Đường này
     **bị Reddit từ chối với account bật 2FA** (password grant không
     có chỗ cho OTP) — giữ lại cho account không 2FA/dev account.
  `reddit-tui auth` chỉ in username từ `Health` RPC (exit 1 nếu chưa
  đăng nhập). Biến môi trường `REDDIT_*` trong `.env` vẫn là override
  tuỳ chọn cho deployment headless (được ưu tiên hơn login tương tác)
  — với installed app thì secret không tồn tại nên `.env` không còn
  chứa bí mật nhạy cảm bắt buộc.
- **Trạng thái đăng ký prefs/apps (đầu 2026)**: Reddit đã đóng tự
  đăng ký OAuth app mới từ 11/11/2025 — mọi token mới cần duyệt theo
  Responsible Builder Policy, nhiều account bị quota 0 ở prefs/apps;
  access cũ không bị thu hồi. Hệ quả: local mode (`reddit-json`) chỉ
  chạy với account sẵn có app đã được duyệt; người dùng mới gần như
  không tự tạo được `client_id` nữa. Đường thay thế là Devvit thuần
  (Developer Portal, không dính prefs/apps) qua external endpoints —
  phía handler đã có trong backend, còn bridge HTTP datasource phía
  local gRPC server thì chưa làm.
- Devvit external endpoints: limited-access (đăng ký form Reddit),
  managed token dài hạn, giới hạn **5 req/s** — bridge phải cache/
  gộp request, không forward 1-1 lưu lượng gRPC bừa bãi.
- Reddit JSON API: tôn trọng rate limit, luôn gửi User-Agent mô tả
  ứng dụng; unauthenticated `.json` hiện thường bị `403` (quan sát
  2026-12-12 từ host dev) → local mode cần OAuth script-app.
## 6. Những gì cố ý không làm (kiss)

- Không giữ HTML scraper/cache cũ của reddit-tui (đã xoá
  `client/posts|comments|cache`): backend là nơi duy nhất chạm Reddit.
- Không codegen TypeScript (dùng `proto-loader` runtime) để proto là
  nguồn sự thật duy nhất và tránh lệch version generated code.
- Không thêm gRPC streaming cho ảnh hiện tại (bytes trong một
  message ≤10 MiB là đủ với transport mặc định); nâng cấp sau nếu cần.
- Game/counter/splash demo của template `devvit create` (terminal-surf)
  đã bị cắt: backend giờ là headless app chỉ expose `/external/v1/*`
  qua `server.ts` mỏng (~40 dòng). File gốc vẫn còn trong
  `terminal-surf/` nếu cần khôi phục.
