#!/usr/bin/env -S node --experimental-strip-types --no-warnings=ExperimentalWarning
/**
 * Standalone gRPC entrypoint: `npm run serve:grpc`
 * Binds 127.0.0.1:50051 by default (GRPC_BIND / GRPC_PORT override).
 * DATA_SOURCE=reddit-json (default, local Devvit-unreachable mode) or
 * DATA_SOURCE=devvit (only meaningful inside the Devvit runtime; kept
 * for symmetry/testing - see docs/ARCHITECTURE.md).
 */
import * as fs from 'node:fs'
import * as grpc from '@grpc/grpc-js'
import {createDataSource} from './factory.ts'
import {createRedditGrpcServer} from './grpcServer.ts'

const kind = process.env.DATA_SOURCE || 'reddit-json'
const bind = process.env.GRPC_BIND || '127.0.0.1'
const port = Number(process.env.GRPC_PORT || 50051)
const token = process.env.GRPC_TOKEN || undefined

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

const ds = await createDataSource(kind)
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
