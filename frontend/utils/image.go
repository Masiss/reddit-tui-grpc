package utils

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/image/webp"
)

// DecodeImage decodes PNG/JPEG/GIF/WebP (static) image bytes.
func DecodeImage(data []byte) (image.Image, error) {
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		// image.Decode has no webp registration (x/image/webp is
		// decode-only and chosen explicitly here).
		img2, werr := webp.Decode(bytes.NewReader(data))
		if werr != nil {
			return nil, fmt.Errorf("decoding image: %w", err)
		}
		return img2, nil
	}
	return img, nil
}

// RenderHalfBlocks renders img as ANSI truecolor half-block art fitting
// maxCellW x maxCellH terminal cells. Each cell encodes two vertical
// pixels (foreground = top pixel '▀', background = bottom pixel), which
// works in every truecolor terminal - no Kitty/iTerm/Sixel protocol
// negotiation needed. Downscaling uses box averaging.
func RenderHalfBlocks(img image.Image, maxCellW, maxCellH int) string {
	if img == nil || maxCellW <= 0 || maxCellH <= 0 {
		return ""
	}
	bounds := img.Bounds()
	srcW, srcH := bounds.Dx(), bounds.Dy()
	if srcW <= 0 || srcH <= 0 {
		return ""
	}
	pixelW, pixelH := maxCellW, maxCellH*2
	scale := 1.0
	if float64(srcW) > float64(pixelW) {
		scale = float64(pixelW) / float64(srcW)
	}
	if float64(srcH)*scale > float64(pixelH) {
		scale = float64(pixelH) / float64(srcH)
	}
	outW := max(1, int(float64(srcW)*scale))
	outH := max(1, int(float64(srcH)*scale))

	type rgb struct{ r, g, b uint32 }
	sample := func(x, y int) rgb {
		// Box-average the source region mapping to output pixel (x,y).
		x0 := bounds.Min.X + x*srcW/outW
		x1 := bounds.Min.X + max(x+1, (x+1)*srcW/outW)
		y0 := bounds.Min.Y + y*srcH/outH
		y1 := bounds.Min.Y + max(y+1, (y+1)*srcH/outH)
		var sr, sg, sb, n uint64
		for sy := y0; sy < y1; sy++ {
			for sx := x0; sx < x1; sx++ {
				r, g, b, _ := img.At(sx, sy).RGBA()
				sr += uint64(r >> 8)
				sg += uint64(g >> 8)
				sb += uint64(b >> 8)
				n++
			}
		}
		if n == 0 {
			return rgb{}
		}
		return rgb{uint32(sr / n), uint32(sg / n), uint32(sb / n)}
	}

	var sb strings.Builder
	rows := (outH + 1) / 2
	for row := 0; row < rows; row++ {
		for x := 0; x < outW; x++ {
			top := sample(x, row*2)
			var bottom rgb
			if row*2+1 < outH {
				bottom = sample(x, row*2+1)
			} else {
				bottom = top
			}
			fmt.Fprintf(&sb, "\x1b[38;2;%d;%d;%dm\x1b[48;2;%d;%d;%dm▀",
				top.r, top.g, top.b, bottom.r, bottom.g, bottom.b)
		}
		sb.WriteString("\x1b[0m")
		if row < rows-1 {
			sb.WriteString("\n")
		}
	}
	return sb.String()
}

const maxImageBytes = 10 << 20 // 10 MiB, mirrors the backend GetImage cap

// FetchImageDirect downloads an image straight from the CDN (i.redd.it
// etc.) - the preferred path; the backend GetImage RPC is the fallback.
func FetchImageDirect(url string) ([]byte, error) {
	client := &http.Client{Timeout: 30 * time.Second}
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "reddit-tui-grpc/0.1")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close() //nolint:errcheck
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("image download: HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxImageBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxImageBytes {
		return nil, fmt.Errorf("image exceeds %d byte limit", maxImageBytes)
	}
	return data, nil
}

// --- on-disk image cache (~/.cache/reddittui/images/<sha256(url)>) ---

func ImageCacheDir() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "reddittui", "images"), nil
}

func ImageCachePath(url string) (string, error) {
	dir, err := ImageCacheDir()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(url))
	return filepath.Join(dir, fmt.Sprintf("%x.img", sum)), nil
}

func ReadCachedImage(url string) ([]byte, error) {
	path, err := ImageCachePath(url)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(path)
}

func WriteCachedImage(url string, data []byte) error {
	path, err := ImageCachePath(url)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o644)
}
