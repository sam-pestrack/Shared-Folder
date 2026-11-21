# Company File Hub — Frontend

Internal document sharing portal for **Sotaico Pest Control**, built with **Angular 21 (standalone components)**. Admins upload password-protected files and grant access to specific viewers; viewers unlock and read documents in a protected in-browser viewer. Every action is recorded in an audit log.

The backend lives in a separate repository (Node.js / Express / Prisma / MySQL).

---

## Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Environment Configuration](#environment-configuration)
- [Available Scripts](#available-scripts)
- [Backend Integration](#backend-integration)
- [Deployment (Render Static Site)](#deployment-render-static-site)
- [Git Workflow](#git-workflow)

---

## Overview

- **Role-based access (RBAC):** separate experiences for `ADMIN` and `VIEWER` accounts.
- **Password-protected files:** every file has its own password; viewers must unlock a file before viewing it.
- **Per-user access grants:** viewers only see files an admin has explicitly assigned to them, for a limited time.
- **In-browser viewer:** PDFs, images, text files, and the contents of ZIP archives are viewed without downloading.
- **Audit logs:** logins, uploads, unlock attempts, file access, and admin changes are recorded.

---

## Key Features

### Authentication & Session
- Username/password login with a short-lived **JWT access token** kept in memory only.
- **HttpOnly refresh cookie** restores the session on page reload (`session-initializer.ts`).
- Route guards: `authGuard`, `adminGuard`, `dashboardGuard`.
- `authInterceptor` attaches the bearer token and transparently refreshes it on `401`.

### File Management (Admin)
- Upload single files or whole folders (folders are zipped in the browser before upload).
- Set a display name, optional description, and a file password on upload.
- Assign viewers during upload or later, with an access expiry.
- Rename, edit the description, change the password, revoke access, or delete files.
- Search by file name or description.

### Shared Files (Viewer)
- Lists only the files currently assigned to the signed-in viewer.
- Password modal (`FilePasswordModal`) unlocks a file for 15 minutes; after that the password is requested again.

### Document Viewer
- **Desktop:** PDFs open in the browser's built-in viewer.
- **Mobile:** PDFs are rendered page by page with **PDF.js** (`public/pdf.min.js`, `public/pdf.worker.min.js`), lazily as you scroll, fitted to the screen width.
- ZIP archives are opened with **JSZip**; PDFs, images, and text files inside can be previewed.
- The file id is passed through router state, so it never appears in the URL.
- Viewer protections: forensic watermark (username + date/time), blocked copy/print/save shortcuts, and a privacy curtain when the window loses focus (desktop).

### User Management (Admin)
- Create users, edit details, change roles, reset passwords, and activate/deactivate accounts.

### Activity Logs (Admin)
- Chronological audit trail with text search and filters by action and result.

### Dashboard (Admin)
- Summary cards and recent files/activity.

### Installable App (PWA)
- `manifest.webmanifest` + `sw.js` make the site installable on phones.
- An install banner appears on mobile: a native **Install** button on Android/Chrome, and "Share → Add to Home Screen" steps on iOS. Dismissing it hides it for 7 days.
- The service worker does **not** cache anything, so protected content is always fetched fresh.

---

## Tech Stack

| Technology | Purpose |
|---|---|
| **Angular 21** | Framework (standalone components, signals, new control flow) |
| **TypeScript 5.9** | Strictly typed application code |
| **RxJS** | HTTP and async streams |
| **@lucide/angular** | Icons |
| **PDF.js 3.11.174** | Mobile PDF rendering (vendored in `public/`) |
| **JSZip** | Reading ZIP archives in the browser and zipping folder uploads |
| **SCSS** | Component and global styles |
| **Vitest** | Unit tests |

---

## Project Structure

```text
frontend/
├── public/                         # Static assets served as-is
│   ├── pdf.min.js, pdf.worker.min.js   # PDF.js (do not edit; see .gitattributes)
│   ├── manifest.webmanifest, sw.js     # PWA
│   └── icons, logo
├── src/
│   ├── app/
│   │   ├── core/
│   │   │   ├── interceptors/       # authInterceptor
│   │   │   ├── models/             # TypeScript interfaces and API mappers
│   │   │   └── services/           # Auth, Files, Users, Audit logs, Dashboard, Toast
│   │   ├── features/
│   │   │   ├── admin/              # Manage files, manage users, activity logs
│   │   │   ├── auth/               # Login
│   │   │   ├── dashboard/          # Admin dashboard
│   │   │   ├── document-viewer/    # Protected document viewer
│   │   │   └── files/              # Shared files list + password modal
│   │   ├── guards/                 # Route guards
│   │   ├── layouts/                # Main layout (sidebar + topbar)
│   │   └── shared/                 # Reusable components and pipes (incl. install-prompt)
│   ├── environments/               # development / production API settings
│   ├── index.html
│   ├── main.ts
│   └── styles.scss
├── angular.json
└── package.json
```

---

## Getting Started

### Prerequisites
- **Node.js** 22 LTS (or 20+)
- **npm**
- The backend running locally on `http://localhost:3000` (see the backend README)

### Install and run

```bash
git clone <repository-url>
cd frontend
npm install
npm start
```

Open `http://localhost:4200/`.

---

## Environment Configuration

| File | Used by | `apiUrl` |
|---|---|---|
| `src/environments/environment.development.ts` | `npm start` (development) | `http://localhost:3000/api` |
| `src/environments/environment.prod.ts` | `npm run build` (production) | `/api` |
| `src/environments/environment.ts` | Default, replaced at build time by the files above | `http://localhost:3000/api` |

In production the frontend calls `/api` on its **own domain**, and the hosting platform proxies it to the backend (see [Deployment](#deployment-render-static-site)). This keeps the refresh cookie first-party, which iOS Safari requires.

When running locally, the backend's `CORS_ORIGINS` must include `http://localhost:4200`.

---

## Available Scripts

| Command | Description |
|---|---|
| `npm start` | Development server with live reload |
| `npm run build` | Production build into `dist/company-file-hub/browser` |
| `npm run watch` | Development build in watch mode |
| `npm test` | Unit tests (Vitest) |

---

## Backend Integration

All paths are relative to `apiUrl`.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`, `PATCH /auth/change-password` |
| Files | `GET /files`, `GET /files/:id`, `POST /files` (multipart upload), `PATCH /files/:id`, `DELETE /files/:id`, `PUT /files/:id/password` |
| Unlock & content | `POST /files/:id/verify-password` → unlock token; `GET /files/:id/content` with header `X-File-Unlock-Token` |
| Access grants | `GET /files/:id/access`, `POST /files/:id/access`, `DELETE /files/:id/access/:userId` |
| Users | `GET /users`, `GET /users/:id`, `POST /users`, `PATCH /users/:id`, `PATCH /users/:id/status`, `POST /users/:id/reset-password` |
| Audit logs | `GET /admin/audit-logs` |

> **Security:** the access token is never stored in `localStorage`/`sessionStorage`; it lives in memory and is refreshed through the HttpOnly cookie. File unlock tokens are also kept in memory only.

---

## Deployment (Render Static Site)

| Setting | Value |
|---|---|
| Build Command | `npm install && npm run build` |
| Publish Directory | `dist/company-file-hub/browser` |

**Redirects/Rewrites** (order matters — `/api/*` must be first):

| # | Source | Destination | Action |
|---|---|---|---|
| 1 | `/api/*` | `https://share-folder-backend.onrender.com/api/*` | Rewrite |
| 2 | `/*` | `/index.html` | Rewrite |

Both rules must be **Rewrite**, not Redirect. After changing `public/` assets, use **Clear build cache & deploy**.

---

## Git Workflow

1. Develop on a feature branch (e.g. `shahd`).
2. Use **Conventional Commits**:
   - `feat(...)`: new feature
   - `fix(...)`: bug fix
   - `refactor(...)`: code restructuring without behavior change
   - `chore(...)`: tooling, dependencies, cleanup
   - `docs(...)`: documentation
3. Merge into `main` after the build and tests pass.
