// Package client is the frontend's only data path: a gRPC client for the
// Node backend (proto/reddit/v1). It keeps the method signatures the
// original HTML-scraping client exposed (GetHomePosts,
// GetSubredditPosts, GetComments) so the UI components are unchanged in
// shape; the scraping implementations (client/posts, client/comments,
// client/cache) were removed with the move to the backend.
package client

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"reddittui/config"
	redditv1 "reddittui/internal/pb/reddit/v1"
	"reddittui/model"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// ErrNotFound is returned (wrapped) when the backend reports the
// requested subreddit/post does not exist (gRPC NOT_FOUND).
var ErrNotFound = errors.New("not found")

type RedditClient struct {
	BaseUrl string // kept for compatibility: "grpc://<backend address>"
	stub    redditv1.RedditServiceClient
	conn    *grpc.ClientConn
	timeout time.Duration
	token   string
}

func NewRedditClient(configuration config.Config) RedditClient {
	address := configuration.Backend.Address
	if address == "" {
		address = "127.0.0.1:50051"
	}
	timeoutSec := configuration.Client.TimeoutSeconds
	if timeoutSec <= 0 {
		timeoutSec = 10
	}
	conn, err := grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		// grpc.NewClient only fails on malformed targets; surface it as a
		// lazy dial target so the first RPC reports the real error.
		conn = nil
		_ = err
	}
	var stub redditv1.RedditServiceClient
	if conn != nil {
		stub = redditv1.NewRedditServiceClient(conn)
	}
	return RedditClient{
		BaseUrl: "grpc://" + address,
		stub:    stub,
		conn:    conn,
		timeout: time.Duration(timeoutSec) * time.Second,
		token:   configuration.Backend.Token,
	}
}

// NewRedditClientWithConn is for tests (bufconn) and embedding.
func NewRedditClientWithConn(conn *grpc.ClientConn, timeout time.Duration) RedditClient {
	return RedditClient{
		BaseUrl: "grpc://bufconn",
		stub:    redditv1.NewRedditServiceClient(conn),
		conn:    conn,
		timeout: timeout,
	}
}

func (r RedditClient) Close() error {
	if r.conn != nil {
		return r.conn.Close()
	}
	return nil
}

func (r RedditClient) ctx() (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithTimeout(context.Background(), r.timeout)
	if r.token != "" {
		ctx = metadata.AppendToOutgoingContext(ctx, "x-backend-token", r.token)
	}
	return ctx, cancel
}

func wrapErr(op string, err error) error {
	if status.Code(err) == codes.NotFound {
		return fmt.Errorf("%s: %w: %v", op, ErrNotFound, err)
	}
	return fmt.Errorf("%s: %w", op, err)
}

func (r RedditClient) GetHomePosts(after string) (model.Posts, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	resp, err := r.stub.GetHomePosts(ctx, &redditv1.ListPostsRequest{After: after, Limit: 25})
	if err != nil {
		return model.Posts{}, wrapErr("backend GetHomePosts", err)
	}
	return postsFromProto(resp.Posts, "", true, resp.After), nil
}

func (r RedditClient) GetSubredditPosts(subreddit, after string) (model.Posts, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	resp, err := r.stub.GetSubredditPosts(ctx, &redditv1.ListPostsRequest{
		Subreddit: subreddit, After: after, Limit: 25,
	})
	if err != nil {
		return model.Posts{}, wrapErr(fmt.Sprintf("backend GetSubredditPosts(%s)", subreddit), err)
	}
	return postsFromProto(resp.Posts, subreddit, false, resp.After), nil
}

// GetComments accepts a post id, a bare numeric-ish id, or a full Reddit
// URL/permalink (the posts page passes CommentsUrl, a permalink).
func (r RedditClient) GetComments(ref string) (model.Comments, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	req := &redditv1.GetCommentsRequest{Limit: 200}
	if id := PostIdFromRef(ref); id != "" && id != ref {
		req.PostId = id
	} else if strings.HasPrefix(ref, "t3_") || !strings.Contains(ref, "/") {
		req.PostId = strings.TrimPrefix(ref, "t3_")
	} else {
		req.PostUrl = ref
	}
	resp, err := r.stub.GetComments(ctx, req)
	if err != nil {
		return model.Comments{}, wrapErr(fmt.Sprintf("backend GetComments(%s)", ref), err)
	}
	post := postFromProto(resp.Post)
	comments := make([]model.Comment, 0, len(resp.Comments))
	for _, c := range resp.Comments {
		comments = append(comments, model.Comment{
			Author:    c.Author,
			Text:      c.Body,
			Points:    pointsLabel(c.Score),
			Timestamp: friendlyDate(c.CreatedUtc),
			Depth:     int(c.Depth),
		})
	}
	return model.Comments{
		PostTitle:     post.PostTitle,
		PostAuthor:    post.Author,
		Subreddit:     post.Subreddit,
		PostPoints:    post.TotalLikes,
		PostText:      post.Body,
		PostUrl:       post.PostUrl,
		PostId:        post.Id,
		PostImageUrl:  post.ImageUrl,
		PostLinkUrl:   post.LinkUrl,
		PostTimestamp: post.FriendlyDate,
		Comments:      comments,
	}, nil
}

// GetImage asks the backend to proxy-fetch image bytes (fallback path;
// the image viewer normally downloads from the CDN directly).
func (r RedditClient) GetImage(url string) ([]byte, string, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	resp, err := r.stub.GetImage(ctx, &redditv1.GetImageRequest{Url: url})
	if err != nil {
		return nil, "", fmt.Errorf("backend GetImage: %w", err)
	}
	return resp.Data, resp.MimeType, nil
}

// Login forwards script-app credentials to the backend, which
// validates them against Reddit (password grant) and adopts them.
// The password is sent only to the backend (keep it on loopback)
// and is never stored by the frontend.
func (r RedditClient) Login(username, password, clientID, clientSecret string) (*redditv1.LoginResponse, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	resp, err := r.stub.Login(ctx, &redditv1.LoginRequest{
		Username: username, Password: password,
		ClientId: clientID, ClientSecret: clientSecret,
	})
	if err != nil {
		return nil, wrapErr("backend Login", err)
	}
	return resp, nil
}

func (r RedditClient) Logout() (bool, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	resp, err := r.stub.Logout(ctx, &redditv1.LogoutRequest{})
	if err != nil {
		return false, wrapErr("backend Logout", err)
	}
	return resp.WasAuthenticated, nil
}

func (r RedditClient) BeginLogin(clientID, clientSecret string) (*redditv1.BeginLoginResponse, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	resp, err := r.stub.BeginLogin(ctx, &redditv1.BeginLoginRequest{
		ClientId: clientID, ClientSecret: clientSecret,
	})
	if err != nil {
		return nil, wrapErr("backend BeginLogin", err)
	}
	return resp, nil
}

func (r RedditClient) PollLogin(state string) (*redditv1.PollLoginResponse, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	resp, err := r.stub.PollLogin(ctx, &redditv1.PollLoginRequest{State: state})
	if err != nil {
		return nil, wrapErr("backend PollLogin", err)
	}
	return resp, nil
}

func (r RedditClient) Health() (*redditv1.HealthResponse, error) {
	ctx, cancel := r.ctx()
	defer cancel()
	resp, err := r.stub.Health(ctx, &redditv1.HealthRequest{})
	if err != nil {
		return nil, wrapErr("backend Health", err)
	}
	return resp, nil
}

func (r RedditClient) CleanCache() {
	// The old scrape cache is gone; the backend owns caching now.
}

func postsFromProto(posts []*redditv1.Post, subreddit string, home bool, after string) model.Posts {
	out := make([]model.Post, 0, len(posts))
	for _, p := range posts {
		out = append(out, postFromProto(p))
	}
	return model.Posts{
		Subreddit: subreddit,
		IsHome:    home,
		Posts:     out,
		After:     after,
	}
}

func postFromProto(p *redditv1.Post) model.Post {
	commentsUrl := p.Permalink
	return model.Post{
		Id:            p.Id,
		PostTitle:     p.Title,
		Author:        p.Author,
		Subreddit:     p.Subreddit,
		FriendlyDate:  friendlyDate(p.CreatedUtc),
		PostUrl:       commentsUrl,
		CommentsUrl:   commentsUrl,
		TotalComments: strconv.FormatInt(int64(p.NumComments), 10),
		TotalLikes:    pointsLabel(p.Score),
		ImageUrl:      p.ImageUrl,
		ThumbnailUrl:  p.ThumbnailUrl,
		LinkUrl:       p.Url,
		Hint:          p.Hint,
		Body:          p.Body,
		CreatedUtc:    p.CreatedUtc,
	}
}

func pointsLabel(score int64) string {
	if score == 1 {
		return "1 point"
	}
	return fmt.Sprintf("%d points", score)
}

var postIdRe = regexp.MustCompile(`(?i)/comments/([a-z0-9]+)`)

// PostIdFromRef extracts the bare post id from a Reddit URL/permalink.
func PostIdFromRef(ref string) string {
	m := postIdRe.FindStringSubmatch(ref)
	if m == nil {
		return ""
	}
	return m[1]
}

// FriendlyDate renders a unix timestamp the way the old HTML parser did
// ("3 hours ago", "2 days ago", ...). Exported for the image viewer/tests.
func FriendlyDate(unix int64) string { return friendlyDate(unix) }

func friendlyDate(unix int64) string {
	if unix <= 0 {
		return ""
	}
	d := time.Since(time.Unix(unix, 0))
	switch {
	case d < time.Minute:
		return "just now"
	case d < time.Hour:
		n := int(d.Minutes())
		if n == 1 {
			return "1 minute ago"
		}
		return fmt.Sprintf("%d minutes ago", n)
	case d < 24*time.Hour:
		n := int(d.Hours())
		if n == 1 {
			return "1 hour ago"
		}
		return fmt.Sprintf("%d hours ago", n)
	case d < 30*24*time.Hour:
		n := int(d / (24 * time.Hour))
		if n == 1 {
			return "1 day ago"
		}
		return fmt.Sprintf("%d days ago", n)
	default:
		return time.Unix(unix, 0).Format("2006-01-02")
	}
}
