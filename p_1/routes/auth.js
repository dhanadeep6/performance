const express = require('express');
const router = express.Router();
const { verifyPassword, queryAll, queryGet, runSql } = require('../db/init');
const crypto = require('crypto');

// Login
router.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  const user = queryGet('SELECT * FROM users WHERE username = ?', [username]);
  if (!user || !verifyPassword(password, user.password_hash)) return res.status(401).json({ error: 'Invalid credentials' });
  const sessionId = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  runSql('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)', [sessionId, user.id, expiresAt]);
  res.json({ token: sessionId, user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role || 'member' } });
});

// Logout
router.post('/logout', (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token) runSql('DELETE FROM sessions WHERE id = ?', [token]);
  res.json({ message: 'Logged out' });
});

// Get current user
router.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  res.json({ ...req.user, isAdmin: req.user.role === 'admin' });
});

// List all users
router.get('/users', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  res.json(queryAll('SELECT id, username, display_name, role FROM users'));
});

module.exports = router;
