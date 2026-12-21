import assert from "node:assert/strict";
import { test } from "node:test";
import { observeTransactions } from "../scripts/transaction-metrics.mjs";

const metrics = () => ({
  documents: 0, emptyQueries: 0, stagedWrites: 0,
  transactionAttempts: 0, retriedTransactions: 0, abortedTransactions: 0,
});

function fixture() {
  const tx = {
    get: async () => ({ size: 0, empty: true }),
    getAll: async (...refs) => refs,
    create() { return this; },
    set() { return this; },
    update() { return this; },
    delete() { return this; },
  };
  const methods = { ...tx };
  const abort = Object.assign(new Error("aborted"), { code: 10 });
  const db = {
    async runTransaction(work, { failCommit }) {
      await work(tx);
      const result = await work(tx);
      if (failCommit) throw abort;
      return result;
    },
  };
  return { db, tx, methods, abort };
}

test("counts each read and staged write once when the SDK reuses its transaction", async () => {
  const { db, tx, methods } = fixture();
  const counters = metrics();
  observeTransactions(db, () => counters);

  await db.runTransaction(async transaction => {
    await transaction.get("empty");
    await transaction.getAll("one", "two");
    assert.equal(transaction.set("one", {}), tx);
    transaction.update("two", {});
  }, { failCommit: false });

  assert.deepEqual(counters, {
    documents: 4, emptyQueries: 2, stagedWrites: 4,
    transactionAttempts: 2, retriedTransactions: 1, abortedTransactions: 0,
  });
  assert.deepEqual(tx, methods);
});

test("records a terminal Firestore abort and preserves the original error", async () => {
  const { db, abort } = fixture();
  const counters = metrics();
  observeTransactions(db, () => counters);

  await assert.rejects(db.runTransaction(async () => {}, { failCommit: true }),
    error => error === abort);
  assert.equal(counters.transactionAttempts, 2);
  assert.equal(counters.retriedTransactions, 1);
  assert.equal(counters.abortedTransactions, 1);
});
