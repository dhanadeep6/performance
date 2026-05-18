const express = require('express');
const router = express.Router();
const { queryAll, queryGet, runSql, createNotification, createAuditEntry } = require('../db/init');
const { sendEmail } = require('../utils/mailer');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

function canAssignTasks(user, boardId) {
  if (user.role === 'admin') return true;
  const membership = queryGet('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?', [boardId, user.id]);
  return membership && membership.role === 'leader';
}

// GET /api/tasks
router.get('/', (req, res) => {
  const { status, board_id, search, priority, assignee } = req.query;
  const isAdmin = req.user.role === 'admin';
  let query = `SELECT t.*, u1.display_name as assigned_to_name, u2.display_name as created_by_name, u3.display_name as verified_by_name,
    (SELECT COUNT(*) FROM subtasks st WHERE st.task_id = t.id) as subtask_count,
    (SELECT COUNT(*) FROM subtasks st WHERE st.task_id = t.id AND st.completed = 1) as subtask_done,
    b.name as board_name
    FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u2 ON t.created_by = u2.id LEFT JOIN users u3 ON t.verified_by = u3.id LEFT JOIN boards b ON t.board_id = b.id WHERE 1=1`;
  const params = [];
  if (!isAdmin) { query += ' AND t.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }
  if (board_id) { query += ' AND t.board_id = ?'; params.push(board_id); }
  if (status) { query += ' AND t.status = ?'; params.push(status); }
  if (priority) { query += ' AND t.priority = ?'; params.push(priority); }
  if (assignee) { query += ' AND t.assigned_to = ?'; params.push(assignee); }
  if (search) { query += ' AND (t.title LIKE ? OR t.description LIKE ?)'; const term = `%${search}%`; params.push(term, term); }
  query += ' ORDER BY t.updated_at DESC';
  res.json(queryAll(query, params));
});

// GET /api/tasks/stats
router.get('/stats', (req, res) => {
  const { board_id } = req.query;
  const isAdmin = req.user.role === 'admin';
  let baseFilter = '';
  const params = [];
  if (board_id) {
    baseFilter = 'board_id = ?'; params.push(board_id);
    if (!isAdmin) { baseFilter += ' AND board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }
  } else if (!isAdmin) { baseFilter = 'board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }
  const whereClause = baseFilter ? `WHERE ${baseFilter}` : '';
  const andClause = baseFilter ? `WHERE ${baseFilter} AND` : 'WHERE';
  const total = queryGet(`SELECT COUNT(*) as count FROM tasks ${whereClause}`, params);
  const todo = queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} status = 'todo'`, params);
  const inProgress = queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} status = 'in_progress'`, params);
  const done = queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} status = 'done'`, params);
  const overdue = queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} due_date < date('now', 'localtime') AND status != 'done'`, params);
  const highPriority = queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} priority IN ('high','critical') AND status != 'done'`, params);
  const pendingVerification = queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} verification_status = 'pending_evaluation'`, params);
  res.json({ total: total?.count || 0, todo: todo?.count || 0, in_progress: inProgress?.count || 0, done: done?.count || 0, overdue: overdue?.count || 0, high_priority: highPriority?.count || 0, pending_verification: pendingVerification?.count || 0 });
});

// GET /api/tasks/pending-verification
router.get('/pending-verification', (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'verifier') return res.status(403).json({ error: 'Access denied' });
  let query = `SELECT t.*, u1.display_name as assigned_to_name, u2.display_name as created_by_name, b.name as board_name
    FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u2 ON t.created_by = u2.id LEFT JOIN boards b ON t.board_id = b.id
    WHERE t.verification_status = 'pending_evaluation'`;
  const params = [];
  if (req.user.role === 'verifier') {
    query += ' AND t.id IN (SELECT task_id FROM task_verifications WHERE assigned_to = ? AND status = ?)';
    params.push(req.user.id, 'pending');
  }
  query += ' ORDER BY CASE t.priority WHEN \'critical\' THEN 0 WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 ELSE 3 END, t.completed_at DESC';
  res.json(queryAll(query, params));
});

// GET /api/tasks/overdue
router.get('/overdue', (req, res) => {
  const isAdmin = req.user.role === 'admin';
  let query = `SELECT t.*, u1.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.due_date < date('now', 'localtime') AND t.status != 'done'`;
  const params = [];
  if (!isAdmin) { query += ' AND t.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }
  query += " ORDER BY t.due_date ASC";
  res.json(queryAll(query, params));
});

// POST /api/tasks
router.post('/', (req, res) => {
  const { title, description, status, priority, due_date, assigned_to, board_id, business_value } = req.body;
  if (!title || !title.trim()) return res.status(400).json({ error: 'Title is required' });
  const boardId = board_id || 1;
  if (assigned_to && !canAssignTasks(req.user, boardId)) return res.status(403).json({ error: 'Only the admin or board leader can assign tasks' });
  const result = runSql(
    `INSERT INTO tasks (board_id, title, description, status, priority, due_date, assigned_to, created_by, business_value) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [boardId, title.trim(), description || '', status || 'todo', priority || 'medium', due_date || null, assigned_to || null, req.user.id, business_value || 0]
  );
  const task = queryGet(`SELECT t.*, u1.display_name as assigned_to_name, u2.display_name as created_by_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u2 ON t.created_by = u2.id WHERE t.id = ?`, [result.lastInsertRowid]);
  runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [boardId, task.id, req.user.id, 'task_created', `Task "${title.trim()}" created${priority === 'critical' ? ' [CRITICAL]' : priority === 'high' ? ' [HIGH PRIORITY]' : ''}`]);
  if (assigned_to && assigned_to !== req.user.id) {
    createNotification(assigned_to, 'task_assigned', 'New Task Assigned', `You have been assigned: "${title.trim()}"`, { taskId: task.id, boardId });
  }
  res.status(201).json(task);
});

// PUT /api/tasks/:id
router.put('/:id', (req, res) => {
  const { id } = req.params;
  const { title, description, status, priority, due_date, assigned_to, business_value } = req.body;
  const existing = queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Task not found' });
  if (assigned_to !== undefined && assigned_to !== existing.assigned_to) {
    if (!canAssignTasks(req.user, existing.board_id || 1)) return res.status(403).json({ error: 'Only the admin or board leader can assign tasks' });
  }

  const changes = [];
  if (status && status !== existing.status) {
    const labels = { todo: 'To Do', in_progress: 'In Progress', done: 'Done' };
    changes.push(`moved from "${labels[existing.status]}" to "${labels[status]}"`);
  }
  if (title && title !== existing.title) changes.push(`title changed to "${title}"`);
  if (description !== undefined && description !== existing.description) changes.push('description updated');
  if (priority && priority !== existing.priority) {
    const pLabels = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
    changes.push(`priority changed from ${pLabels[existing.priority] || existing.priority} to ${pLabels[priority] || priority}`);
  }
  if (due_date !== undefined && due_date !== existing.due_date) changes.push(due_date ? `due date set to ${due_date}` : 'due date removed');
  if (assigned_to !== undefined && assigned_to !== existing.assigned_to) {
    if (assigned_to) { const assignee = queryGet('SELECT display_name FROM users WHERE id = ?', [assigned_to]); changes.push(`assigned to ${assignee ? assignee.display_name : 'unknown'}`); }
    else changes.push('unassigned');
  }

  // Handle completion and verification
  let completedAt = existing.completed_at;
  let verificationStatus = existing.verification_status;
  if (status === 'done' && existing.status !== 'done') {
    completedAt = new Date().toISOString().replace('T', ' ').substring(0, 19);
    verificationStatus = 'pending_evaluation';
    // Notify admin
    const adminUser = queryGet("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    if (adminUser) createNotification(adminUser.id, 'task_verification', 'Task Pending Verification', `Task "${existing.title}" completed and needs verification`, { taskId: parseInt(id) });
  } else if (status && status !== 'done' && existing.status === 'done') {
    completedAt = null;
    verificationStatus = null;
  }

  runSql(
    `UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, due_date = ?, assigned_to = ?, business_value = ?, completed_at = ?, verification_status = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`,
    [title || existing.title, description !== undefined ? description : existing.description, status || existing.status, priority || existing.priority || 'medium', due_date !== undefined ? (due_date || null) : existing.due_date, assigned_to !== undefined ? (assigned_to || null) : existing.assigned_to, business_value !== undefined ? business_value : (existing.business_value || 0), completedAt, verificationStatus, id]
  );

  const updated = queryGet(`SELECT t.*, u1.display_name as assigned_to_name, u2.display_name as created_by_name, u3.display_name as verified_by_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u2 ON t.created_by = u2.id LEFT JOIN users u3 ON t.verified_by = u3.id WHERE t.id = ?`, [id]);
  const action = status && status !== existing.status ? 'status_changed' : 'task_updated';
  const detail = changes.length > 0 ? `Task "${updated.title}": ${changes.join(', ')}` : `Task "${updated.title}" was reviewed/saved`;
  runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [existing.board_id || 1, id, req.user.id, action, detail]);
  if (assigned_to && assigned_to !== existing.assigned_to && assigned_to !== req.user.id) {
    createNotification(assigned_to, 'task_assigned', 'Task Assigned to You', `"${updated.title}" has been assigned to you`, { taskId: parseInt(id) });
  }
  res.json(updated);
});

// PUT /api/tasks/:id/verify
router.put('/:id/verify', (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'verifier') return res.status(403).json({ error: 'Access denied' });
  const { id } = req.params;
  const task = queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  if (task.verification_status !== 'pending_evaluation') return res.status(400).json({ error: 'Task is not pending evaluation' });
  runSql(`UPDATE tasks SET verification_status = 'verified', verified_by = ?, verified_at = datetime('now', 'localtime') WHERE id = ?`, [req.user.id, id]);
  if (task.assigned_to) {
    createNotification(task.assigned_to, 'task_verified', 'Task Verified ✓', `Your task "${task.title}" has been verified`, { taskId: parseInt(id) });
    const assignee = queryGet('SELECT username FROM users WHERE id = ?', [task.assigned_to]);
    if (assignee) {
      const emailTo = assignee.username.includes('@') ? assignee.username : `${assignee.username}@example.com`;
      sendEmail(
        emailTo,
        '✅ Task Verified',
        `Great job! Your task "${task.title}" has been verified by ${req.user.display_name}.`,
        `<p>Great job! Your task <strong>"${task.title}"</strong> has been verified by ${req.user.display_name}.</p>`
      );
    }
  }
  createAuditEntry('task_verified', req.user.id, 'task', parseInt(id), `Task "${task.title}" verified`);
  runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [task.board_id, id, req.user.id, 'task_verified', `Task "${task.title}" verified by ${req.user.display_name}`]);
  res.json(queryGet(`SELECT t.*, u1.display_name as assigned_to_name, u3.display_name as verified_by_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u3 ON t.verified_by = u3.id WHERE t.id = ?`, [id]));
});

// PUT /api/tasks/:id/send-back
router.put('/:id/send-back', (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'verifier') return res.status(403).json({ error: 'Access denied' });
  const { id } = req.params;
  const { comments } = req.body;
  const task = queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  runSql(`UPDATE tasks SET verification_status = 'sent_back', verified_by = ?, verified_at = datetime('now', 'localtime'), verifier_comments = ?, status = 'in_progress', completed_at = NULL WHERE id = ?`, [req.user.id, comments || '', id]);
  if (task.assigned_to) {
    createNotification(task.assigned_to, 'task_sent_back', 'Task Sent Back for Revision', `Your task "${task.title}" needs revisions: ${comments || 'See comments'}`, { taskId: parseInt(id), comments });
    const assignee = queryGet('SELECT username FROM users WHERE id = ?', [task.assigned_to]);
    if (assignee) {
      const emailTo = assignee.username.includes('@') ? assignee.username : `${assignee.username}@example.com`;
      sendEmail(
        emailTo,
        '⚠️ Task Needs Revision',
        `Your task "${task.title}" was sent back by ${req.user.display_name} for revisions.\n\nComments: ${comments || 'No comments provided.'}`,
        `<p>Your task <strong>"${task.title}"</strong> was sent back by ${req.user.display_name} for revisions.</p><blockquote>${comments || 'No comments provided.'}</blockquote>`
      );
    }
  }
  createAuditEntry('task_sent_back', req.user.id, 'task', parseInt(id), `Task "${task.title}" sent back`, { comments });
  runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [task.board_id, id, req.user.id, 'task_sent_back', `Task "${task.title}" sent back: ${comments || 'No comments'}`]);
  res.json(queryGet(`SELECT t.*, u1.display_name as assigned_to_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id WHERE t.id = ?`, [id]));
});

// PUT /api/tasks/:id/assign-verifier
router.put('/:id/assign-verifier', (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  const { id } = req.params;
  const { verifier_id } = req.body;
  const task = queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  runSql('INSERT INTO task_verifications (task_id, assigned_by, assigned_to, status) VALUES (?, ?, ?, ?)', [id, req.user.id, verifier_id, 'pending']);
  createNotification(verifier_id, 'verification_request', 'Verification Request', `Please verify task: "${task.title}"`, { taskId: parseInt(id) });
  createAuditEntry('verifier_assigned', req.user.id, 'task', parseInt(id), `Verifier assigned to task "${task.title}"`);
  res.json({ message: 'Verifier assigned' });
});

// DELETE /api/tasks/:id
router.delete('/:id', (req, res) => {
  const { id } = req.params;
  const existing = queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Task not found' });
  runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [existing.board_id || 1, id, req.user.id, 'task_deleted', `Task "${existing.title}" deleted`]);
  runSql('DELETE FROM tasks WHERE id = ?', [id]);
  res.json({ message: 'Task deleted' });
});

// ── Subtasks ──
router.get('/:id/subtasks', (req, res) => { res.json(queryAll('SELECT * FROM subtasks WHERE task_id = ? ORDER BY sort_order ASC, id ASC', [req.params.id])); });

router.post('/:id/subtasks', (req, res) => {
  const { title } = req.body;
  if (!title || !title.trim()) return res.status(400).json({ error: 'Subtask title is required' });
  const task = queryGet('SELECT * FROM tasks WHERE id = ?', [req.params.id]);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  const maxOrder = queryGet('SELECT MAX(sort_order) as mx FROM subtasks WHERE task_id = ?', [req.params.id]);
  const result = runSql('INSERT INTO subtasks (task_id, title, sort_order) VALUES (?, ?, ?)', [req.params.id, title.trim(), (maxOrder?.mx || 0) + 1]);
  res.status(201).json(queryGet('SELECT * FROM subtasks WHERE id = ?', [result.lastInsertRowid]));
});

router.put('/:taskId/subtasks/:subtaskId', (req, res) => {
  const { completed, title } = req.body;
  const { subtaskId } = req.params;
  const sub = queryGet('SELECT * FROM subtasks WHERE id = ?', [subtaskId]);
  if (!sub) return res.status(404).json({ error: 'Subtask not found' });
  if (completed !== undefined) runSql('UPDATE subtasks SET completed = ? WHERE id = ?', [completed ? 1 : 0, subtaskId]);
  if (title !== undefined) runSql('UPDATE subtasks SET title = ? WHERE id = ?', [title.trim(), subtaskId]);
  runSql("UPDATE tasks SET updated_at = datetime('now', 'localtime') WHERE id = ?", [sub.task_id]);
  res.json(queryGet('SELECT * FROM subtasks WHERE id = ?', [subtaskId]));
});

router.delete('/:taskId/subtasks/:subtaskId', (req, res) => {
  runSql('DELETE FROM subtasks WHERE id = ?', [req.params.subtaskId]);
  res.json({ message: 'Subtask deleted' });
});

module.exports = router;
