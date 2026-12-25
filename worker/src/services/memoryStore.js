/**
 * In-memory atomic document store implementing Firestore-style preconditions
 * (exists: false, updateTime) and fault injection for local PoC-1 testing.
 */

export class PreconditionError extends Error {
  constructor(message) {
    super(message);
    this.name = "PreconditionError";
    this.status = 409;
    this.code = "ABORTED_PRECONDITION";
  }
}

export class FaultInjectionError extends Error {
  constructor(message = "Injected fault between business write and audit write") {
    super(message);
    this.name = "FaultInjectionError";
    this.status = 500;
    this.code = "INJECTED_FAULT";
  }
}

export class InMemoryFirestoreStore {
  constructor({ injectFaultAfterBusinessWrite = false } = {}) {
    this.docs = new Map();
    this.versionSeq = 0;
    this.injectFaultAfterBusinessWrite = injectFaultAfterBusinessWrite;
  }

  _nextUpdateTime() {
    this.versionSeq += 1;
    return `v-${this.versionSeq}`;
  }

  async getDocument(path) {
    const entry = this.docs.get(path);
    if (!entry) {
      return { exists: false, data: null, updateTime: null };
    }
    return {
      exists: true,
      data: structuredClone(entry.data),
      updateTime: entry.updateTime
    };
  }

  async commit(writes) {
    // Phase 1: Check all preconditions before applying any write (atomic batch).
    for (const write of writes) {
      const current = this.docs.get(write.path);
      if (write.precondition) {
        if (write.precondition.exists === false && current) {
          throw new PreconditionError(`Document already exists: ${write.path}`);
        }
        if (write.precondition.exists === true && !current) {
          throw new PreconditionError(`Document does not exist: ${write.path}`);
        }
        if (
          write.precondition.updateTime !== undefined &&
          (!current || current.updateTime !== write.precondition.updateTime)
        ) {
          throw new PreconditionError(`Precondition updateTime mismatch on ${write.path}`);
        }
      }
    }

    // Phase 2: Simulate fault between business write preparation and audit commit.
    if (this.injectFaultAfterBusinessWrite) {
      throw new FaultInjectionError();
    }

    // Phase 3: Apply all writes atomically.
    const commitTime = this._nextUpdateTime();
    for (const write of writes) {
      if (write.type === "delete") {
        this.docs.delete(write.path);
      } else {
        this.docs.set(write.path, {
          data: structuredClone(write.data),
          updateTime: commitTime
        });
      }
    }
    return { commitTime };
  }
}
