package main

// `reddittui login`, `reddittui auth` and `reddittui logout`.
//
// login (default) uses the browser OAuth authorization-code flow:
// it asks only for the client_id of your own Reddit app (an
// "installed app" needs no secret at all), opens the Reddit
// authorize page in your browser - where you log in and approve,
// including 2FA if enabled - and the backend collects the redirect
// on its loopback listener. No password is ever typed into, stored
// by, or sent through reddit-tui; the backend keeps the resulting
// refresh token in memory only (a restart means logging in again).
//
// login --script is the fallback for script apps on accounts
// WITHOUT 2FA: it prompts username/password with echo disabled and
// forwards them once to the backend's password grant. The password
// is deliberately not hashed for storage: OAuth password grant must
// present the real password to Reddit on each renewal, so a one-way
// hash would be unusable; instead nothing is persisted at all.
//
// auth prints only the logged-in username (exit 1 when logged out).
// In Devvit data-source modes there is no user identity (auth is the
// platform's / managed token), so it just reports the mode.

import (
	"flag"
	"fmt"
	"net"
	"os"
	"strings"
	"time"

	"reddittui/client"
	"reddittui/config"
	"reddittui/utils"

	"golang.org/x/term"
)

func runAuthCommand(cmd string, args []string) int {
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	backendFlag := fs.String("backend", "", "gRPC backend address host:port (overrides config [backend] address)")
	scriptFlag := fs.Bool("script", false, "login: use script-app username/password form instead of the browser flow (no 2FA accounts only)")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	configuration, _ := config.LoadConfig()
	if *backendFlag != "" {
		configuration.Backend.Address = *backendFlag
	}
	rc := client.NewRedditClient(configuration)
	defer rc.Close() //nolint:errcheck

	switch cmd {
	case "logout":
		was, err := rc.Logout()
		if err != nil {
			fmt.Fprintf(os.Stderr, "Logout failed: %v\n", err)
			return 1
		}
		if was {
			fmt.Println("Logged out of Reddit on the backend.")
		} else {
			fmt.Println("Backend was not logged in.")
		}
		return 0

	case "auth":
		health, err := rc.Health()
		if err != nil {
			fmt.Fprintf(os.Stderr, "auth failed: %v\n", err)
			return 1
		}
		if !health.Authenticated {
			fmt.Fprintln(os.Stderr, "Not logged in")
			return 1
		}
		if health.Username == "" {
			// Devvit modes have no Reddit user identity: the backend
			// authenticates via the Devvit platform / managed token.
			fmt.Printf("(Devvit mode: %s, managed token configured)\n", health.DataSource)
			return 0
		}
		fmt.Println(health.Username)
		return 0
	}

	// login
	if *scriptFlag {
		return loginWithPassword(rc, configuration)
	}
	return loginWithBrowser(rc)
}

func loginWithBrowser(rc client.RedditClient) int {
	clientID := promptLine("Reddit client_id (installed app from reddit.com/prefs/apps)", os.Getenv("REDDIT_CLIENT_ID"))
	if clientID == "" {
		fmt.Fprintln(os.Stderr, "error: client_id is required")
		return 2
	}
	clientSecret := ""
	if term.IsTerminal(int(os.Stdin.Fd())) {
		clientSecret = promptSecret("Client secret (just Enter for an installed app)", os.Getenv("REDDIT_CLIENT_SECRET"))
	} else if v := os.Getenv("REDDIT_CLIENT_SECRET"); v != "" {
		clientSecret = v
	}

	resp, err := rc.BeginLogin(clientID, clientSecret)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Login failed: %v\n", err)
		return 1
	}
	fmt.Println("Open this URL in your browser and approve the app:")
	fmt.Println(resp.AuthUrl)
	if err := utils.OpenUrl(resp.AuthUrl); err != nil {
		fmt.Fprintf(os.Stderr, "(could not open browser automatically: %v)\n", err)
	}
	fmt.Print("Waiting for browser approval")
	for time.Now().Unix() < resp.ExpiresAtUnix {
		time.Sleep(time.Second)
		fmt.Print(".")
		poll, err := rc.PollLogin(resp.State)
		if err != nil {
			fmt.Fprintf(os.Stderr, "\nLogin failed: %v\n", err)
			return 1
		}
		if poll.Done {
			fmt.Println()
			if !poll.Success {
				fmt.Fprintf(os.Stderr, "Login failed: %s\n", poll.Error)
				return 1
			}
			fmt.Printf("Logged in as %s\n", poll.Username)
			return 0
		}
	}
	fmt.Fprintln(os.Stderr, "\nLogin timed out.")
	return 1
}

func loginWithPassword(rc client.RedditClient, configuration config.Config) int {
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		fmt.Fprintln(os.Stderr, "login --script requires an interactive terminal (password is read without echo)")
		return 2
	}
	if host, _, err := net.SplitHostPort(configuration.Backend.Address); err == nil &&
		host != "127.0.0.1" && host != "localhost" && host != "::1" {
		fmt.Fprintf(os.Stderr, "Warning: backend %s is not on loopback - your password will be sent to it. Use SSH tunnel/VPN or a TLS-terminating proxy.\n", configuration.Backend.Address)
	}

	clientID := promptLine("Reddit client_id (script app from reddit.com/prefs/apps)", os.Getenv("REDDIT_CLIENT_ID"))
	clientSecret := promptSecret("Reddit client_secret", os.Getenv("REDDIT_CLIENT_SECRET"))
	username := promptLine("Reddit username", os.Getenv("REDDIT_USERNAME"))
	password := promptSecret("Reddit password", "")

	missing := []string{}
	if clientID == "" {
		missing = append(missing, "client_id")
	}
	if clientSecret == "" {
		missing = append(missing, "client_secret")
	}
	if username == "" {
		missing = append(missing, "username")
	}
	if password == "" {
		missing = append(missing, "password")
	}
	if len(missing) > 0 {
		fmt.Fprintf(os.Stderr, "error: missing %s\n", strings.Join(missing, ", "))
		return 2
	}

	resp, err := rc.Login(username, password, clientID, clientSecret)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Login failed: %v\n", err)
		return 1
	}
	fmt.Printf("Logged in as %s\n", resp.Username)
	return 0
}

// promptLine reads one line (no echo control). defaultValue is used
// when the user just presses Enter; it is shown in brackets for
// non-secret values only.
func promptLine(label, defaultValue string) string {
	if defaultValue != "" {
		fmt.Printf("%s [%s]: ", label, defaultValue)
	} else {
		fmt.Printf("%s: ", label)
	}
	line := readLineRaw()
	if strings.TrimSpace(line) == "" {
		return defaultValue
	}
	return strings.TrimSpace(line)
}

// promptSecret reads a value with terminal echo disabled. When a
// default (environment) value exists, empty input keeps it.
func promptSecret(label, defaultValue string) string {
	if defaultValue != "" {
		fmt.Printf("%s (Enter to keep configured value): ", label)
	} else {
		fmt.Printf("%s: ", label)
	}
	data, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Println()
	if err != nil {
		return defaultValue
	}
	if len(data) == 0 {
		return defaultValue
	}
	return string(data)
}

// readLineRaw reads a single line byte-by-byte from stdin so it does
// not buffer bytes that term.ReadPassword needs later.
func readLineRaw() string {
	var buf []byte
	one := make([]byte, 1)
	for {
		n, err := os.Stdin.Read(one)
		if n == 0 || err != nil {
			break
		}
		if one[0] == '\n' {
			break
		}
		buf = append(buf, one[0])
	}
	return string(buf)
}
