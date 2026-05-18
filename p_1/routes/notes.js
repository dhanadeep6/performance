const express = require('express');
const router = express.Router();
const { queryAll, queryGet, runSql } = require('../db/init');

// Auth middleware
router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

// GET /api/notes/:taskId — list all notes for a task
router.get('/:taskId', (req, res) => {
  const notes = queryAll(`
    SELECT n.*, u.display_name as user_name, u.username
    FROM task_notes n
    LEFT JOIN users u ON n.user_id = u.id
    WHERE n.task_id = ?
    ORDER BY n.created_at ASC
  `, [req.params.taskId]);
  res.json(notes);
});

// POST /api/notes/:taskId — create a note
router.post('/:taskId', (req, res) => {
  const { content } = req.body;
  const { taskId } = req.params;

  if (!content || !content.trim()) {
    return res.status(400).json({ error: 'Note content is required' });
  }

  // Verify task exists
  const task = queryGet('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return res.status(404).json({ error: 'Task not found' });

  const result = runSql(
    `INSERT INTO task_notes (task_id, user_id, content) VALUES (?, ?, ?)`,
    [taskId, req.user.id, content.trim()]
  );

  const note = queryGet(`
    SELECT n.*, u.display_name as user_name, u.username
    FROM task_notes n
    LEFT JOIN users u ON n.user_id = u.id
    WHERE n.id = ?
  `, [result.lastInsertRowid]);

  // Log the action
  runSql(
    `INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`,
    [task.board_id || 1, taskId, req.user.id, 'note_added', `Note added to task "${task.title}"`]
  );

  res.status(201).json(note);
});

// PUT /api/notes/:noteId — edit a note (only author or admin)
router.put('/:noteId', (req, res) => {
  const { noteId } = req.params;
  const { content } = req.body;

  if (!content || !content.trim()) {
    return res.status(400).json({ error: 'Note content is required' });
  }

  const note = queryGet('SELECT * FROM task_notes WHERE id = ?', [noteId]);
  if (!note) return res.status(404).json({ error: 'Note not found' });

  // Only note author or admin can edit
  const isAdmin = req.user.username === 'admin';
  if (note.user_id !== req.user.id && !isAdmin) {
    return res.status(403).json({ error: 'Only the note author or admin can edit this note' });
  }

  runSql(
    `UPDATE task_notes SET content = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`,
    [content.trim(), noteId]
  );

  const updated = queryGet(`
    SELECT n.*, u.display_name as user_name, u.username
    FROM task_notes n
    LEFT JOIN users u ON n.user_id = u.id
    WHERE n.id = ?
  `, [noteId]);

  res.json(updated);
});

// DELETE /api/notes/:noteId — delete a note (only author or admin)
router.delete('/:noteId', (req, res) => {
  const { noteId } = req.params;

  const note = queryGet('SELECT n.*, t.title as task_title, t.board_id FROM task_notes n LEFT JOIN tasks t ON n.task_id = t.id WHERE n.id = ?', [noteId]);
  if (!note) return res.status(404).json({ error: 'Note not found' });

  // Only note author or admin can delete
  const isAdmin = req.user.username === 'admin';
  if (note.user_id !== req.user.id && !isAdmin) {
    return res.status(403).json({ error: 'Only the note author or admin can delete this note' });
  }

  runSql('DELETE FROM task_notes WHERE id = ?', [noteId]);
  res.json({ message: 'Note deleted' });
});

module.exports = router;
