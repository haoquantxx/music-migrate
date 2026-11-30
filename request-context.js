const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

function run(session, fn) {
  return storage.run(session, fn);
}

function currentSession() {
  return storage.getStore() || null;
}

module.exports = { run, currentSession };
