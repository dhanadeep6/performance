const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DB_PATH = path.join(__dirname, 'data.db');

let db = null;
let dbReady = null;

/**
 * Initialize sql.js and load/create the database
 */
async function initDb() {
  if (db) return db;

  const SQL = await initSqlJs();

  // Load existing database or create new
  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA foreign_keys = ON;');

  initTables();
  migrateSchema();
  seedUsers();
  seedDefaultBoard();
  saveDb();

  return db;
}

// Promise that resolves when DB is ready
dbReady = initDb();

function getDb() {
  if (!db) throw new Error('Database not initialized — await dbReady first');
  return db;
}

function saveDb() {
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(DB_PATH, buffer);
}

function initTables() {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT DEFAULT 'member' CHECK(role IN ('admin', 'verifier', 'member')),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      report_time TEXT DEFAULT '23:30',
      status TEXT DEFAULT 'active' CHECK(status IN ('pending_approval', 'active', 'rejected')),
      rejection_reason TEXT DEFAULT NULL,
      approved_by INTEGER DEFAULT NULL,
      approved_at TEXT DEFAULT NULL,
      planned_start_date TEXT DEFAULT NULL,
      planned_end_date TEXT DEFAULT NULL,
      created_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      ai_reports_enabled INTEGER DEFAULT 1,
      FOREIGN KEY (created_by) REFERENCES users(id),
      FOREIGN KEY (approved_by) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER DEFAULT 1,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo', 'in_progress', 'done')),
      priority TEXT DEFAULT 'medium' CHECK(priority IN ('low', 'medium', 'high', 'critical')),
      due_date TEXT DEFAULT NULL,
      assigned_to INTEGER,
      created_by INTEGER,
      verification_status TEXT DEFAULT NULL CHECK(verification_status IN (NULL, 'pending_evaluation', 'verified', 'sent_back')),
      verified_by INTEGER DEFAULT NULL,
      verified_at TEXT DEFAULT NULL,
      verifier_comments TEXT DEFAULT NULL,
      completed_at TEXT DEFAULT NULL,
      business_value INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (board_id) REFERENCES boards(id),
      FOREIGN KEY (assigned_to) REFERENCES users(id),
      FOREIGN KEY (created_by) REFERENCES users(id),
      FOREIGN KEY (verified_by) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER DEFAULT 1,
      task_id INTEGER,
      user_id INTEGER,
      action TEXT NOT NULL,
      details TEXT DEFAULT '',
      timestamp TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (board_id) REFERENCES boards(id),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS task_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS board_members (
      board_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT DEFAULT 'member',
      PRIMARY KEY (board_id, user_id),
      FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS subtasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      completed INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    )
  `);

  // ── New tables for Performance Analysis Platform ──

  db.run(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT DEFAULT '',
      data TEXT DEFAULT '{}',
      is_read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      actor_id INTEGER,
      target_type TEXT,
      target_id INTEGER,
      details TEXT DEFAULT '',
      metadata TEXT DEFAULT '{}',
      timestamp TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (actor_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS task_verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      assigned_by INTEGER NOT NULL,
      assigned_to INTEGER NOT NULL,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'verified', 'sent_back')),
      comments TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      resolved_at TEXT DEFAULT NULL,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_by) REFERENCES users(id),
      FOREIGN KEY (assigned_to) REFERENCES users(id)
    )
  `);

  // ── Indexes for performance ──
  try { db.run('CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read)'); } catch(e) {}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_audit_log_type ON audit_log(event_type, timestamp)'); } catch(e) {}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, verification_status)'); } catch(e) {}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_tasks_board ON tasks(board_id, status)'); } catch(e) {}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_tasks_assigned ON tasks(assigned_to, status)'); } catch(e) {}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date, status)'); } catch(e) {}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_activity_logs_board ON activity_logs(board_id, timestamp)'); } catch(e) {}
}

/**
 * Migrate existing data: add new columns if they don't exist
 */
function migrateSchema() {
  // Helper to check if column exists in a table
  function hasColumn(table, column) {
    try {
      const cols = db.exec(`PRAGMA table_info(${table})`);
      if (cols.length > 0) {
        return cols[0].values.some(row => row[1] === column);
      }
    } catch(e) {}
    return false;
  }

  // ── Users table migrations ──
  if (!hasColumn('users', 'role')) {
    console.log('🔄 Migrating users table: adding role column...');
    db.run("ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'member'");
    // Set admin user role
    db.run("UPDATE users SET role = 'admin' WHERE username = 'admin'");
  }

  // ── Boards table migrations ──
  if (!hasColumn('boards', 'status')) {
    console.log('🔄 Migrating boards table: adding status column...');
    db.run("ALTER TABLE boards ADD COLUMN status TEXT DEFAULT 'active'");
  }
  if (!hasColumn('boards', 'rejection_reason')) {
    db.run("ALTER TABLE boards ADD COLUMN rejection_reason TEXT DEFAULT NULL");
  }
  if (!hasColumn('boards', 'approved_by')) {
    db.run("ALTER TABLE boards ADD COLUMN approved_by INTEGER DEFAULT NULL");
  }
  if (!hasColumn('boards', 'approved_at')) {
    db.run("ALTER TABLE boards ADD COLUMN approved_at TEXT DEFAULT NULL");
  }
  if (!hasColumn('boards', 'planned_start_date')) {
    db.run("ALTER TABLE boards ADD COLUMN planned_start_date TEXT DEFAULT NULL");
  }
  if (!hasColumn('boards', 'planned_end_date')) {
    db.run("ALTER TABLE boards ADD COLUMN planned_end_date TEXT DEFAULT NULL");
  }
  if (!hasColumn('boards', 'ai_reports_enabled')) {
    console.log('🔄 Migrating boards table: adding ai_reports_enabled column...');
    db.run('ALTER TABLE boards ADD COLUMN ai_reports_enabled INTEGER DEFAULT 1');
  }

  // ── Tasks table migrations ──
  if (!hasColumn('tasks', 'board_id')) {
    console.log('🔄 Migrating tasks table: adding board_id column...');
    db.run('ALTER TABLE tasks ADD COLUMN board_id INTEGER DEFAULT 1');
  }
  if (!hasColumn('tasks', 'priority')) {
    console.log('🔄 Migrating tasks: adding priority column...');
    db.run("ALTER TABLE tasks ADD COLUMN priority TEXT DEFAULT 'medium'");
  }
  if (!hasColumn('tasks', 'due_date')) {
    console.log('🔄 Migrating tasks: adding due_date column...');
    db.run('ALTER TABLE tasks ADD COLUMN due_date TEXT DEFAULT NULL');
  }
  if (!hasColumn('tasks', 'verification_status')) {
    console.log('🔄 Migrating tasks: adding verification columns...');
    db.run("ALTER TABLE tasks ADD COLUMN verification_status TEXT DEFAULT NULL");
  }
  if (!hasColumn('tasks', 'verified_by')) {
    db.run("ALTER TABLE tasks ADD COLUMN verified_by INTEGER DEFAULT NULL");
  }
  if (!hasColumn('tasks', 'verified_at')) {
    db.run("ALTER TABLE tasks ADD COLUMN verified_at TEXT DEFAULT NULL");
  }
  if (!hasColumn('tasks', 'verifier_comments')) {
    db.run("ALTER TABLE tasks ADD COLUMN verifier_comments TEXT DEFAULT NULL");
  }
  if (!hasColumn('tasks', 'completed_at')) {
    db.run("ALTER TABLE tasks ADD COLUMN completed_at TEXT DEFAULT NULL");
    // Backfill: set completed_at for already done tasks
    db.run("UPDATE tasks SET completed_at = updated_at WHERE status = 'done' AND completed_at IS NULL");
  }
  if (!hasColumn('tasks', 'business_value')) {
    db.run("ALTER TABLE tasks ADD COLUMN business_value INTEGER DEFAULT 0");
  }

  // ── Activity logs migrations ──
  if (!hasColumn('activity_logs', 'board_id')) {
    console.log('🔄 Migrating activity_logs table: adding board_id column...');
    db.run('ALTER TABLE activity_logs ADD COLUMN board_id INTEGER DEFAULT 1');
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(password, salt, 64).toString('hex');
  return hash === test;
}

function seedUsers() {
  const result = db.exec('SELECT COUNT(*) as c FROM users');
  const count = result[0]?.values[0]?.[0] || 0;
  if (count > 0) return;

  const defaultUsers = [
    { username: 'admin',   password: 'admin123',   display_name: 'Admin',   role: 'admin' },
    { username: 'alice',   password: 'alice123',   display_name: 'Alice',   role: 'member' },
    { username: 'bob',     password: 'bob123',     display_name: 'Bob',     role: 'member' },
    { username: 'charlie', password: 'charlie123', display_name: 'Charlie', role: 'verifier' },
    { username: 'diana',   password: 'diana123',   display_name: 'Diana',   role: 'member' },
    { username: 'evan',    password: 'evan123',    display_name: 'Evan',    role: 'member' },
  ];

  const stmt = db.prepare(
    'INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)'
  );

  for (const u of defaultUsers) {
    stmt.run([u.username, hashPassword(u.password), u.display_name, u.role]);
  }
  stmt.free();

  console.log('✅ Seeded 6 default users (admin, verifier, members)');
}

function seedDefaultBoard() {
  const result = db.exec('SELECT COUNT(*) as c FROM boards');
  const count = result[0]?.values[0]?.[0] || 0;
  if (count > 0) {
    // Ensure board_members for board 1 are seeded even if board exists
    const memberResult = db.exec('SELECT COUNT(*) as c FROM board_members WHERE board_id = 1');
    const memberCount = memberResult[0]?.values[0]?.[0] || 0;
    if (memberCount === 0) {
      const usersResult = db.exec('SELECT id, username FROM users');
      if (usersResult.length > 0) {
        usersResult[0].values.forEach(row => {
          const role = row[1] === 'admin' ? 'leader' : 'member';
          db.run('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (1, ?, ?)', [row[0], role]);
        });
        console.log('✅ Seeded board members for General board');
      }
    }
    return;
  }

  db.run(
    `INSERT INTO boards (name, description, report_time, ai_reports_enabled, status) VALUES (?, ?, ?, ?, ?)`,
    ['General', 'Default project board', '23:30', 1, 'active']
  );

  // Add all users as members of the General board
  const usersResult = db.exec('SELECT id, username FROM users');
  if (usersResult.length > 0) {
    usersResult[0].values.forEach(row => {
      const role = row[1] === 'admin' ? 'leader' : 'member';
      db.run('INSERT INTO board_members (board_id, user_id, role) VALUES (1, ?, ?)', [row[0], role]);
    });
  }

  console.log('✅ Seeded default "General" board with all members');
}

// ── Notification helper ──
function createNotification(userId, type, title, message, data = {}) {
  runSql(
    'INSERT INTO notifications (user_id, type, title, message, data) VALUES (?, ?, ?, ?, ?)',
    [userId, type, title, message, JSON.stringify(data)]
  );
}

// ── Audit log helper ──
function createAuditEntry(eventType, actorId, targetType, targetId, details, metadata = {}) {
  runSql(
    'INSERT INTO audit_log (event_type, actor_id, target_type, target_id, details, metadata) VALUES (?, ?, ?, ?, ?, ?)',
    [eventType, actorId, targetType, targetId, details, JSON.stringify(metadata)]
  );
}

// ── Helper functions to match better-sqlite3-style API ──

/**
 * Run a query and return all rows as an array of objects
 */
function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);

  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

/**
 * Run a query and return the first row as an object, or null
 */
function queryGet(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Run an INSERT/UPDATE/DELETE and return { changes, lastInsertRowid }
 */
function runSql(sql, params = []) {
  db.run(sql, params);
  const changesResult = db.exec('SELECT changes() as c');
  const lastIdResult = db.exec('SELECT last_insert_rowid() as id');
  const changes = changesResult[0]?.values[0]?.[0] || 0;
  const lastInsertRowid = lastIdResult[0]?.values[0]?.[0] || 0;
  saveDb(); // persist after every write
  return { changes, lastInsertRowid };
}

module.exports = {
  dbReady, getDb, saveDb, hashPassword, verifyPassword,
  queryAll, queryGet, runSql,
  createNotification, createAuditEntry
};
