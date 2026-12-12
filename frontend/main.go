package main

import (
	"flag"
	"fmt"
	"log/slog"
	"os"
	"reddittui/components"
	"reddittui/config"
	"reddittui/utils"

	tea "github.com/charmbracelet/bubbletea"
)

const version = "v0.3.9"

type CliArgs struct {
	subreddit   string
	postId      string
	backendAddr string
	showVersion bool
}

func main() {
	if len(os.Args) > 1 && (os.Args[1] == "login" || os.Args[1] == "logout" || os.Args[1] == "auth") {
		os.Exit(runAuthCommand(os.Args[1], os.Args[2:]))
	}

	configuration, _ := config.LoadConfig()

	logFile, err := utils.InitLogger(configuration.Core.LogLevel)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Could not open logfile: %v\n", err)
	}

	defer logFile.Close()

	var args CliArgs
	flag.StringVar(&args.postId, "post", "", "Post id")
	flag.StringVar(&args.subreddit, "subreddit", "", "Subreddit")
	flag.StringVar(&args.backendAddr, "backend", "", "gRPC backend address host:port (overrides config [backend] address)")
	flag.BoolVar(&args.showVersion, "version", false, "Version")
	flag.Parse()

	if args.showVersion {
		fmt.Printf("reddittui version %s\n", version)
		os.Exit(0)
	}

	if args.backendAddr != "" {
		configuration.Backend.Address = args.backendAddr
	}

	reddit := components.NewRedditTui(configuration, args.subreddit, args.postId)
	p := tea.NewProgram(reddit, tea.WithAltScreen())

	if _, err := p.Run(); err != nil {
		slog.Error("Error running reddittui, see logfile for details", "error", err)
		os.Exit(1)
	}
}
