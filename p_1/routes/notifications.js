const express = require('express');
const router = express.Router();
const { queryAll, queryGet, runSql } = require('../db/init');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

// GET /api/notifications
router.get('/', (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const notifications = queryAll(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
    [req.user.id, limit]
  );
  res.json(notifications);
});

// GET /api/notifications/unread-count
router.get('/unread-count', (req, res) => {
  const result = queryGet('SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0', [req.user.id]);
  res.json({ count: result?.count || 0 });
});

// PUT /api/notifications/:id/read
router.put('/:id/read', (req, res) => {
  runSql('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  res.json({ message: 'Marked as read' });
});

// PUT /api/notifications/read-all
router.put('/read-all', (req, res) => {
  runSql('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [req.user.id]);
  res.json({ message: 'All marked as read' });
});

module.exports = router;
