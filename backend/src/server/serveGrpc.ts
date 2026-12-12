#!/usr/bin/env -S node --experimental-strip-types --no-warnings=ExperimentalWarning
/**
 * Standalone gRPC entrypoint: `npm run serve:grpc`
 * Binds 127.0.0.1:50051 by default (GRPC_BIND / GRPC_PORT override).
 * DATA_SOURCE=devvit-external (default: forwards to the deployed
 * Devvit app's /external/v1/* endpoints with DEVVIT_MANAGED_TOKEN),
 * reddit-json (legacy direct Reddit Data API, needs an approved
 * prefs/apps OAuth app), or devvit (only meaningful inside the
 * Devvit runtime; kept for symmetry/testing).
 */
import * as fs from 'node:fs'
import * as grpc from '@grpc/grpc-js'
import {createDataSource} from './factory.ts'
import {createRedditGrpcServer} from './grpcServer.ts'

let kind = process.env.DATA_SOURCE || 'devvit-external'
let bind = process.env.GRPC_BIND || '127.0.0.1'
let port = Number(process.env.GRPC_PORT || 50051)
let token = process.env.GRPC_TOKEN || undefined

// Minimal .env support so `serve:grpc` works after copying .env.example
// without requiring a shell loader. Real env always wins.
try {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i)
    const key = m?.[1]
    if (key && !(key in process.env))
      process.env[key] = m[2]?.replace(/^["']|["']$/g, '')
  }
} catch {
  /* no .env file - fine */
}

// Re-read after .env loading above filled process.env.
kind = process.env.DATA_SOURCE || kind
bind = process.env.GRPC_BIND || bind
port = Number(process.env.GRPC_PORT || port)
token = process.env.GRPC_TOKEN || token

const ds = await createDataSource(kind)
if (kind === 'devvit-external' && !process.env.DEVVIT_MANAGED_TOKEN) {
  console.error(
    '[serve:grpc] DEVVIT_MANAGED_TOKEN is not set - data requests will fail. ' +
      'Create a managed token in the Developer Portal (Developer Settings) and set it in backend/.env.',
  )
}
if (kind === 'reddit-json') {
  console.warn(
    '[serve:grpc] DATA_SOURCE=reddit-json is the legacy direct-API mode ' +
      '(needs an approved prefs/apps app). Prefer devvit-external.',
  )
}
if (kind === 'devvit') {
  console.warn(
    '[serve:grpc] DATA_SOURCE=devvit outside the Devvit runtime will fail ' +
      'on first request (no injected context/credentials). Prefer reddit-json locally.',
  )
}
const server = createRedditGrpcServer(ds, {authToken: token})
server.bindAsync(
  `${bind}:${port}`,
  grpc.ServerCredentials.createInsecure(),
  (err, boundPort) => {
    if (err) {
      console.error(`[serve:grpc] bind failed: ${err.message}`)
      process.exit(1)
    }
    console.log(
      `[serve:grpc] reddit.v1.RedditService on ${bind}:${boundPort} (data_source=${ds.name})`,
    )
    if (!token && bind !== '127.0.0.1') {
      console.warn(
        '[serve:grpc] WARNING: bound beyond localhost without GRPC_TOKEN and without TLS',
      )
    }
  },
)

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`[serve:grpc] ${sig}: shutting down`)
    server.tryShutdown(() => process.exit(0))
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
