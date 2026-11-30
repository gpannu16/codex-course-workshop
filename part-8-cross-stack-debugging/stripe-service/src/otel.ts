import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';

const sdk = new NodeSDK({
  serviceName: process.env.OTEL_SERVICE_NAME ?? 'auction-part-8-mock-stripe',
  traceExporter: new OTLPTraceExporter(),
  instrumentations: [getNodeAutoInstrumentations()],
});

if (process.env.NODE_ENV !== 'test') {
  sdk.start();
  process.once('SIGINT', () => { void sdk.shutdown(); });
  process.once('SIGTERM', () => { void sdk.shutdown(); });
}
