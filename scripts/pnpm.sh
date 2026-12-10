#!/usr/bin/env sh
# Pinned pnpm without a global install (corepack 0.24 cannot run pnpm 12). See docs/DEVELOPMENT.md.
exec npx --yes pnpm@12.26.0 "$@"
