// Package imageviewer renders a post's image inside the TUI.
//
// Rendering strategy: ANSI truecolor half-blocks (see
// utils.RenderHalfBlocks) - universal across terminals, no graphics
// protocol detection. Fetch strategy, in order:
//  1. on-disk cache (~/.cache/reddittui/images)
//  2. direct CDN download (utils.FetchImageDirect)
//  3. backend GetImage gRPC proxy (utils.FetchImageDirect fallback)
package imageviewer

import (
	"fmt"
	"image"
	"log/slog"
	"strings"

	"reddittui/client"
	"reddittui/components/messages"
	"reddittui/components/styles"
	"reddittui/model"
	"reddittui/utils"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

type ImagePage struct {
	redditClient   client.RedditClient
	post           model.Post
	img            image.Image
	rendered       string
	renderedForW   int
	renderedForH   int
	err            error
	loading        bool
	focus          bool
	width          int
	height         int
	containerStyle lipgloss.Style
}

func NewImagePage(redditClient client.RedditClient) ImagePage {
	return ImagePage{
		redditClient:   redditClient,
		containerStyle: styles.GlobalStyle,
	}
}

func (p ImagePage) Init() tea.Cmd { return nil }

// SetPost shows a new post's image and returns the load command.
func (p *ImagePage) SetPost(post model.Post) tea.Cmd {
	p.post = post
	p.img = nil
	p.rendered = ""
	p.renderedForW, p.renderedForH = 0, 0
	p.err = nil
	p.loading = true
	return p.loadCmd()
}

func (p ImagePage) loadCmd() tea.Cmd {
	post := p.post
	fetch := func() ([]byte, error) {
		if data, err := utils.ReadCachedImage(post.ImageUrl); err == nil && len(data) > 0 {
			return data, nil
		}
		data, err := utils.FetchImageDirect(post.ImageUrl)
		if err == nil {
			_ = utils.WriteCachedImage(post.ImageUrl, data)
			return data, nil
		}
		slog.Warn("direct image download failed, falling back to backend GetImage", "error", err)
		data, _, gerr := p.redditClient.GetImage(post.ImageUrl)
		if gerr != nil {
			return nil, fmt.Errorf("direct: %v; backend: %w", err, gerr)
		}
		_ = utils.WriteCachedImage(post.ImageUrl, data)
		return data, nil
	}
	return func() tea.Msg {
		data, err := fetch()
		if err != nil {
			return messages.ImageLoadedMsg{Post: post, Err: err}
		}
		return messages.ImageLoadedMsg{Post: post, Data: data}
	}
}

func (p ImagePage) Update(msg tea.Msg) (ImagePage, tea.Cmd) {
	switch msg := msg.(type) {
	case messages.ImageLoadedMsg:
		if msg.Post.Id != p.post.Id || (p.post.Id == "" && msg.Post.ImageUrl != p.post.ImageUrl) {
			return p, nil // stale result for a previous image
		}
		p.loading = false
		if msg.Err != nil {
			p.err = msg.Err
			return p, nil
		}
		img, err := utils.DecodeImage(msg.Data)
		if err != nil {
			p.err = err
			return p, nil
		}
		p.img = img
		p.rendered = ""
		return p, nil

	case tea.KeyMsg:
		if !p.focus {
			return p, nil
		}
		switch msg.String() {
		case "esc", "backspace", "left", "h", "q":
			return p, messages.GoBack
		case "o", "O":
			url := p.post.LinkUrl
			if url == "" {
				url = p.post.ImageUrl
			}
			return p, messages.OpenUrl(url)
		case "r", "R":
			p.loading = true
			p.err = nil
			return p, p.loadCmd()
		}
	}
	return p, nil
}

func (p ImagePage) View() string {
	var b strings.Builder
	title := p.post.PostTitle
	if title == "" {
		title = p.post.ImageUrl
	}
	b.WriteString(title + "\n\n")
	switch {
	case p.loading:
		b.WriteString("loading image...\n")
	case p.err != nil:
		fmt.Fprintf(&b, "could not load image: %v\n", p.err)
	case p.img != nil:
		b.WriteString(p.render())
	default:
		b.WriteString("no image loaded\n")
	}
	b.WriteString("\n\nesc back · o open in browser · r reload")
	return p.containerStyle.Render(b.String())
}

func (p *ImagePage) render() string {
	w, h := p.width, p.height
	if w <= 0 {
		w = 80
	}
	if h <= 0 {
		h = 24
	}
	if p.rendered != "" && p.renderedForW == w && p.renderedForH == h {
		return p.rendered
	}
	p.rendered = utils.RenderHalfBlocks(p.img, w-4, h-7)
	p.renderedForW, p.renderedForH = w, h
	return p.rendered
}

func (p *ImagePage) SetSize(w, h int) {
	p.width, p.height = w, h
	p.containerStyle = p.containerStyle.Width(w).Height(h)
}

func (p *ImagePage) Focus() { p.focus = true }
func (p *ImagePage) Blur()  { p.focus = false }
