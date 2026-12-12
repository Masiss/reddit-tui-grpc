# reddit-tui-backend (Node/TypeScript)

Backend của monorepo `reddit-tui-grpc`: gRPC server
(`reddit.v1.RedditService`) cho frontend Go, với hai data source dùng
chung contract `RedditDataSource`:

- `devvit` — `@devvit/web/server` `reddit` client (chỉ trong Reddit sandbox)
- `reddit-json` — Reddit JSON API + OAuth password grant (chạy local cạnh TUI)

Và Devvit external endpoints `/external/v1/*` trên entry Devvit hiện có.

```bash
cp .env.example .env   # REDDIT_CLIENT_ID/SECRET/USERNAME/PASSWORD, GRPC_PORT...
npm install
npm run serve:grpc     # gRPC trên 127.0.0.1:50051
npm run test:grpc      # gRPC + mapping + external endpoint tests (mock)
npm run test:unit      # toàn bộ unit tests
npm run build          # bundle Devvit server (esbuild)
```

Tài liệu đầy đủ: `../docs/ARCHITECTURE.md`, `../docs/REDDIT-DEVKIT-NOTES.md`,
`../docs/PROTOCOL.md`.
