# Reddittui

> **Monorepo `reddit-tui-grpc`:** bản này là *frontend* của project gộp.
> Dữ liệu không còn scrape HTML từ `old.reddit.com` nữa — TUI gọi qua
> gRPC tới backend Node (`../backend`, xem `../docs/ARCHITECTURE.md`).
> Chạy backend trước (`npm run serve:grpc`), sau đó `go run .` ở đây.
> Tính năng mới: xem ảnh bài viết bằng phím `i` (half-block truecolor).

A lightweight terminal application for browsing Reddit from your command line. Powered by [bubbletea](https://github.com/charmbracelet/bubbletea)

## Features
- **Subreddit Browsing:** Navigate through your favorite subreddits.
- **Post Viewing:** Read text posts and comments.
- **Image Viewing:** Press `i` on a post with `[image: i]` to render its image in truecolor half-blocks.
- **Keyboard Navigation:** Scroll and select posts using vim/standard keyboard shortcuts.
- **Configurable**: Customize caching behavior and define subreddit filters using a configuration file

## Demo
https://github.com/user-attachments/assets/40d61ef3-3a95-4a26-8c49-bec616f6ae1c

## Installation

### Git
#### Prerequisites
- **Git**
- **Go:** Version 1.27 or newer (see `go.mod`)
- **Node.js:** >= 24 (for the backend in `../backend`)
- **Terminal:** A Unix-like terminal (Linux, macOS, or similar).
- **POSIX Utilities:** The `install` command is used for installation, which is available on both Linux and macOS.

This frontend is part of the merged monorepo
[reddit-tui-grpc](https://github.com/Masiss/reddit-tui-grpc): the TUI
no longer talks to Reddit directly, it calls the Node backend in
`../backend` over gRPC. Start the backend first (see the repo root
README), then clone and install the frontend:

```bash
git clone https://github.com/Masiss/reddit-tui-grpc.git
cd reddit-tui-grpc/frontend
./install.sh
```

To remove reddittui run the uninstall script:

```bash
./uninstall.sh
```

> The AUR/Nix packages of the original standalone reddit-tui do not
> apply to this merged project (they ship the old scraping build
> without the backend); build from source instead.

## Usage
Run the installed binary from your preferred terminal:

```bash
# Open reddittui, navigating to the home page
reddittui

# Open reddittui, navigating to a specific subreddit
reddittui --subreddit dogs

# Open reddittui, navigating to a specific post by its ID
reddittui --post 1iyuce4
```

## Keybindings
- Navigation
  - **h, j, k, l:** Vim movement
  - **left, right, up, down:** Normal movement
  - **g**: Go to top of page
  - **G**: Go to bottom of page
  - **s**: Switch subreddits
- Posts page
  - **L**: Load more posts
- Comments page
  - **o**: Open post link in browser
  - **c**: Collapse comments
- Misc
  - **H:** Go to home page
  - **backspace**: Go back
  - **q, esc**: Exit reddittui

## Configuration files
After running the reddittui binary, the following files will be initialized:
- Configuration file:
  - `~/.config/reddittui/reddittui.toml`
- Log file:
  - `~/.local/state/reddittui.log`
- Cache
  - `~/.cache/reddittui/`

Sample configuration:
```toml
# Core configuration
[core]
bypassCache = false
logLevel = "Warn"

# Filter out posts containing keywords or belonging to certain subreddits
[filter]
subreddits = ["news", "politics"]
keywords = ["pizza", "pineapple"]

# Configure client timeout and cache TTL. By default, subreddit posts and comments are cached for 1 hour.
[client]
timeoutSeconds = 10
cacheTtlSeconds = 3600

# Configure the gRPC backend (see ../docs/ARCHITECTURE.md).
# The frontend never talks to reddit.com/Redlib directly anymore.
[backend]
address = "127.0.0.1:50051"
token = ""
```

## Acknowledgments
This frontend started life as [tonymajestro/reddit-tui](https://github.com/tonymajestro/reddit-tui)
and keeps its Bubble Tea UI; in this monorepo it is merged with the
terminal-surf Devvit backend and talks to Reddit only through that
backend over gRPC. Reddittui is based on the [bubbletea](https://github.com/charmbracelet/bubbletea) framework. It also takes inspiration from [circumflex](https://github.com/bensadeh/circumflex), a hackernews terminal browser.
