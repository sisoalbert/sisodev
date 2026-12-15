# sisodev

Bun monorepo for Siso.

## Workspaces

- [`siso-client`](./siso-client) — Expo / React Native mobile & web client
- [`siso-backend`](./siso-backend) — Cloudflare Workers + D1 + Hono backend API

## Project structure

```text
sisodev/
├── docs/
│   ├── email-auth.md            # Backend email & password auth architecture and API guide
│   └── email-auth-client.md     # Client auth screens, SecureStore, and protected routes guide
├── siso-client/                 # Expo / React Native app (iOS, Android, Web)
│   ├── assets/                  # App icons, images, and nano-icons
│   ├── scripts/                 # Helper scripts
│   ├── src/
│   │   ├── app/                 # Expo Router screens and layouts
│   │   ├── components/          # Reusable UI components
│   │   ├── constants/           # Theme and app constants
│   │   ├── context/             # React context providers
│   │   ├── hooks/               # Custom hooks
│   │   └── store/               # Zustand state stores
│   ├── app.json                 # Expo app configuration
│   ├── eas.json                 # EAS Build configuration
│   ├── metro.config.js          # Metro bundler config
│   └── package.json
├── siso-backend/                # Cloudflare Workers backend API
│   ├── migrations/
│   │   └── 0001_init_auth.sql   # D1 schema (users, sessions, rate_limits)
│   ├── src/
│   │   ├── lib/                 # Crypto (PBKDF2), sessions, rate-limit, validation
│   │   ├── middleware/          # Auth, CORS, CSRF, and security headers
│   │   ├── routes/              # API route handlers (auth)
│   │   ├── index.ts             # Hono Worker entrypoint
│   │   └── types.ts             # Shared Worker context types
│   ├── test/                    # Vitest Workers runtime tests (workerd)
│   ├── cloudflare.config.ts     # Typed Cloudflare CLI (cf) configuration
│   ├── vite.config.ts           # Cloudflare Vite plugin config
│   ├── vitest.config.ts         # Workers Vitest plugin config
│   └── package.json
├── package.json                 # Bun workspaces root & scripts
└── bun.lock                     # Shared workspace lockfile
```

## Documentation

- [Backend Email & Password Auth](./docs/email-auth.md)
- [Client Auth & Protected Routes](./docs/email-auth-client.md)
- [Backend Guide](./siso-backend/README.md)
- [Client Guide](./siso-client/README.md)

## Getting started

```bash
bun install
```

### Common commands

```bash
bun client          # Start Expo dev server
bun client:ios      # Run iOS app
bun client:android  # Run Android app
bun client:web      # Run web app
bun backend         # Start Cloudflare Workers dev server (cf dev)
bun backend:test    # Run backend Workers runtime tests
bun backend:build   # Build backend Worker (cf build)
bun backend:deploy  # Deploy backend Worker (cf deploy)
bun lint            # Lint workspaces
bun typecheck       # Typecheck workspaces
cf auth login
cf auth login --force
```
