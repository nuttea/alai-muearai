/**
 * SPA entry point (loaded by index.html as /src/client/main.tsx).
 *
 * Datadog RUM + Logs: credentials come from VITE_DD_* build env vars
 * (.env.local, gitignored). Both SDKs are disabled entirely when they are
 * absent (local dev without Datadog). The SDK configuration is built in
 * src/client/telemetry.ts — the tested privacy boundary: session replay is
 * OFF, no account id is ever sent, click targets are not collected and every
 * event is scrubbed of record ids. Logs share the RUM client token/site so
 * browser logs and RUM events correlate into the same session.
 *
 * Tags: entry, react, datadog, rum, logs, privacy
 * Model: glm-5.3-flash
 * Related: index.html, src/client/telemetry.ts, src/client/context.tsx,
 *          src/client/App.tsx, src/client/components/ErrorBoundary.tsx
 */

import { StrictMode } from 'react'
import { datadogLogs } from '@datadog/browser-logs'
import { datadogRum } from '@datadog/browser-rum'
import { createRoot } from 'react-dom/client'
import { AppProvider } from './context'
import { App } from './App'
import { buildLogsConfig, buildRumConfig } from './telemetry'
import './fonts.css'
import './styles.css'
import './mobile.css'

const ddApplicationId = import.meta.env.VITE_DD_APPLICATION_ID || ''
const ddClientToken = import.meta.env.VITE_DD_CLIENT_TOKEN || ''
if (ddApplicationId && ddClientToken) {
  const credentials = { applicationId: ddApplicationId, clientToken: ddClientToken }
  const env = import.meta.env.MODE
  datadogRum.init(buildRumConfig(credentials, env))
  datadogLogs.init(buildLogsConfig(credentials, env))
}

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('missing #root element')

createRoot(rootElement).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
)
