const { currentSession } = require('../request-context');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeActor(user) {
  if (!user) return null;
  const id = String(user.id || user.userId || '').trim();
  if (!UUID.test(id)) return null;
  return {
    id,
    accessToken: typeof user.accessToken === 'string' ? user.accessToken : '',
  };
}

function actingUser(explicit) {
  return normalizeActor(explicit) || normalizeActor(currentSession()?.user);
}

module.exports = { normalizeActor, actingUser, UUID };
