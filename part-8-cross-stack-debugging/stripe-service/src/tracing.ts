import {
  context,
  isSpanContextValid,
  propagation,
  ROOT_CONTEXT,
  trace,
  type Link,
  type SpanContext,
  type TextMapGetter,
  type TextMapSetter,
} from '@opentelemetry/api';

export type TraceHeaders = Record<string, string>;

const setter: TextMapSetter<TraceHeaders> = {
  set(carrier, key, value) {
    carrier[key] = value;
  },
};

const getter: TextMapGetter<Record<string, unknown>> = {
  get(carrier, key) {
    const value = carrier[key] ?? carrier[key.toLowerCase()];
    return typeof value === 'string' ? value : undefined;
  },
  keys(carrier) {
    return Object.keys(carrier);
  },
};

export function isValidTraceparent(value: unknown): value is string {
  if (typeof value !== 'string' || !/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(value)) return false;
  const [, traceId, spanId] = value.split('-');
  return traceId !== '00000000000000000000000000000000' && spanId !== '0000000000000000';
}

export function traceparentFor(spanContext: SpanContext): string | undefined {
  if (!isSpanContextValid(spanContext)) return undefined;
  const flags = (spanContext.traceFlags & 0xff).toString(16).padStart(2, '0');
  return `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`;
}

export function traceparentFromContext(): string | undefined {
  const spanContext = trace.getSpan(context.active())?.spanContext();
  return spanContext ? traceparentFor(spanContext) : undefined;
}

export function traceparentFromHeader(value: string | string[] | undefined): string | undefined {
  const candidate = Array.isArray(value) ? value[0] : value;
  return isValidTraceparent(candidate) ? candidate : undefined;
}

export function traceHeaders(fallbackTraceparent?: string): TraceHeaders {
  const headers: TraceHeaders = {};
  propagation.inject(context.active(), headers, setter);
  if (!headers.traceparent && isValidTraceparent(fallbackTraceparent)) {
    headers.traceparent = fallbackTraceparent;
  }
  return headers;
}

export function spanLinksFromTraceparent(traceparent: string | undefined, reason: string): Link[] {
  if (!isValidTraceparent(traceparent)) return [];
  const extracted = propagation.extract(ROOT_CONTEXT, { traceparent }, getter);
  const spanContext = trace.getSpan(extracted)?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return [];
  return [{ context: spanContext, attributes: { 'payment.trace_link.reason': reason } }];
}
