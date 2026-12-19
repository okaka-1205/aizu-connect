/**
 * Instruments transaction operations in this emulator process only. Writes count
 * staged attempts, so retries are measured even when a commit is rejected.
 */
export function observeTransactions(db, countersForCall) {
  const runTransaction = db.runTransaction.bind(db);
  db.runTransaction = (work, options) => runTransaction(async tx => {
    const counters = countersForCall();
    if (!counters) return work(tx);
    const get = tx.get.bind(tx);
    const getAll = tx.getAll.bind(tx);
    tx.get = async ref => {
      const result = await get(ref);
      if (typeof result.size === "number") {
        counters.documents += result.size;
        counters.emptyQueries += Number(result.empty);
      } else {
        counters.documents++;
      }
      return result;
    };
    tx.getAll = async (...args) => {
      const selected = await getAll(...args);
      counters.documents += selected.length;
      return selected;
    };
    if (typeof counters.stagedWrites === "number") {
      for (const action of ["create", "set", "update", "delete"]) {
        const write = tx[action].bind(tx);
        tx[action] = (...args) => {
          const result = write(...args);
          counters.stagedWrites++;
          return result;
        };
      }
    }
    return work(tx);
  }, options);
}
