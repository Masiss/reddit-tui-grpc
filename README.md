# reddit-tui-grpc

Gộp hai project cũ thành một monorepo duy nhất:

| Thư mục | Vai trò | Nguồn gốc |
|---|---|---|
| `frontend/` | TUI (Go + Bubble Tea) — hiển thị bài viết, bình luận, ảnh | `reddit-tui/` |
| `backend/` | gRPC server (Node/TypeScript) lấy dữ liệu Reddit qua các **data source** | `terminal-surf/` (Devvit) |
| `proto/reddit/v1/reddit.proto` | Hợp đồng gRPC chung `reddit.v1.RedditService` | mới |
| `docs/` | Kiến trúc, nghiên cứu Devvit/Reddit API, tài liệu protocol | mới |

```
┌────────────────────────────┐  gRPC   ┌───────────────────────────────────┐
│ frontend (Go TUI)          │ ──────► │ backend (Node, @grpc/grpc-js)     │
│  posts / comments / image  │ ◄────── │  RedditDataSource:                │
└────────────────────────────┘         │   ├─ devvit       (@devvit/web)   │
        │                              │   └─ reddit-json  (JSON/OAuth)    │
        │ ảnh: CDN trực tiếp,          └───────────────────────────────────┘
        │ fallback qua GetImage RPC              │
        ▼                                        ▼ (khi deploy trong Reddit)
   i.redd.it                        Devvit external endpoints (HTTPS)
                                    → Devvit app dùng @devvit/web/server reddit
```

> Vì sao không để TUI gọi thẳng gRPC vào Devvit app? Devvit Web server
> chạy trong sandbox của Reddit, chỉ nhận request qua custom post /
> external endpoints (HTTPS/JSON) — không có endpoint gRPC công khai.
> Chi tiết: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Chạy thử nhanh (local)

Cần: Go ≥ 1.23, Node ≥ 24, `protoc` (chỉ khi sửa proto).

```bash
git clone https://github.com/Masiss/reddit-tui-grpc.git
cd reddit-tui-grpc

# 1) Backend (chế độ reddit-json)
cd backend
npm install
npm run serve:grpc     # 127.0.0.1:50051

# 2) Đăng nhập Reddit một lần (terminal khác, backend phải đang chạy):
#    Mặc định dùng OAuth qua browser (hỗ trợ cả account bật 2FA).
#    Cần một "installed app" ở reddit.com/prefs/apps với redirect URI
#    http://127.0.0.1:8765/auth/callback. LƯU Ý: từ 11/11/2025 Reddit
#    đóng đăng ký app kiểu tự phục vụ - tạo app OAuth/prefs/apps mới
#    cần được duyệt theo Responsible Builder Policy (nhiều account bị
#    quota 0). Account đã có app được duyệt thì dùng luôn app sẵn có
#    (sửa redirect URI); đường thay thế dài hạn là Devvit thuần
#    (không cần prefs/apps) - xem docs/ARCHITECTURE.md.
cd ../frontend
go run . login              # hỏi client_id, mở browser để approve
go run . auth               # in username đang đăng nhập (exit 1 nếu chưa)
go run . logout             # đăng xuất ở backend

#    Fallback cho script app trên account KHÔNG bật 2FA:
go run . login --script     # form username/password (không echo)

#    (thay thế: đặt REDDIT_* trong backend/.env — xem backend/.env.example;
#     credentials chỉ nằm trong RAM của backend, restart backend là phải
#     login lại — không có gì được ghi xuống đĩa)

# 3) Chạy TUI
go run .                                   # hoặc: go run . --backend 127.0.0.1:50051
go run . --subreddit golang --post <id>    # mở thẳng subreddit / bài viết
```

Chưa đăng nhập thì Reddit thường trả `403` cho `.json` không xác thực
(đã quan sát thực tế từ host dev) — backend trả lỗi `UNAVAILABLE` kèm
gợi ý chạy `reddit-tui login`.

## Tính năng ảnh trong TUI

- Bài có ảnh được đánh dấu `[image: i]` trong danh sách.
- Phím **`i`** ở posts list (và trong comments) mở image viewer:
  tải ảnh (cache đĩa ở `~/.cache/reddittui/images/` → CDN trực tiếp →
  fallback backend `GetImage`), render bằng ANSI truecolor half-block
  (`▀` với fg/bg 24-bit) — chạy trên mọi terminal truecolor, không cần
  Kitty/iTerm/Sixel.
- Trong viewer: `esc`/`q` quay lại, `o` mở trình duyệt, `r` tải lại.
  Hỗ trợ decode PNG/JPEG/GIF/WebP tĩnh, giới hạn 10 MiB.

## Cấu hình

File `reddittui.toml` (xem `frontend/config/defaultConfig.go`) có thêm mục:

```toml
[backend]
address = "127.0.0.1:50051"
token   = ""   # khớp GRPC_TOKEN nếu backend đặt token
```

Hoặc override bằng flag `--backend host:port`.

## Kiểm thử

```bash
make backend-test    # type-check + lint + unit/gRPC/external-endpoint tests
make frontend-test   # go test ./... (bufconn gRPC fake server + image render)
make check           # cả hai + build
```

## Tài liệu

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — kiến trúc, luồng dữ liệu, bảo mật, giới hạn
- [docs/REDDIT-DEVKIT-NOTES.md](docs/REDDIT-DEVKIT-NOTES.md) — ghi chú nghiên cứu Devvit + Reddit API (kèm nguồn)
- [docs/PROTOCOL.md](docs/PROTOCOL.md) — tham chiếu `reddit.v1` proto + cách regenerate Go code

## Trạng thái & việc còn mở

- [x] Gộp monorepo, proto dùng chung, gRPC client ở frontend (thay HTML scraper)
- [x] Backend 2 data source (`devvit`, `reddit-json`) dùng chung một contract
- [x] Devvit external endpoints `/external/v1/*` cho mode deploy trong Reddit
- [x] Image viewer trong TUI + cache + fallback qua backend
- [ ] Devvit external endpoints là tính năng **limited-access** (phải đăng ký form của Reddit) và giới hạn 5 req/s — mode production trong-Reddit cần điều này
- [ ] Home feed: Devvit API không có user-scoped home; backend map "home" → `r/popular` (đổi được khi có user context thật)
- [ ] Sort bình luận trong Devvit mode: SDK hiện không expose sort theo listing; đang dùng thứ tự mặc định của Reddit
