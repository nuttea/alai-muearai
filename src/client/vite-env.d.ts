/**
 * Vite client types — declares `import.meta.env` (DEV/PROD) for TypeScript.
 *
 * The dev-only synthetic stats demo branches on `import.meta.env.DEV`; Vite
 * statically replaces that constant with `false` at build time so the demo
 * branch (and its dynamic import) is eliminated from production bundles.
 *
 * Tags: types, vite, env
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/demo/DemoStatsPage.tsx, src/client/App.tsx, vite.config.ts
 */

/// <reference types="vite/client" />
