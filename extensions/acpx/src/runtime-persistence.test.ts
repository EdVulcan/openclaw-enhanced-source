import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcpRuntime } from "../runtime-api.js";
import { AcpxRuntime } from "./runtime.js";

type TestSessionStore = {
  load(sessionId: string): Promise<Record<string, unknown> | undefined>;
  save(record: Record<string, unknown>): Promise<void>;
};

function makeRuntime(
  baseStore: TestSessionStore,
  options: Partial<ConstructorParameters<typeof AcpxRuntime>[0]> = {},
): {
  runtime: AcpxRuntime;
  wrappedStore: TestSessionStore & { markFresh: (sessionKey: string) => void };
  delegate: {
    close: AcpRuntime["close"];
    ensureSession: AcpRuntime["ensureSession"];
    getStatus: NonNullable<AcpRuntime["getStatus"]>;
    isHealthy(): boolean;
    probeAvailability(): Promise<void>;
  };
} {
  const runtime = new AcpxRuntime({
    cwd: "/tmp",
    sessionStore: baseStore,
    agentRegistry: {
      resolve: (agentName: string) => agentName,
      list: () => ["codex", "openclaw"],
    },
    permissionMode: "approve-reads",
    ...options,
  });

  return {
    runtime,
    wrappedStore: (
      runtime as unknown as {
        sessionStore: TestSessionStore & { markFresh: (sessionKey: string) => void };
      }
    ).sessionStore,
    delegate: (
      runtime as unknown as {
        delegate: {
          close: AcpRuntime["close"];
          ensureSession: AcpRuntime["ensureSession"];
          getStatus: NonNullable<AcpRuntime["getStatus"]>;
          isHealthy(): boolean;
          probeAvailability(): Promise<void>;
        };
      }
    ).delegate,
  };
}

describe("AcpxRuntime session persistence", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("persists session state across loads", async () => {
    const storeData: Record<string, Record<string, unknown>> = {};
    const baseStore: TestSessionStore = {
      load: vi.fn(async (sessionId: string) => storeData[sessionId]),
      save: vi.fn(async (record: Record<string, unknown>) => {
        const sessionId = (record as { name?: string }).name as string;
        storeData[sessionId] = record;
      }),
    };

    const { runtime, wrappedStore } = makeRuntime(baseStore);

    await runtime.prepareFreshSession({
      sessionKey: "agent:codex:test-persist",
    });

    await wrappedStore.save({
      acpxRecordId: "test-record-123",
      name: "agent:codex:test-persist",
      testData: "persistence-test",
    } as never);

    const loaded = await wrappedStore.load("agent:codex:test-persist");
    expect(loaded).toEqual({
      acpxRecordId: "test-record-123",
      name: "agent:codex:test-persist",
      testData: "persistence-test",
    });
  });

  it("handles multiple independent sessions", async () => {
    const storeData: Record<string, Record<string, unknown>> = {};
    const baseStore: TestSessionStore = {
      load: vi.fn(async (sessionId: string) => storeData[sessionId]),
      save: vi.fn(async (record: Record<string, unknown>) => {
        const sessionId = (record as { name?: string }).name as string;
        storeData[sessionId] = record;
      }),
    };

    const { runtime, wrappedStore } = makeRuntime(baseStore);

    await runtime.prepareFreshSession({
      sessionKey: "agent:codex:test-multi-1",
    });

    await runtime.prepareFreshSession({
      sessionKey: "agent:codex:test-multi-2",
    });

    await wrappedStore.save({
      acpxRecordId: "record-1",
      name: "agent:codex:test-multi-1",
      data: "first",
    } as never);

    await wrappedStore.save({
      acpxRecordId: "record-2",
      name: "agent:codex:test-multi-2",
      data: "second",
    } as never);

    const first = await wrappedStore.load("agent:codex:test-multi-1");
    const second = await wrappedStore.load("agent:codex:test-multi-2");

    expect(first?.data).toBe("first");
    expect(second?.data).toBe("second");
    expect(first?.acpxRecordId).not.toBe(second?.acpxRecordId);
  });

  it("returns undefined for non-existent sessions", async () => {
    const baseStore: TestSessionStore = {
      load: vi.fn(async () => undefined),
      save: vi.fn(async () => {}),
    };

    const { wrappedStore } = makeRuntime(baseStore);

    const result = await wrappedStore.load("agent:codex:non-existent");
    expect(result).toBeUndefined();
  });

  it("allows overwriting existing session data", async () => {
    const storeData: Record<string, Record<string, unknown>> = {};
    const baseStore: TestSessionStore = {
      load: vi.fn(async (sessionId: string) => storeData[sessionId]),
      save: vi.fn(async (record: Record<string, unknown>) => {
        const sessionId = (record as { name?: string }).name as string;
        storeData[sessionId] = record;
      }),
    };

    const { runtime, wrappedStore } = makeRuntime(baseStore);

    await runtime.prepareFreshSession({
      sessionKey: "agent:codex:test-overwrite",
    });

    await wrappedStore.save({
      acpxRecordId: "original",
      name: "agent:codex:test-overwrite",
      value: 1,
    } as never);

    await wrappedStore.save({
      acpxRecordId: "updated",
      name: "agent:codex:test-overwrite",
      value: 2,
    } as never);

    const result = await wrappedStore.load("agent:codex:test-overwrite");
    expect(result?.acpxRecordId).toBe("updated");
    expect(result?.value).toBe(2);
  });
});
