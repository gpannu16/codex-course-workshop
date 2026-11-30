import { TraceFlags, type SpanContext } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';

import { isValidTraceparent, traceparentFor, traceparentFromHeader } from './tracing.js';

describe('trace context helpers', () => {
  it('formats and validates W3C traceparent values', () => {
    const spanContext: SpanContext = {
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      traceFlags: TraceFlags.SAMPLED,
      isRemote: false,
    };
    const traceparent = traceparentFor(spanContext);

    expect(traceparent).toBe('00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01');
    expect(isValidTraceparent(traceparent)).toBe(true);
    expect(traceparentFromHeader([traceparent!, 'ignored'])).toBe(traceparent);
  });

  it('rejects malformed and all-zero trace identifiers at persistence boundaries', () => {
    expect(isValidTraceparent(undefined)).toBe(false);
    expect(isValidTraceparent('00-00000000000000000000000000000000-b7ad6b7169203331-01')).toBe(false);
    expect(isValidTraceparent('00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01')).toBe(false);
    expect(traceparentFromHeader('not-a-traceparent')).toBeUndefined();
  });
});
