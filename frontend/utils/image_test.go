package utils

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
)

func testImage(w, h int) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if y < h/2 {
				img.Set(x, y, color.RGBA{255, 0, 0, 255})
			} else {
				img.Set(x, y, color.RGBA{0, 0, 255, 255})
			}
		}
	}
	return img
}

func TestRenderHalfBlocks(t *testing.T) {
	out := RenderHalfBlocks(testImage(8, 8), 8, 4)
	if !strings.Contains(out, "▀") {
		t.Fatalf("expected half-block glyphs: %q", out)
	}
	if !strings.Contains(out, "\x1b[38;2;255;0;0m") {
		t.Errorf("expected red foreground truecolor: %q", out)
	}
	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")
	if len(lines) > 4 {
		t.Errorf("expected <=4 rows for maxCellH=4, got %d", len(lines))
	}
}

func TestRenderHalfBlocksDownscale(t *testing.T) {
	out := RenderHalfBlocks(testImage(400, 400), 40, 20)
	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")
	if len(lines) != 20 {
		t.Errorf("expected 20 rows, got %d", len(lines))
	}
}

func TestDecodeImagePNG(t *testing.T) {
	var buf bytes.Buffer
	if err := png.Encode(&buf, testImage(4, 4)); err != nil {
		t.Fatal(err)
	}
	img, err := DecodeImage(buf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if img.Bounds().Dx() != 4 {
		t.Errorf("bad bounds %v", img.Bounds())
	}
}

func TestImageURLAllowedHostsNotNeededForRender(t *testing.T) {
	// Render of nil/empty must not panic.
	if got := RenderHalfBlocks(nil, 10, 10); got != "" {
		t.Errorf("nil image: %q", got)
	}
}
