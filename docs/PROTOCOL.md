# Protocol: `reddit.v1`

File nguồn duy nhất: [`proto/reddit/v1/reddit.proto`](../proto/reddit/v1/reddit.proto).

## Service `RedditService`

| RPC | Request | Response | Ghi chú |
|---|---|---|---|
| `GetHomePosts` | `ListPostsRequest` (bỏ trống subreddit) | `ListPostsResponse` | Backend map → `r/popular` |
| `GetSubredditPosts` | `ListPostsRequest` | `ListPostsResponse` | Cursor `after` kiểu `t3_...` |
| `GetPost` | `id` (`t3_...` hoặc bare) | `Post` | |
| `GetComments` | `post_id`/`post_url`, `sort`, `limit` | `Post` + `Comment[]` phẳng theo depth | |
| `GetImage` | `url`, `max_bytes` | `data`, `mime_type`, `final_url` | Proxy fallback; allowlist host + cap 10 MiB |
| `Health` | — | `status`, `data_source`, `version`, `authenticated`, `username` | `data_source` gồm `devvit-external` (mặc định), `devvit`, `reddit-json` (legacy) |
| `Login` | `username`, `password`, `client_id`, `client_secret` | `username`, `expires_at_unix` | Password grant (--script); chỉ reddit-json mode, không dùng được với 2FA |
| `BeginLogin` | `client_id`, `client_secret` (rỗng với installed app) | `auth_url`, `state`, `expires_at_unix` | Browser OAuth; backend mở listener loopback chờ callback |
| `PollLogin` | `state` | `done`, `success`, `username`, `error` | Poll tới khi `done`; credentials chỉ ở RAM backend |
| `Logout` | — | `was_authenticated` | Chỉ reddit-json mode; xoá credentials file của backend |

`Sort` enum: `HOT` (mặc định), `NEW`, `TOP`, `CONTROVERSIAL`, `RISING`,
`BEST`. `ListPostsRequest.timeframe` dùng cho TOP/CONTROVERSIAL:
`hour|day|week|month|year|all`.

Lỗi: backend map sang gRPC status — `NOT_FOUND` (post/subreddit/ảnh
không tồn tại), `INVALID_ARGUMENT` (id/url/host sai, vượt cap ảnh),
`UNAVAILABLE` (Reddit 403/429/network), còn lại `INTERNAL`. Frontend
bọc `NOT_FOUND` thành `client.ErrNotFound` để UI hiện "Subreddit not
found" như bản cũ.

Auth (tuỳ chọn): metadata `x-backend-token: <GRPC_TOKEN>`.

## Regenerate Go code

```bash
make proto
# tương đương:
protoc -I proto \
  --go_out=frontend/internal/pb --go_opt=paths=source_relative \
  --go-grpc_out=frontend/internal/pb --go-grpc_opt=paths=source_relative \
  proto/reddit/v1/reddit.proto
```

Cần `protoc` + plugins (đã dùng khi tạo code hiện tại):
`protoc-gen-go v1.36.12`, `protoc-gen-go-grpc v1.6.2` (runtime
`google.golang.org/grpc v1.86.0`, `protobuf v1.36.12`).

```bash
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.12
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@latest
```

TypeScript **không** codegen: `@grpc/proto-loader` load
`reddit.proto` tại runtime (`keepCase: true, longs: Number,
enums: String, defaults: true`). Đổi proto là backend nhận ngay;
chỉ Go cần regenerate + commit lại `frontend/internal/pb/`.
