const path = require('path');
const http = require('http');
const express = require('express');
const session = require('express-session');
const { Server } = require('socket.io');
const config = require('../config');
const db = require('../db');
const { getActions } = require('../actions');

function startWeb() {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);

  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(
    session({
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: { maxAge: 7 * 24 * 60 * 60 * 1000, sameSite: 'lax', httpOnly: true },
    })
  );
  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/login', (req, res) => {
    if (req.session.authenticated) return res.redirect('/');
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
  });

  app.get('/', (req, res) => {
    if (!req.session.authenticated) return res.redirect('/login');
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  app.get('/api/auth/status', (req, res) => res.json({ authenticated: !!req.session.authenticated }));

  app.post('/api/auth/login', (req, res) => {
    const { password } = req.body || {};
    if (password && password === config.dashboardPassword) {
      req.session.authenticated = true;
      return res.json({ ok: true });
    }
    return res.status(401).json({ ok: false, error: 'Falsches Passwort' });
  });

  app.post('/api/auth/logout', (req, res) => {
    req.session.destroy(() => res.json({ ok: true }));
  });

  function requireAuth(req, res, next) {
    if (req.session.authenticated) return next();
    res.status(401).json({ error: 'Nicht authentifiziert' });
  }

  app.get('/api/stats', requireAuth, (req, res) => res.json(db.getStats()));

  app.get('/api/setup', requireAuth, async (req, res) => {
    const action = getActions().getGuildSetup;
    if (!action) return res.status(503).json({ error: 'Bot ist noch nicht bereit' });
    try {
      const setup = await action();
      if (!setup) return res.status(404).json({ error: 'Server nicht gefunden – ist der Bot eingeladen?' });
      res.json(setup);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/setup', requireAuth, async (req, res) => {
    const action = getActions().updateGuildSetup;
    if (!action) return res.status(503).json({ error: 'Bot ist noch nicht bereit' });
    try {
      const { supportRoleId, ticketCategoryId, logChannelId } = req.body || {};
      const setup = await action({ supportRoleId, ticketCategoryId, logChannelId });
      res.json(setup);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/tickets', requireAuth, (req, res) => res.json(db.getAllTickets()));

  app.get('/api/tickets/:id', requireAuth, (req, res) => {
    const ticket = db.getTicket(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket nicht gefunden' });
    res.json(ticket);
  });

  app.post('/api/tickets/:id/close', requireAuth, async (req, res) => {
    const action = getActions().closeTicket;
    if (!action) return res.status(503).json({ error: 'Bot ist noch nicht bereit' });
    try {
      await action(req.params.id, 'Dashboard');
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/tickets/:id/reopen', requireAuth, async (req, res) => {
    const action = getActions().reopenTicket;
    if (!action) return res.status(503).json({ error: 'Bot ist noch nicht bereit' });
    try {
      await action(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/tickets/:id', requireAuth, async (req, res) => {
    const action = getActions().deleteTicket;
    if (!action) return res.status(503).json({ error: 'Bot ist noch nicht bereit' });
    try {
      await action(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  io.on('connection', (socket) => {
    socket.on('auth', (password) => {
      if (password === config.dashboardPassword) socket.join('dash');
    });
  });

  server.listen(config.port, () => {
    console.log(`Dashboard läuft auf http://localhost:${config.port}`);
  });

  return { io, server };
}

module.exports = startWeb;
