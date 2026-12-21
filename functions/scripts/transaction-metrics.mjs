/**
 * Instruments transaction operations in this emulator process only. Writes count
 * staged attempts, so retries are measured even when a commit is rejected.
 */
export function observeTransactions(db, countersForCall) {
  const runTransaction = db.runTransaction.bind(db);
  db.runTransaction = async (work, options) => {
    const counters = countersForCall();
    if (!counters) return runTransaction(work, options);

    const countAttempts = typeof counters.transactionAttempts === "number";
    let attempts = 0;
    try {
      return await runTransaction(async tx => {
        if (countAttempts) {
          counters.transactionAttempts++;
          if (++attempts === 2) counters.retriedTransactions++;
        }
        const { get, getAll } = tx;
        const writes = typeof counters.stagedWrites === "number"
          ? Object.fromEntries(["create", "set", "update", "delete"].map(action => [action, tx[action]]))
          : {};
        tx.get = async ref => {
          const result = await get.call(tx, ref);
          if (typeof result.size === "number") {
            counters.documents += result.size;
            counters.emptyQueries += Number(result.empty);
          } else {
            counters.documents++;
          }
          return result;
        };
        tx.getAll = async (...args) => {
          const selected = await getAll.apply(tx, args);
          counters.documents += selected.length;
          return selected;
        };
        for (const [action, write] of Object.entries(writes)) {
          tx[action] = (...args) => {
            const result = write.apply(tx, args);
            counters.stagedWrites++;
            return result;
          };
        }
        try {
          return await work(tx);
        } finally {
          // The SDK can pass the same transaction object back on the next attempt.
          Object.assign(tx, { get, getAll, ...writes });
        }
      }, options);
    } catch (error) {
      if (countAttempts && error?.code === 10) counters.abortedTransactions++;
      throw error;
    }
  };
}
