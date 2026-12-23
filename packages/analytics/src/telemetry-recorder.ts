import { randomUUID } from "node:crypto";

import type { MetricsSink, RuntimeEvent } from "@chainmcp/core";
import type { TelemetryEvent, TelemetryRingBuffer } from "@chainmcp/storage";

export interface TelemetryRecordingSinkOptions {
  readonly ringBuffer: TelemetryRingBuffer;
  readonly idFactory?: () => string;
  readonly onError?: (error: unknown) => void;
}

function deriveBundleId(contractName: string | undefined): string | undefined {
  if (contractName === undefined) return undefined;
  const prefix = "bundle:";
  return contractName.startsWith(prefix)
    ? contractName.slice(prefix.length)
    : undefined;
}

export function runtimeEventToTelemetryEvent(
  event: RuntimeEvent,
  id: string = randomUUID(),
): TelemetryEvent {
  const bundleId = deriveBundleId(event.contractName);
  const tokenUsage = event.tokenUsage;
  return {
    id,
    timestamp: event.timestamp,
    tenantId: event.tenantId,
    toolName: event.toolName,
    ...(event.contractName !== undefined
      ? { contractName: event.contractName }
      : {}),
    ...(event.contractRevision !== undefined
      ? { contractRevision: event.contractRevision }
      : {}),
    ...(bundleId !== undefined ? { bundleId } : {}),
    durationMs: event.durationMs,
    isError: event.outcome !== "success",
    ...(event.errorCode !== undefined ? { errorCode: event.errorCode } : {}),
    cached: event.cacheOutcome === "hit",
    ...(tokenUsage !== undefined ? { tokenCount: tokenUsage.count } : {}),
    ...(tokenUsage !== undefined
      ? {
          metadata: {
            tokenMeasurement: tokenUsage.measurement,
            tokenizer: tokenUsage.tokenizer,
            payloadBytes: tokenUsage.payloadBytes,
            ...(event.cacheOutcome !== undefined
              ? { cacheOutcome: event.cacheOutcome }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * Metrics sink that persists each RuntimeEvent once into the telemetry ring
 * buffer. It intentionally records metadata only: no tool inputs or outputs
 * are copied into telemetry.
 */
export class TelemetryRecordingSink implements MetricsSink {
  private readonly ringBuffer: TelemetryRingBuffer;
  private readonly idFactory: () => string;
  private readonly onError: ((error: unknown) => void) | undefined;

  constructor(options: TelemetryRecordingSinkOptions) {
    this.ringBuffer = options.ringBuffer;
    this.idFactory = options.idFactory ?? randomUUID;
    this.onError = options.onError;
  }

  record(event: RuntimeEvent): void {
    try {
      const telemetryEvent = runtimeEventToTelemetryEvent(
        event,
        this.idFactory(),
      );
      void this.ringBuffer.push(telemetryEvent).catch((error: unknown) => {
        this.onError?.(error);
      });
    } catch (error) {
      this.onError?.(error);
    }
  }
}
