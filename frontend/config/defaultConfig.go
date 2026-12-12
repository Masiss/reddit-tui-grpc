package config

const defaultConfiguration = `
#
# Default configuration for reddittui.
# Uncomment to configure
#

#[core]
#bypassCache = false
#logLevel = "Warn"

#[filter]
#keywords = ["drama"]
#subreddits = ["news", "politics"]

#[client]
#timeoutSeconds = 10
#cacheTtlSeconds = 3600

#[server]   # legacy (unused since the gRPC migration; kept for config compatibility)
#domain = "old.reddit.com"
#type = "old"

#[backend]
#address = "127.0.0.1:50051"
#token = ""            # must match GRPC_TOKEN on the backend when set
`
