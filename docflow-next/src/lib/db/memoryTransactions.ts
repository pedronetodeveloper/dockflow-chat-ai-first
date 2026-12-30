import { AsyncLocalStorage } from 'node:async_hooks';

export { isMemoryStubMode } from '@/lib/db/mongo';

export type MemoryTransactionRestore = () => void;
export type MemoryTransactionSnapshot =
  | MemoryTransactionRestore
  | { restore: MemoryTransactionRestore };
export type MemoryTransactionCapture = () => MemoryTransactionSnapshot;

type CapturedValue =
  | { kind: 'container'; node: ContainerSnapshot }
  | { kind: 'terminal'; value: unknown };

type CapturedProperty = {
  key: PropertyKey;
  descriptor: PropertyDescriptor;
};

type ContainerSnapshot =
  | {
      kind: 'properties';
      target: object;
      prototype: object | null;
      properties: CapturedProperty[];
    }
  | {
      kind: 'map';
      target: Map<unknown, unknown>;
      prototype: object | null;
      properties: CapturedProperty[];
      entries: Array<[CapturedValue, CapturedValue]>;
    }
  | {
      kind: 'set';
      target: Set<unknown>;
      prototype: object | null;
      properties: CapturedProperty[];
      values: CapturedValue[];
    }
  | {
      kind: 'date';
      target: Date;
      prototype: object | null;
      properties: CapturedProperty[];
      timestamp: number;
    };

type MemoryTransactionContext = {
  active: boolean;
};

const participants = new Map<string, MemoryTransactionCapture>();
const transactionContext = new AsyncLocalStorage<MemoryTransactionContext>();
let lockTail: Promise<void> = Promise.resolve();

export function registerMemoryTransactionParticipant(
  name: string,
  captureSnapshot: MemoryTransactionCapture,
): void {
  participants.set(name, captureSnapshot);
}

function cloneTerminal(value: unknown): unknown {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return value;
  }

  if (typeof value === 'function') {
    return value;
  }

  if (Buffer.isBuffer(value)) {
    return Buffer.from(value);
  }

  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function resolveCapturedValue(value: CapturedValue): unknown {
  return value.kind === 'container' ? value.node.target : value.value;
}

function captureProperties(
  target: object,
  captureValue: (value: unknown) => CapturedValue,
): CapturedProperty[] {
  return Reflect.ownKeys(target).map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor) {
      throw new Error(`Unable to capture property ${String(key)}.`);
    }

    const capturedDescriptor = { ...descriptor };
    if ('value' in descriptor) {
      capturedDescriptor.value = captureValue(descriptor.value);
    }

    return {
      key,
      descriptor: capturedDescriptor,
    };
  });
}

function restoreProperties(snapshot: ContainerSnapshot): void {
  const originalKeys = new Set(snapshot.properties.map(({ key }) => key));

  for (const key of Reflect.ownKeys(snapshot.target)) {
    if (!originalKeys.has(key)) {
      Reflect.deleteProperty(snapshot.target, key);
    }
  }

  for (const { key, descriptor } of snapshot.properties) {
    const restoredDescriptor = { ...descriptor };
    if ('value' in descriptor) {
      restoredDescriptor.value = resolveCapturedValue(descriptor.value as CapturedValue);
    }
    Object.defineProperty(snapshot.target, key, restoredDescriptor);
  }

  if (Object.getPrototypeOf(snapshot.target) !== snapshot.prototype) {
    Object.setPrototypeOf(snapshot.target, snapshot.prototype);
  }
}

export function captureMemoryValue(root: unknown): MemoryTransactionRestore {
  const capturedObjects = new WeakMap<object, CapturedValue>();
  const nodes: ContainerSnapshot[] = [];

  const captureValue = (value: unknown): CapturedValue => {
    if ((typeof value !== 'object' || value === null) && typeof value !== 'function') {
      return { kind: 'terminal', value };
    }

    const objectValue = value as object;
    const existing = capturedObjects.get(objectValue);
    if (existing) {
      return existing;
    }

    if (Array.isArray(objectValue) || isPlainObject(objectValue)) {
      const node: ContainerSnapshot = {
        kind: 'properties',
        target: objectValue,
        prototype: Object.getPrototypeOf(objectValue),
        properties: [],
      };
      const captured: CapturedValue = { kind: 'container', node };
      capturedObjects.set(objectValue, captured);
      nodes.push(node);
      node.properties = captureProperties(objectValue, captureValue);
      return captured;
    }

    if (objectValue instanceof Map) {
      const node: ContainerSnapshot = {
        kind: 'map',
        target: objectValue,
        prototype: Object.getPrototypeOf(objectValue),
        properties: [],
        entries: [],
      };
      const captured: CapturedValue = { kind: 'container', node };
      capturedObjects.set(objectValue, captured);
      nodes.push(node);
      node.properties = captureProperties(objectValue, captureValue);
      node.entries = Array.from(objectValue, ([key, entryValue]) => [
        captureValue(key),
        captureValue(entryValue),
      ]);
      return captured;
    }

    if (objectValue instanceof Set) {
      const node: ContainerSnapshot = {
        kind: 'set',
        target: objectValue,
        prototype: Object.getPrototypeOf(objectValue),
        properties: [],
        values: [],
      };
      const captured: CapturedValue = { kind: 'container', node };
      capturedObjects.set(objectValue, captured);
      nodes.push(node);
      node.properties = captureProperties(objectValue, captureValue);
      node.values = Array.from(objectValue, (setValue) => captureValue(setValue));
      return captured;
    }

    if (objectValue instanceof Date) {
      const node: ContainerSnapshot = {
        kind: 'date',
        target: objectValue,
        prototype: Object.getPrototypeOf(objectValue),
        properties: [],
        timestamp: Date.prototype.getTime.call(objectValue),
      };
      const captured: CapturedValue = { kind: 'container', node };
      capturedObjects.set(objectValue, captured);
      nodes.push(node);
      node.properties = captureProperties(objectValue, captureValue);
      return captured;
    }

    const terminal: CapturedValue = {
      kind: 'terminal',
      value: cloneTerminal(value),
    };
    capturedObjects.set(objectValue, terminal);
    return terminal;
  };

  captureValue(root);

  return () => {
    for (const node of nodes) {
      if (node.kind === 'map') {
        Map.prototype.clear.call(node.target);
        for (const [key, value] of node.entries) {
          Map.prototype.set.call(
            node.target,
            resolveCapturedValue(key),
            resolveCapturedValue(value),
          );
        }
      } else if (node.kind === 'set') {
        Set.prototype.clear.call(node.target);
        for (const value of node.values) {
          Set.prototype.add.call(node.target, resolveCapturedValue(value));
        }
      } else if (node.kind === 'date') {
        Date.prototype.setTime.call(node.target, node.timestamp);
      }
      restoreProperties(node);
    }
  };
}

async function acquireMemoryTransactionLock(): Promise<MemoryTransactionRestore> {
  const previous = lockTail;
  let release!: MemoryTransactionRestore;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });

  lockTail = previous.catch(() => undefined).then(() => current);
  await previous.catch(() => undefined);
  return release;
}

function restoreSnapshot(snapshot: MemoryTransactionSnapshot): void {
  if (typeof snapshot === 'function') {
    snapshot();
    return;
  }
  snapshot.restore();
}

export async function withMemoryTransaction<T>(fn: () => Promise<T>): Promise<T> {
  if (transactionContext.getStore()?.active) {
    return fn();
  }

  const release = await acquireMemoryTransactionLock();
  const context: MemoryTransactionContext = { active: true };

  return transactionContext.run(context, async () => {
    const snapshots: MemoryTransactionSnapshot[] = [];

    try {
      for (const captureSnapshot of Array.from(participants.values())) {
        snapshots.push(captureSnapshot());
      }
      return await fn();
    } catch (error) {
      for (let index = snapshots.length - 1; index >= 0; index -= 1) {
        try {
          restoreSnapshot(snapshots[index]);
        } catch {
          // Preserve the original transaction or capture failure.
        }
      }
      throw error;
    } finally {
      context.active = false;
      release();
    }
  });
}
