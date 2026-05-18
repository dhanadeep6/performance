# 🚀 ProjectFlow — Setup Guide

> Premium, self-hosted Kanban project manager with automated AI-powered daily reports via Ollama.

---

## 📋 Prerequisites

| Requirement | Version | Purpose |
|---|---|---|
| **Node.js** | v18+ (LTS recommended) | Backend runtime |
| **npm** | v9+ (bundled with Node) | Package manager |
| **Ollama** *(optional)* | Latest | Local LLM for AI reports |

### Install Node.js

1. Download from [https://nodejs.org](https://nodejs.org) (LTS version)
2. Run the installer, check "Add to PATH"
3. Verify:
   ```bash
   node --version    # Should print v18.x or higher
   npm --version     # Should print 9.x or higher
   ```

### Install Ollama *(optional — for AI-powered reports)*

1. Download from [https://ollama.com/download](https://ollama.com/download)
2. Install and start the Ollama service
3. Pull a model:
   ```bash
   ollama pull llama3
   # or
   ollama pull mistral
   ```
4. Verify it's running:
   ```bash
   curl http://localhost:11434/api/version
   ```

> **Note**: The app works fully without Ollama. If Ollama is unavailable, reports will be generated with a well-structured fallback from raw logs (no AI summary).

---

## ⚡ Quick Start

```bash
# 1. Navigate to the project directory
cd C:\Users\open\Desktop\jira

# 2. Install dependencies (Using pure JS SQLite, no complex build steps required!)
npm install

# 3. Start the server
npm start
```

Open your browser to **http://localhost:3000** 🎉

---

## 🗂️ Directory Structure

```
jira/
├── .env                        # Configuration (port, Ollama URL, model)
├── package.json                # Dependencies & scripts
├── server.js                   # Express entry point
│
├── db/
│   ├── init.js                 # Database schema & seed users (using sql.js)
│   └── data.db                 # SQLite database (auto-created on first run)
│
├── routes/
│   ├── auth.js                 # Login, logout, session management
│   ├── tasks.js                # Task CRUD API
│   ├── logs.js                 # Activity log API
│   └── reports.js              # Reports listing & generation API
│
├── scheduler/
│   └── nightly-report.js       # Cron job (23:30) + Ollama integration
│
├── reports/                    # Generated markdown reports (auto-created)
│   └── Report_YYYY-MM-DD.md
│
└── public/
    ├── index.html              # Main Kanban UI + login page
    ├── index.css               # Ultra-premium dark-mode design system
    └── app.js                  # Frontend logic (drag-drop, API, etc.)
```

---

## 👤 Default User Accounts

The app ships with **6 pre-configured user accounts**, seeded on first run:

| Username | Password | Display Name |
|----------|----------|--------------|
| `admin` | `admin123` | Admin |
| `alice` | `alice123` | Alice |
| `bob` | `bob123` | Bob |
| `charlie` | `charlie123` | Charlie |
| `diana` | `diana123` | Diana |
| `evan` | `evan123` | Evan |

> ⚠️ **Change these passwords** in a real deployment by updating `db/init.js` before first run, or directly in the `data.db` SQLite file.

---

## ⚙️ Configuration

All settings are in the `.env` file:

```env
# Server port (default: 3000)
PORT=3000

# Ollama LLM endpoint
OLLAMA_URL=http://localhost:11434

# Ollama model to use for report generation
OLLAMA_MODEL=llama3
```

### LAN Access

The server binds to `0.0.0.0`, so it's accessible from any device on your local network:

```
http://<your-computer-ip>:3000
```

Find your IP:
- **Windows**: `ipconfig` → look for IPv4 Address
- **Mac/Linux**: `ifconfig` or `ip addr`

---

## 🔧 API Reference

All endpoints (except login) require the `Authorization: Bearer <token>` header.

### Authentication

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/login` | Login with `{ username, password }` → returns `{ token, user }` |
| POST | `/api/auth/logout` | Invalidate session |
| GET | `/api/auth/me` | Get current user |
| GET | `/api/auth/users` | List all users (for assignment) |

### Tasks

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/tasks` | List all tasks (optional `?status=todo`) |
| POST | `/api/tasks` | Create task `{ title, description, status, assigned_to }` |
| PUT | `/api/tasks/:id` | Update task fields |
| DELETE | `/api/tasks/:id` | Delete task |

### Activity Logs

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/logs` | All logs (optional `?date=YYYY-MM-DD`) |
| GET | `/api/logs/today` | Today's logs only |

### Reports

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/reports` | List generated reports |
| GET | `/api/reports/:filename` | Read a specific report |
| POST | `/api/reports/generate` | Manually trigger report generation |

---

## 🤖 Automated Reports

### Nightly Schedule
A `node-cron` job runs every night at **11:30 PM** (23:30).

### What it does:
1. Collects all activity logs from the current day
2. Sends them to your local Ollama instance with this prompt:
   > *"Analyze these logs and provide a concise summary of today's progress, highlighting completed tasks, bottlenecks, and suggested priorities for tomorrow."*
3. Saves the AI-generated summary as `reports/Report_YYYY-MM-DD.md`
4. If Ollama is unavailable, generates a structured fallback report from raw logs

### Manual Trigger
Click **"⚡ Generate Now"** in the Reports tab, or call:
```bash
curl -X POST http://localhost:3000/api/reports/generate \
  -H "Authorization: Bearer <your-token>"
```

---

## 🎨 Features

- **🏗️ Kanban Board** — Drag-and-drop task cards between To Do, In Progress, and Done
- **👥 Team Members** — 6 user accounts with login/assignment
- **📜 Activity Logging** — Every action is logged with user, timestamp, and details
- **📊 AI Reports** — Nightly Ollama-powered summaries saved as Markdown
- **🌙 Deep Dark Mode** — Premium glassmorphism UI with smooth animations, rich gradients, and fluid typography.
- **⌨️ Keyboard Shortcuts** — `N` for new task, `Esc` to close modals
- **📱 Responsive** — Works gracefully on desktop, tablet, and mobile displays

---

## 🛠️ Troubleshooting

| Issue | Solution |
|-------|----------|
| Ollama connection refused | Make sure Ollama is running: `ollama serve` |
| Power shell script error | Run: `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned` before `npm install` |
| Port already in use | Change `PORT` in `.env` |
| Login not working | Delete `db/data.db` and restart `npm start` to re-seed users |

---

## 📦 Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
| `express` | ^4.21.2 | HTTP server & routing |
| `sql.js` | ^1.11.0 | Pure JavaScript SQLite implementation |
| `node-cron` | ^3.0.3 | Cron-style task scheduler |
| `dotenv` | ^16.4.7 | Environment variable loading |
| `marked` | ^15.0.6 | Markdown rendering (client-side, via CDN) |

---

*Built with ❤️ for local-network teams who want simple, self-hosted project management.*
