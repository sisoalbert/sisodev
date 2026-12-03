# sisodev

Bun monorepo for Siso.

## Workspaces

- [`siso-client`](./siso-client) — Expo / React Native mobile & web client
- [`siso-backend`](./siso-backend) — Backend service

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
```
