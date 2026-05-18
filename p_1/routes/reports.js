const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { queryAll, queryGet } = require('../db/init');
const { generateReport } = require('../scheduler/nightly-report');

const REPORTS_DIR = path.join(__dirname, '..', 'reports');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

// GET /api/reports/daily — structured daily report data
router.get('/daily', (req, res) => {
  const { board_id, user_id, date } = req.query;
  const isAdmin = req.user.role === 'admin';
  const targetDate = date || new Date().toISOString().split('T')[0];
  let baseFilter = '';
  const params = [];
  if (board_id) { baseFilter += ' AND t.board_id = ?'; params.push(board_id); }
  if (user_id && isAdmin) { baseFilter += ' AND t.assigned_to = ?'; params.push(user_id); }
  if (!isAdmin) { baseFilter += ' AND t.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }

  const completedParams = [...params, targetDate];
  const completed = queryAll(`SELECT t.*, u.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.status = 'done' AND date(t.completed_at) = date(?)${baseFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.due_date ASC`, completedParams);

  const inProgress = queryAll(`SELECT t.*, u.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.status = 'in_progress'${baseFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.due_date ASC`, params);

  const overdue = queryAll(`SELECT t.*, u.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.due_date < date('now', 'localtime') AND t.status != 'done'${baseFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.due_date ASC`, params);

  const blocked = []; // Tasks in_progress with no updates for 3+ days
  const upcoming = queryAll(`SELECT t.*, u.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.due_date BETWEEN date('now', 'localtime') AND date('now', 'localtime', '+1 day') AND t.status != 'done'${baseFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`, params);

  const totalAll = queryGet(`SELECT COUNT(*) as count FROM tasks t WHERE 1=1${baseFilter}`, params);
  const completionRate = (totalAll?.count || 0) > 0 ? Math.round(completed.length / totalAll.count * 100) : 0;

  res.json({
    date: targetDate,
    summary: { completed_today: completed.length, total_overdue: overdue.length, total_blocked: blocked.length, total_in_progress: inProgress.length, completion_rate: completionRate },
    sections: { completed, in_progress: inProgress, blocked, overdue, upcoming }
  });
});

// GET /api/reports — list all report files
router.get('/', (req, res) => {
  const { board_id } = req.query;
  const isAdmin = req.user.role === 'admin';
  if (board_id && !isAdmin) {
    const access = queryGet('SELECT 1 FROM board_members WHERE board_id = ? AND user_id = ?', [board_id, req.user.id]);
    if (!access) return res.status(403).json({ error: 'Access denied' });
  }
  let reportsPath = REPORTS_DIR;
  if (board_id) {
    const board = queryGet('SELECT * FROM boards WHERE id = ?', [board_id]);
    if (board) { reportsPath = path.join(REPORTS_DIR, board.name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim()); }
  }
  if (!fs.existsSync(reportsPath)) return res.json([]);
  const files = fs.readdirSync(reportsPath).filter(f => f.endsWith('.md')).sort().reverse().map(f => {
    const stat = fs.statSync(path.join(reportsPath, f));
    return { filename: f, date: f.replace('Report_', '').replace('.md', ''), size: stat.size, created: stat.birthtime, modified: stat.mtime };
  });
  res.json(files);
});

// GET /api/reports/:filename
router.get('/:filename', (req, res) => {
  if (req.params.filename === 'daily') return;
  const { board_id } = req.query;
  const isAdmin = req.user.role === 'admin';
  if (board_id && !isAdmin) {
    const access = queryGet('SELECT 1 FROM board_members WHERE board_id = ? AND user_id = ?', [board_id, req.user.id]);
    if (!access) return res.status(403).json({ error: 'Access denied' });
  }
  let reportsPath = REPORTS_DIR;
  if (board_id) {
    const board = queryGet('SELECT * FROM boards WHERE id = ?', [board_id]);
    if (board) { reportsPath = path.join(REPORTS_DIR, board.name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim()); }
  }
  const filePath = path.join(reportsPath, req.params.filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Report not found' });
  res.json({ filename: req.params.filename, content: fs.readFileSync(filePath, 'utf-8') });
});

// POST /api/reports/generate
router.post('/generate', async (req, res) => {
  const targetBoardId = req.body.board_id || 1;
  const isAdmin = req.user.role === 'admin';
  if (!isAdmin) {
    const access = queryGet('SELECT 1 FROM board_members WHERE board_id = ? AND user_id = ?', [targetBoardId, req.user.id]);
    if (!access) return res.status(403).json({ error: 'Access denied' });
  }
  try { res.json(await generateReport(targetBoardId)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
