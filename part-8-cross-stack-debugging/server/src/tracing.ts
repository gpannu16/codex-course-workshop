import {
  context,
  isSpanContextValid,
  propagation,
  ROOT_CONTEXT,
  trace,
  type Context,
  type Link,
  type SpanContext,
  type TextMapGetter,
  type TextMapSetter,
} from '@opentelemetry/api';

export type TraceCarrier = Record<string, string>;
type UnknownCarrier = Record<string, unknown>;

const setter: TextMapSetter<TraceCarrier> = {
  set(carrier, key, value) {
    carrier[key] = value;
  },
};

const getter: TextMapGetter<UnknownCarrier> = {
  get(carrier, key) {
    const value = carrier[key] ?? carrier[key.toLowerCase()];
    return typeof value === 'string' ? value : undefined;
  },
  keys(carrier) {
    return Object.keys(carrier);
  },
};

export function injectTraceContext(carrier: TraceCarrier, activeContext: Context = context.active()): TraceCarrier {
  propagation.inject(activeContext, carrier, setter);
  return carrier;
}

export function extractTraceContext(carrier: unknown, parentContext: Context = context.active()): Context {
  if (typeof carrier !== 'object' || carrier === null) return parentContext;
  return propagation.extract(parentContext, carrier as UnknownCarrier, getter);
}

export function traceparentFromContext(activeContext: Context = context.active()): string | undefined {
  const spanContext = trace.getSpan(activeContext)?.spanContext();
  return spanContext ? traceparentFor(spanContext) : undefined;
}

export function traceparentFor(spanContext: SpanContext): string | undefined {
  if (!isSpanContextValid(spanContext)) return undefined;
  const flags = (spanContext.traceFlags & 0xff).toString(16).padStart(2, '0');
  return `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`;
}

export function isValidTraceparent(value: unknown): value is string {
  if (typeof value !== 'string' || !/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(value)) return false;
  const [, traceId, spanId] = value.split('-');
  return traceId !== '00000000000000000000000000000000' && spanId !== '0000000000000000';
}

export function traceparentFromHeader(value: string | string[] | undefined): string | undefined {
  const candidate = Array.isArray(value) ? value[0] : value;
  return isValidTraceparent(candidate) ? candidate : undefined;
}

export function contextFromTraceparent(traceparent: string | null | undefined): Context {
  if (!isValidTraceparent(traceparent)) return ROOT_CONTEXT;
  return extractTraceContext({ traceparent }, ROOT_CONTEXT);
}

export function spanLinksFromTraceparent(
  traceparent: string | null | undefined,
  reason?: string,
): Link[] {
  const linkedContext = contextFromTraceparent(traceparent);
  const spanContext = trace.getSpan(linkedContext)?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return [];
  return [{
    context: spanContext,
    ...(reason ? { attributes: { 'auction.trace_link.reason': reason } } : {}),
  }];
}
