const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });

const db = new Database(path.join(config.dataDir, 'tickets.db'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY,
    channel_id TEXT UNIQUE NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    topic TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    closed_at INTEGER,
    closed_by TEXT,
    claimed_by TEXT,
    claimed_by_name TEXT,
    transcript TEXT
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`);

const stmts = {
  createTicket: db.prepare(
    'INSERT INTO tickets (id, channel_id, user_id, user_name, topic, created_at) VALUES (@id, @channel_id, @user_id, @user_name, @topic, @created_at)'
  ),
  getTicket: db.prepare('SELECT * FROM tickets WHERE id = ?'),
  getByChannel: db.prepare('SELECT * FROM tickets WHERE channel_id = ?'),
  getOpenByUser: db.prepare("SELECT * FROM tickets WHERE user_id = ? AND status = 'open'"),
  getAll: db.prepare('SELECT * FROM tickets ORDER BY created_at DESC'),
  getStats: db.prepare('SELECT status, COUNT(*) AS count FROM tickets GROUP BY status'),
  getTopics: db.prepare('SELECT topic, COUNT(*) AS count FROM tickets GROUP BY topic ORDER BY count DESC'),
  close: db.prepare("UPDATE tickets SET status = 'closed', closed_at = ?, closed_by = ?, transcript = ? WHERE id = ?"),
  reopen: db.prepare("UPDATE tickets SET status = 'open', closed_at = NULL, closed_by = NULL WHERE id = ?"),
  claim: db.prepare('UPDATE tickets SET claimed_by = ?, claimed_by_name = ? WHERE id = ?'),
  deleteTicket: db.prepare('DELETE FROM tickets WHERE id = ?'),
  getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
  setSetting: db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ),
};

function parse(row) {
  if (!row) return null;
  return { ...row, transcript: row.transcript ? JSON.parse(row.transcript) : [] };
}

module.exports = {
  createTicket({ id, channel_id, user_id, user_name, topic }) {
    stmts.createTicket.run({ id, channel_id, user_id, user_name, topic, created_at: Date.now() });
  },
  getTicket(id) {
    return parse(stmts.getTicket.get(id));
  },
  getTicketByChannel(channelId) {
    return parse(stmts.getByChannel.get(channelId));
  },
  getOpenTicketByUser(userId) {
    return parse(stmts.getOpenByUser.get(userId));
  },
  getAllTickets() {
    return stmts.getAll.all().map(parse);
  },
  getStats() {
    const rows = stmts.getStats.all();
    const byStatus = Object.fromEntries(rows.map((r) => [r.status, r.count]));
    const topics = stmts.getTopics.all();
    return {
      total: rows.reduce((sum, r) => sum + r.count, 0),
      open: byStatus.open || 0,
      closed: byStatus.closed || 0,
      topics,
    };
  },
  closeTicket(id, closedBy, transcript) {
    stmts.close.run(Date.now(), closedBy, transcript, id);
  },
  reopenTicket(id) {
    stmts.reopen.run(id);
  },
  claimTicket(id, userId, userName) {
    stmts.claim.run(userId, userName, id);
  },
  deleteTicket(id) {
    stmts.deleteTicket.run(id);
  },
  getSetting(key) {
    const row = stmts.getSetting.get(key);
    return row ? row.value : null;
  },
  setSetting(key, value) {
    stmts.setSetting.run(key, value);
  },
};
