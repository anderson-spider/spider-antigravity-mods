/**
 * @fileoverview Shared bounded-frame transport constants and client decoder/reassembler
 * for `usage_monitor_api` over stdio MCP JSON-RPC.
 *
 * Keeps every inbound JSON-RPC line well below Antigravity's stdio frame limit even on
 * massive multi-subagent sessions (e.g. 20+ MiB raw telemetry payloads):
 * - Small payloads fit inline as `{ status, ok, data }` with zero overhead.
 * - Oversized payloads are gzip+base64 encoded (when supported by the client) and, if still
 *   larger than the per-frame budget, split across sequential `GET /api/_mcp/chunk` calls.
 */

export const MCP_CHUNK_PATH = '/api/_mcp/chunk';
export const DEFAULT_MAX_FRAME_BYTES = 512 * 1024;
export const MIN_MAX_FRAME_BYTES = 4096;
export const MAX_TRANSFER_CHUNKS = 4096;
export const ENCODING_GZIP_BASE64 = 'gzip+base64';
export const ENCODING_UTF8 = 'utf8';

function createAbortError() {
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  return err;
}

function safeParseJson(body) {
  if (typeof body !== 'string') return body ?? {};
  try {
    return JSON.parse(body);
  } catch {
    return { raw: body };
  }
}

export function supportsGzipTransport() {
  return (
    typeof DecompressionStream === 'function' &&
    typeof Blob === 'function' &&
    typeof Response === 'function' &&
    (typeof Uint8Array.fromBase64 === 'function' || typeof atob === 'function')
  );
}

export function getClientTransportCaps() {
  return {
    encoding: supportsGzipTransport() ? ENCODING_GZIP_BASE64 : ENCODING_UTF8,
  };
}

function base64ToBytes(b64) {
  if (typeof Uint8Array.fromBase64 === 'function') {
    return Uint8Array.fromBase64(b64);
  }
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function gunzipBytesToText(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

export async function decodeTransportPayload(encodedText, encoding) {
  if (encoding === ENCODING_UTF8) {
    return safeParseJson(encodedText);
  }
  if (encoding === ENCODING_GZIP_BASE64) {
    if (!supportsGzipTransport()) {
      throw new Error('Gzip transport decoding is unavailable in this environment');
    }
    const bytes = base64ToBytes(String(encodedText || ''));
    const text = await gunzipBytesToText(bytes);
    return safeParseJson(text);
  }
  throw new Error(`Unsupported MCP transport encoding: ${String(encoding)}`);
}

/**
 * Resolves a `usage_monitor_api` tool result into `{ ok, status, data }`, transparently
 * decoding `encoded` frames and reassembling `chunked` multi-frame transfers.
 *
 * @param {object | null | undefined} initialResult
 * @param {(query: { transferId: string, chunkIndex: number }) => Promise<object>} fetchChunk
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ ok: boolean, status: number, data: unknown }>}
 */
export async function resolveMcpApiToolResult(initialResult, fetchChunk, signal) {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const structured = initialResult?.structuredContent;
  if (structured && typeof structured === 'object' && 'status' in structured) {
    const status = Number(structured.status || 200);
    const ok = Boolean(structured.ok ?? (status >= 200 && status < 300));

    if (structured.chunked && typeof structured.chunked === 'object') {
      const first = structured.chunked;
      const transferId = typeof first.transferId === 'string' ? first.transferId : '';
      const encoding = typeof first.encoding === 'string' ? first.encoding : ENCODING_UTF8;
      const totalChunks = Number(first.totalChunks || 0);
      if (
        !transferId ||
        first.chunkIndex !== 0 ||
        !Number.isInteger(totalChunks) ||
        totalChunks < 1 ||
        totalChunks > MAX_TRANSFER_CHUNKS ||
        typeof first.chunk !== 'string'
      ) {
        throw new Error('Malformed chunked MCP API response');
      }

      const parts = new Array(totalChunks);
      parts[0] = first.chunk;

      for (let i = 1; i < totalChunks; i += 1) {
        if (signal?.aborted) {
          throw createAbortError();
        }
        const chunkResult = await fetchChunk({ transferId, chunkIndex: i });
        if (signal?.aborted) {
          throw createAbortError();
        }
        const nextStructured = chunkResult?.structuredContent;
        const nextChunk = nextStructured?.chunked;
        if (
          chunkResult?.isError ||
          !nextChunk ||
          nextChunk.transferId !== transferId ||
          nextChunk.chunkIndex !== i ||
          typeof nextChunk.chunk !== 'string'
        ) {
          const errMsg =
            nextStructured?.data?.error ||
            `Failed to fetch MCP response chunk ${i + 1}/${totalChunks}`;
          throw new Error(String(errMsg));
        }
        parts[i] = nextChunk.chunk;
      }

      const data = await decodeTransportPayload(parts.join(''), encoding);
      if (signal?.aborted) {
        throw createAbortError();
      }
      return { ok, status, data };
    }

    if (structured.encoded && typeof structured.encoded === 'object') {
      const data = await decodeTransportPayload(
        structured.encoded.data,
        structured.encoded.encoding
      );
      if (signal?.aborted) {
        throw createAbortError();
      }
      return { ok, status, data };
    }

    return { ok, status, data: structured.data ?? {} };
  }

  const errorText = Array.isArray(initialResult?.content)
    ? initialResult.content
        .filter((c) => c?.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n')
    : '';
  return {
    ok: !initialResult?.isError,
    status: initialResult?.isError ? 500 : 200,
    data: initialResult?.isError ? { error: errorText || 'MCP tool call failed' } : {},
  };
}
