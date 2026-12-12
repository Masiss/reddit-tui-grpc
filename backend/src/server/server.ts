import type {IncomingMessage, ServerResponse} from 'node:http'
import {DevvitDataSource} from './devvitDataSource.ts'
import {createExternalHandler} from './externalEndpoints.ts'

/**
 * Devvit HTTP entry. The app is headless: it exposes only the
 * `/external/v1/*` routes (declared in devvit.json) so a trusted
 * external service can call it with a managed token - see
 * docs/ARCHITECTURE.md. The game/counter demo routes from the
 * original terminal-surf template were removed as unused.
 */
let externalHandler: ReturnType<typeof createExternalHandler> | undefined
function getExternalHandler() {
  externalHandler ??= createExternalHandler(new DevvitDataSource())
  return externalHandler
}

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    if (await getExternalHandler()(reqMsg, rspMsg)) return
    writeJson(404, {error: 'not found'}, rspMsg)
  } catch (err) {
    const msg = `server error; ${err instanceof Error ? err.stack : err}`
    console.error(msg)
    writeJson(500, {error: msg}, rspMsg)
  }
}

function writeJson(
  status: number,
  body: unknown,
  rspMsg: ServerResponse,
): void {
  const text = JSON.stringify(body)
  rspMsg.writeHead(status, {
    'Content-Length': Buffer.byteLength(text),
    'Content-Type': 'application/json',
  })
  rspMsg.end(text)
}
