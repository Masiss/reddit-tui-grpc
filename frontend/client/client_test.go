package client

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"
	"time"

	redditv1 "reddittui/internal/pb/reddit/v1"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
)

type fakeServer struct {
	redditv1.UnimplementedRedditServiceServer
}

func (fakeServer) GetSubredditPosts(_ context.Context, req *redditv1.ListPostsRequest) (*redditv1.ListPostsResponse, error) {
	if req.Subreddit == "nope" {
		return nil, status.Error(codes.NotFound, "subreddit not found")
	}
	return &redditv1.ListPostsResponse{
		After: "t3_p1",
		Posts: []*redditv1.Post{{
			Id: "p1", Title: "Hello", Author: "alice", Subreddit: req.Subreddit,
			Permalink: "/r/test/comments/p1/hello/", Score: 42, NumComments: 3,
			CreatedUtc: time.Now().Add(-2 * time.Hour).Unix(),
			ImageUrl:   "https://i.redd.it/p1.jpg", Hint: "image",
		}},
	}, nil
}

func (fakeServer) GetComments(_ context.Context, req *redditv1.GetCommentsRequest) (*redditv1.GetCommentsResponse, error) {
	if req.PostId != "p1" {
		return nil, status.Errorf(codes.NotFound, "bad post_id %q", req.PostId)
	}
	return &redditv1.GetCommentsResponse{
		Post: &redditv1.Post{Id: "p1", Title: "Hello", Author: "alice", Subreddit: "test",
			Permalink: "/r/test/comments/p1/hello/", Score: 42, CreatedUtc: 1700000000,
			ImageUrl: "https://i.redd.it/p1.jpg", Url: "https://i.redd.it/p1.jpg"},
		Comments: []*redditv1.Comment{
			{Id: "c1", Author: "bob", Body: "top", Score: 5, Depth: 0, CreatedUtc: 1700000100},
			{Id: "c2", Author: "carol", Body: "nested", Score: 1, Depth: 1, CreatedUtc: 1700000200},
		},
	}, nil
}

func (fakeServer) Login(_ context.Context, req *redditv1.LoginRequest) (*redditv1.LoginResponse, error) {
	if req.Username == "" || req.Password == "" || req.ClientId == "" || req.ClientSecret == "" {
		return nil, status.Error(codes.InvalidArgument, "missing credentials")
	}
	if req.Password != "pw123" {
		return nil, status.Error(codes.Unavailable, "Reddit rejected the credentials")
	}
	return &redditv1.LoginResponse{Username: req.Username, ExpiresAtUnix: 4102444800}, nil
}

func (fakeServer) Health(_ context.Context, _ *redditv1.HealthRequest) (*redditv1.HealthResponse, error) {
	return &redditv1.HealthResponse{Status: "ok", DataSource: "mock", Authenticated: true, Username: "alice"}, nil
}

func (fakeServer) BeginLogin(_ context.Context, req *redditv1.BeginLoginRequest) (*redditv1.BeginLoginResponse, error) {
	if req.ClientId == "" {
		return nil, status.Error(codes.InvalidArgument, "missing client_id")
	}
	return &redditv1.BeginLoginResponse{
		AuthUrl:       "https://www.reddit.com/api/v1/authorize?state=st1",
		State:         "st1",
		ExpiresAtUnix: 4102444800,
	}, nil
}

func (fakeServer) PollLogin(_ context.Context, req *redditv1.PollLoginRequest) (*redditv1.PollLoginResponse, error) {
	if req.State != "st1" {
		return nil, status.Error(codes.InvalidArgument, "unknown state")
	}
	return &redditv1.PollLoginResponse{Done: true, Success: true, Username: "alice"}, nil
}

func (fakeServer) Logout(_ context.Context, _ *redditv1.LogoutRequest) (*redditv1.LogoutResponse, error) {
	return &redditv1.LogoutResponse{WasAuthenticated: true}, nil
}

func (fakeServer) GetImage(_ context.Context, _ *redditv1.GetImageRequest) (*redditv1.GetImageResponse, error) {
	return &redditv1.GetImageResponse{Data: []byte("imgbytes"), MimeType: "image/jpeg"}, nil
}

func testClient(t *testing.T) RedditClient {
	t.Helper()
	lis := bufconn.Listen(1024 * 1024)
	srv := grpc.NewServer()
	redditv1.RegisterRedditServiceServer(srv, fakeServer{})
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)
	conn, err := grpc.NewClient("passthrough:///bufconn",
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) {
			return lis.DialContext(ctx)
		}),
		grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return NewRedditClientWithConn(conn, 5*time.Second)
}

func TestGetSubredditPostsMapsProto(t *testing.T) {
	c := testClient(t)
	posts, err := c.GetSubredditPosts("test", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(posts.Posts) != 1 || posts.After != "t3_p1" {
		t.Fatalf("unexpected: %+v", posts)
	}
	p := posts.Posts[0]
	if p.Id != "p1" || p.ImageUrl == "" || p.TotalLikes != "42 points" || p.TotalComments != "3" {
		t.Errorf("bad mapping: %+v", p)
	}
	if !strings.Contains(p.Description(), "[image: i]") {
		t.Errorf("description should advertise image: %q", p.Description())
	}
	if !strings.Contains(p.FriendlyDate, "hour") {
		t.Errorf("friendly date: %q", p.FriendlyDate)
	}
}

func TestGetSubredditPostsNotFound(t *testing.T) {
	c := testClient(t)
	_, err := c.GetSubredditPosts("nope", "")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}

func TestGetCommentsByUrlAndId(t *testing.T) {
	c := testClient(t)
	for _, ref := range []string{"/r/test/comments/p1/hello/", "p1", "t3_p1"} {
		comments, err := c.GetComments(ref)
		if err != nil {
			t.Fatalf("%s: %v", ref, err)
		}
		if len(comments.Comments) != 2 || comments.Comments[1].Depth != 1 {
			t.Errorf("%s: bad comments %+v", ref, comments.Comments)
		}
		if comments.PostId != "p1" || comments.PostImageUrl == "" {
			t.Errorf("%s: bad post fields %+v", ref, comments)
		}
	}
}

func TestGetImage(t *testing.T) {
	c := testClient(t)
	data, mime, err := c.GetImage("https://i.redd.it/p1.jpg")
	if err != nil || string(data) != "imgbytes" || mime != "image/jpeg" {
		t.Fatalf("data=%q mime=%q err=%v", data, mime, err)
	}
}

func TestLoginLogout(t *testing.T) {
	c := testClient(t)
	resp, err := c.Login("alice", "pw123", "cid", "csecret")
	if err != nil {
		t.Fatal(err)
	}
	if resp.Username != "alice" || resp.ExpiresAtUnix != 4102444800 {
		t.Errorf("bad login resp: %+v", resp)
	}
	if _, err := c.Login("alice", "wrong", "cid", "csecret"); err == nil {
		t.Error("expected rejection for wrong password")
	}
	was, err := c.Logout()
	if err != nil || !was {
		t.Errorf("logout was=%v err=%v", was, err)
	}
}

func TestBrowserLoginAndAuthStatus(t *testing.T) {
	c := testClient(t)
	begin, err := c.BeginLogin("cid", "")
	if err != nil {
		t.Fatal(err)
	}
	if begin.State != "st1" || begin.AuthUrl == "" {
		t.Errorf("bad begin: %+v", begin)
	}
	poll, err := c.PollLogin("st1")
	if err != nil || !poll.Done || !poll.Success || poll.Username != "alice" {
		t.Errorf("bad poll: %+v err=%v", poll, err)
	}
	health, err := c.Health()
	if err != nil || !health.Authenticated || health.Username != "alice" {
		t.Errorf("bad health: %+v err=%v", health, err)
	}
}

func TestPostIdFromRef(t *testing.T) {
	if got := PostIdFromRef("https://www.reddit.com/r/x/comments/abc123/title/"); got != "abc123" {
		t.Errorf("got %q", got)
	}
	if got := PostIdFromRef("p1"); got != "" {
		t.Errorf("bare id should give empty, got %q", got)
	}
}
