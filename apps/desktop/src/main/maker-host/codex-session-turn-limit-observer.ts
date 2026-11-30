import { Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { isSessionTurnLimitErrorMessage } from '@cindy/maker-core';

const MAX_ERROR_FRAME_CHARS = 64 * 1024;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Observe the final HTTP response, including local bridge handlers, without
 * changing its bytes. Only an actual error envelope can trigger the receipt;
 * output text quoting an error code is never evidence of a rejection. */
export function createCodexSessionTurnLimitObserver(options: {
  contentType: string;
  contentEncoding: string;
  httpError?: boolean;
  onRejected(): void;
}): Transform | null {
  if (options.contentEncoding.trim() && options.contentEncoding.trim().toLowerCase() !== 'identity') return null;
  const sse = options.contentType.toLowerCase().includes('text/event-stream');
  if (!sse && !options.contentType.toLowerCase().includes('json')) return null;
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let finished = false;
  let discardingFrame = false;

  const inspect = (text: string, eventType?: string): void => {
    if (finished) return;
    try {
      const payload = record(JSON.parse(text));
      if (!payload) return;
      const type = payload.type ?? eventType;
      const errorEnvelope = record(payload.error) ?? record(record(payload.response)?.error);
      const errorEvent = type === 'error' || type === 'response.failed';
      if (sse && !errorEvent && (type !== undefined || !errorEnvelope)) return;
      const error = errorEnvelope ?? (options.httpError || errorEvent ? payload : null);
      if (!error) return;
      if (![error.code, error.providerErrorCode, error.message].some(value =>
        typeof value === 'string' && isSessionTurnLimitErrorMessage(value))) return;
      finished = true;
      options.onRejected();
    } catch {
      // Malformed/unknown diagnostics do not affect forwarding or turn state.
    }
  };
  const frame = (): void => {
    if (!discardingFrame && pending) {
      if (sse) {
        const lines = pending.split(/\r?\n/);
        const data = lines.filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        const eventType = lines.filter(line => line.startsWith('event:')).at(-1)?.slice(6).trim();
        if (data) inspect(data, eventType);
      } else inspect(pending);
    }
    pending = '';
    discardingFrame = false;
  };
  const observe = (text: string): void => {
    if (!sse) {
      if (discardingFrame) return;
      if (pending.length + text.length > MAX_ERROR_FRAME_CHARS) {
        pending = ''; discardingFrame = true; return;
      }
      pending += text;
      inspect(pending);
      return;
    }
    const input = pending + text;
    let start = 0;
    const delimiter = /\r?\n\r?\n/g;
    for (let match = delimiter.exec(input); match; match = delimiter.exec(input)) {
      if (!discardingFrame && match.index - start <= MAX_ERROR_FRAME_CHARS) {
        pending = input.slice(start, match.index);
        frame();
        if (finished) return;
      }
      discardingFrame = false;
      start = match.index + match[0].length;
    }
    const tail = input.slice(start);
    if (tail.length > MAX_ERROR_FRAME_CHARS) {
      // Keep just enough bytes to recognize a delimiter split across chunks.
      pending = tail.slice(-3);
      discardingFrame = true;
    } else {
      pending = tail;
    }
  };
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      this.push(chunk);
      if (!finished) observe(decoder.write(chunk));
      callback();
    },
    flush(callback) {
      if (!finished) { observe(decoder.end()); frame(); }
      callback();
    },
  });
}
