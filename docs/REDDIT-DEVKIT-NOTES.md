# Ghi chú nghiên cứu: Devvit & Reddit API

Tổng hợp từ tài liệu chính thức (truy cập 2026-12-12). Đây là căn cứ
cho các quyết định trong [ARCHITECTURE.md](ARCHITECTURE.md).

## 1. Devvit Web server & Reddit client

- Server entry theo mẫu `@devvit/web`: `createServer(onReq)` +
  `getServerPort()` (giữ nguyên từ terminal-surf:
  `backend/src/server/index.ts`), route qua `onReq(req, res)`.
- `reddit` từ `@devvit/web/server` (re-export của `@devvit/reddit`)
  cung cấp: `getSubredditByName`, `getPostById`, `getUserByUsername`,
  `getHotPosts/getNewPosts/getTopPosts/getControversialPosts(options)`
  với `options = {subredditName, limit, after, timeframe, sort?...}`,
  `getCommentsByUser`, ... (`RedditClient.d.ts` @devvit/reddit@0.15.4).
- `Post` model getters đã kiểm chứng: `id (t3_)`, `authorName`,
  `subredditName`, `title`, `body/bodyHtml`, `url`, `permalink`,
  `score`, `numberOfComments`, `createdAt (Date)`, `thumbnail`,
  `gallery`, `secureMedia.redditVideo.fallbackUrl`, `nsfw`,
  `stickied`, `comments: Listing<Comment>`...
- `Comment` có `replies: Listing<Comment>`; `Listing<T>` có
  `all(): Promise<T[]>`, cursor `next`/`hasNext`.
- `Subreddit` expose `getTopPosts`/`getControversialPosts` (và các
  listing khác qua object); client-level `reddit.getHotPosts(
  {subredditName})` là đường dùng trong project này.
- Package cũ `@devvit/public-api` (`RedditAPIClient`) là legacy,
  deprecated để thay thế bởi `@devvit/reddit` — không dùng trong project mới.
  Nó cũng cần metadata/context do Devvit inject khi chạy trong handler.

Nguồn:
- https://developers.reddit.com/docs/capabilities/server/devvit-web-server
- https://developers.reddit.com/docs/capabilities/server/redditapi (API reference)
- Type defs: https://cdn.jsdelivr.net/npm/@devvit/reddit@0.15.4/RedditClient.d.ts,
  .../models/Post.d.ts, .../models/Comment.d.ts, .../models/Listing.d.ts

## 2. External endpoints (đường HTTPS từ ngoài vào Devvit app)

- Cho phép external service gọi endpoint của Devvit app qua
  `https://<app>.devvit.net/external/...` kèm route định nghĩa bằng
  `@devvit/web` server (`/external/...`) và (tuỳ cách cấu hình)
  `devvit.json` (`server.entry` / routes).
- **Limited-access**: phải điền form xin cấp quyền.
- Xác thực: callback token (app chủ động gọi ra) hoặc **managed
  tokens** (dài hạn, cho external service chủ động gọi vào — đúng
  use-case bridge của project này, nên quản lý token tập trung).
- Giới hạn: **5 request/giây** cho external endpoints.
- Đây là HTTP/JSON — không phải gRPC. Do đó TUI không thể gọi thẳng
  Devvit app bằng gRPC dù có token; cần bridge local (chính backend
  trong project này).

Nguồn: https://developers.reddit.com/docs/capabilities/server/external-endpoints

## 3. Reddit JSON API (đường local)

- Endpoint dạng `https://www.reddit.com/r/<sub>/<sort>.json`,
  `/comments/<id>.json?sort=&limit=&depth=` trả `[postListing,
  commentListing]`; comment lồng nhau qua `replies`, phần tử
  `kind:"more"` cần bỏ qua.
- Field đáng chú ý: `post_hint` (`image|link|self|rich:video|
  hosted:video`), `preview.images[].source.url` (HTML-escaped `&amp;`),
  `gallery_data.items[].media_id` + `media_metadata[<id>].s.u`,
  `secure_media.reddit_video.fallback_url`, cursor `data.after`.
- Auth: OAuth2. Script-app (loại "script" ở reddit.com/prefs/apps)
  dùng **password grant** (`POST /api/v1/access_token`, Basic
  client_id:secret) → Bearer token (~1h). Bắt buộc User-Agent riêng
  theo ứng dụng.
- Quan sát thực tế 2026-12-12 từ host dev: `.json` unauthenticated
  trả **403** (cả www lẫn old). Vì vậy local mode yêu cầu OAuth
  credentials; backend map 403/429 → gRPC `UNAVAILABLE` kèm hint.

Nguồn:
- https://github.com/reddit-archive/reddit/wiki/API (lịch sử/tổng quan)
- https://www.reddit.com/dev/api/ (OAuth & tuân thủ)

## 4. Hệ quả thiết kế (tóm tắt)

1. gRPC server chạy **ngoài** sandbox (cạnh TUI) — đó là lý do tồn tại
   của data source `reddit-json`.
2. Data source `devvit` + external endpoints giữ đường chạy
   "thuần Devvit" cho production trong Reddit, sau khi được cấp
   quyền external endpoints + managed token.
3. Cùng một `RedditDataSource` contract phục vụ cả hai đường và cả
   hai transport (gRPC + HTTPS external), chỉ thay implementation.
