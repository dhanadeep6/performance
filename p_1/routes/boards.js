const express = require('express');
const router = express.Router();
const { queryAll, queryGet, runSql, createNotification, createAuditEntry } = require('../db/init');
const { sendEmail } = require('../utils/mailer');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

router.get('/', (req, res) => {
  const isAdmin = req.user.role === 'admin';
  let query = `SELECT b.*, u.display_name as created_by_name, ua.display_name as approved_by_name,
    (SELECT COUNT(*) FROM tasks t WHERE t.board_id = b.id) as task_count
    FROM boards b LEFT JOIN users u ON b.created_by = u.id LEFT JOIN users ua ON b.approved_by = ua.id`;
  const params = [];
  if (isAdmin) {
    query += " WHERE b.status IN ('active', 'pending_approval')";
  } else {
    query += ` WHERE ((b.status = 'active' AND b.id IN (SELECT board_id FROM board_members WHERE user_id = ?)) OR (b.status = 'pending_approval' AND b.created_by = ?))`;
    params.push(req.user.id, req.user.id);
  }
  query += ' ORDER BY b.created_at ASC';
  res.json(queryAll(query, params));
});

router.get('/pending', (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  res.json(queryAll(`SELECT b.*, u.display_name as created_by_name FROM boards b LEFT JOIN users u ON b.created_by = u.id WHERE b.status = 'pending_approval' ORDER BY b.created_at ASC`));
});

router.get('/:id', (req, res) => {
  if (req.params.id === 'pending') return;
  const isAdmin = req.user.role === 'admin';
  let query = `SELECT b.*, u.display_name as created_by_name, ua.display_name as approved_by_name FROM boards b LEFT JOIN users u ON b.created_by = u.id LEFT JOIN users ua ON b.approved_by = ua.id WHERE b.id = ?`;
  const params = [req.params.id];
  if (!isAdmin) {
    query += ` AND ((b.status = 'active' AND b.id IN (SELECT board_id FROM board_members WHERE user_id = ?)) OR (b.status = 'pending_approval' AND b.created_by = ?))`;
    params.push(req.user.id, req.user.id);
  }
  const board = queryGet(query, params);
  if (!board) return res.status(404).json({ error: 'Board not found' });
  res.json(board);
});

router.get('/:id/members', (req, res) => {
  res.json(queryAll(`SELECT bm.*, u.display_name, u.username, u.id as user_id, u.role as global_role FROM board_members bm JOIN users u ON bm.user_id = u.id WHERE bm.board_id = ? ORDER BY bm.role DESC, u.display_name ASC`, [req.params.id]));
});

router.get('/:id/role', (req, res) => {
  const membership = queryGet('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?', [req.params.id, req.user.id]);
  const isAdmin = req.user.role === 'admin';
  res.json({ role: membership ? membership.role : null, isAdmin, globalRole: req.user.role, canAssign: isAdmin || (membership && membership.role === 'leader') });
});

router.post('/', (req, res) => {
  const { name, description, report_time, ai_reports_enabled, members, planned_start_date, planned_end_date } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Board name is required' });
  const isAdmin = req.user.role === 'admin';
  const boardStatus = isAdmin ? 'active' : 'pending_approval';
  const aiEnabled = ai_reports_enabled !== undefined ? (ai_reports_enabled ? 1 : 0) : 1;
  const result = runSql(
    `INSERT INTO boards (name, description, report_time, ai_reports_enabled, created_by, status, planned_start_date, planned_end_date, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [name.trim(), description || '', report_time || '23:30', aiEnabled, req.user.id, boardStatus, planned_start_date || null, planned_end_date || null, isAdmin ? req.user.id : null, isAdmin ? new Date().toISOString() : null]
  );
  const board = queryGet('SELECT * FROM boards WHERE id = ?', [result.lastInsertRowid]);
  runSql('INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [board.id, req.user.id, 'leader']);
  if (req.user.role !== 'admin') {
    const adminUser = queryGet("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    if (adminUser) {
      runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [board.id, adminUser.id, 'leader']);
      createNotification(adminUser.id, 'board_approval', 'New Board Awaiting Approval', `${req.user.display_name} requested: "${name.trim()}"`, { boardId: board.id });
    }
  }
  if (members && Array.isArray(members)) {
    members.forEach(userId => { if (userId !== req.user.id) runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [board.id, userId, 'member']); });
  }
  runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, NULL, ?, ?, ?)`, [board.id, req.user.id, 'board_created', `Board "${name.trim()}" created${boardStatus === 'pending_approval' ? ' (pending approval)' : ''}`]);
  createAuditEntry('board_created', req.user.id, 'board', board.id, `Board "${name.trim()}" created with status: ${boardStatus}`);
  res.status(201).json(board);
});

router.put('/:id/approve', (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  const { id } = req.params;
  const { name, description, new_owner } = req.body;
  const board = queryGet('SELECT * FROM boards WHERE id = ? AND status = ?', [id, 'pending_approval']);
  if (!board) return res.status(404).json({ error: 'Pending board not found' });
  const finalName = (name && name.trim()) ? name.trim() : board.name;
  const finalDesc = description !== undefined ? description : board.description;
  runSql(`UPDATE boards SET status = 'active', approved_by = ?, approved_at = datetime('now', 'localtime'), name = ?, description = ? WHERE id = ?`, [req.user.id, finalName, finalDesc, id]);
  if (new_owner && new_owner !== board.created_by) {
    runSql('UPDATE board_members SET role = ? WHERE board_id = ? AND user_id = ?', ['member', id, board.created_by]);
    runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [id, new_owner, 'leader']);
    runSql('UPDATE board_members SET role = ? WHERE board_id = ? AND user_id = ?', ['leader', id, new_owner]);
  }
  createNotification(board.created_by, 'board_approved', 'Board Approved!', `Your board "${finalName}" has been approved.`, { boardId: board.id });
  createAuditEntry('board_approved', req.user.id, 'board', board.id, `Board "${finalName}" approved`);
  
  // Send email to the creator
  const creator = queryGet('SELECT username FROM users WHERE id = ?', [board.created_by]);
  if (creator) {
    const emailTo = creator.username.includes('@') ? creator.username : `${creator.username}@example.com`;
    sendEmail(
      emailTo,
      '✅ Project Approved',
      `Good news! Your project board "${finalName}" has been approved by ${req.user.display_name}.`,
      `<p>Good news! Your project board <strong>"${finalName}"</strong> has been approved by ${req.user.display_name}.</p>`
    );
  }

  res.json(queryGet('SELECT b.*, u.display_name as created_by_name FROM boards b LEFT JOIN users u ON b.created_by = u.id WHERE b.id = ?', [id]));
});

router.put('/:id/reject', (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  const { id } = req.params;
  const { reason } = req.body;
  const board = queryGet('SELECT * FROM boards WHERE id = ? AND status = ?', [id, 'pending_approval']);
  if (!board) return res.status(404).json({ error: 'Pending board not found' });
  runSql(`UPDATE boards SET status = 'rejected', rejection_reason = ?, approved_by = ?, approved_at = datetime('now', 'localtime') WHERE id = ?`, [reason || 'No reason provided', req.user.id, id]);
  createNotification(board.created_by, 'board_rejected', 'Board Request Rejected', `Your board "${board.name}" was rejected. Reason: ${reason || 'No reason provided'}`, { boardId: board.id, reason });
  createAuditEntry('board_rejected', req.user.id, 'board', board.id, `Board "${board.name}" rejected`, { reason });
  
  // Send email to the creator
  const creator = queryGet('SELECT username FROM users WHERE id = ?', [board.created_by]);
  if (creator) {
    const emailTo = creator.username.includes('@') ? creator.username : `${creator.username}@example.com`;
    sendEmail(
      emailTo,
      '❌ Project Request Rejected',
      `Your project board "${board.name}" request was rejected. Reason: ${reason || 'No reason provided'}`,
      `<p>Your project board <strong>"${board.name}"</strong> request was rejected.</p><p>Reason: ${reason || 'No reason provided'}</p>`
    );
  }

  res.json({ message: 'Board rejected', reason: reason || 'No reason provided' });
});

router.put('/:id', (req, res) => {
  const { id } = req.params;
  const { name, description, report_time, ai_reports_enabled, members, planned_start_date, planned_end_date } = req.body;
  const existing = queryGet('SELECT * FROM boards WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Board not found' });
  const aiEnabled = ai_reports_enabled !== undefined ? (ai_reports_enabled ? 1 : 0) : (existing.ai_reports_enabled !== undefined ? existing.ai_reports_enabled : 1);
  runSql(`UPDATE boards SET name = ?, description = ?, report_time = ?, ai_reports_enabled = ?, planned_start_date = ?, planned_end_date = ? WHERE id = ?`,
    [name || existing.name, description !== undefined ? description : existing.description, report_time || existing.report_time, aiEnabled, planned_start_date !== undefined ? planned_start_date : existing.planned_start_date, planned_end_date !== undefined ? planned_end_date : existing.planned_end_date, id]);
  if (members && Array.isArray(members)) {
    const currentLeaders = queryAll("SELECT user_id FROM board_members WHERE board_id = ? AND role = 'leader'", [id]);
    const leaderIds = currentLeaders.map(l => l.user_id);
    runSql('DELETE FROM board_members WHERE board_id = ?', [id]);
    leaderIds.forEach(userId => { runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [id, userId, 'leader']); });
    members.forEach(userId => { if (!leaderIds.includes(userId)) runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [id, userId, 'member']); });
  }
  res.json(queryGet('SELECT * FROM boards WHERE id = ?', [id]));
});

router.delete('/:id', (req, res) => {
  const { id } = req.params;
  if (Number(id) === 1) return res.status(400).json({ error: 'Cannot delete the default board' });
  const existing = queryGet('SELECT * FROM boards WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Board not found' });
  runSql('UPDATE tasks SET board_id = 1 WHERE board_id = ?', [id]);
  runSql('UPDATE activity_logs SET board_id = 1 WHERE board_id = ?', [id]);
  runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (1, NULL, ?, ?, ?)`, [req.user.id, 'board_deleted', `Board "${existing.name}" deleted, tasks moved to General`]);
  createAuditEntry('board_deleted', req.user.id, 'board', parseInt(id), `Board "${existing.name}" deleted`);
  runSql('DELETE FROM board_members WHERE board_id = ?', [id]);
  runSql('DELETE FROM boards WHERE id = ?', [id]);
  res.json({ message: 'Board deleted, tasks moved to General' });
});

module.exports = router;
