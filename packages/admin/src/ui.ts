/**
 * Static operator console for the admin API. Assets are served from the same
 * origin under `/ui/` and are intentionally dependency-free: no build step, no
 * remote fonts, no analytics, and no inline script, so the CSP can stay strict.
 *
 * The bearer token lives in a password input and a module-scoped variable only.
 * It is never written to localStorage, cookies, URLs, or the page output.
 */
export const ADMIN_INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>ChainMcp Web Studio — Declarative admin</title>
    <link rel="stylesheet" href="/ui/app.css" />
  </head>
  <body>
    <header class="site-header">
      <h1>ChainMcp Web Studio — Declarative tool admin</h1>
      <p>
        Self-hosted visual studio and operator console for validating, previewing, and publishing
        descriptor-backed tools. Validation and preview never contact the
        upstream API; publishing goes through the dynamic gateway.
      </p>
    </header>

    <main>
      <section class="card">
        <h2>Connection</h2>
        <div class="grid">
          <label>
            Admin token
            <input
              id="token"
              type="password"
              autocomplete="off"
              spellcheck="false"
              placeholder="Bearer token"
            />
          </label>
          <label>
            Contract
            <select id="contract">
              <option value="">Load contracts to choose one</option>
            </select>
          </label>
        </div>
        <div class="actions">
          <button id="load" type="button">Load contracts</button>
          <button id="revisions" type="button">Load revisions</button>
          <span id="status" class="status" role="status" aria-live="polite"></span>
          <span id="studio-status" class="status" role="status" aria-live="polite"></span>
        </div>
        <p class="hint">
          The token stays in this page's memory. Nothing is persisted by the
          browser.
        </p>
      </section>

      <section class="card" id="tools-section">
        <div class="card-heading">
          <h2>Tools &amp; Curation</h2>
          <button id="load-tools" type="button" class="secondary">
            Refresh tools
          </button>
        </div>
        <div id="tools-list" class="tools-list">
          <p class="hint">Load a contract to inspect and curate its endpoints.</p>
        </div>
        <p class="hint">
          Prune unused tools or endpoints to eliminate LLM context bloat. Toggling
          active status updates active revisions and syncs with configuration.
        </p>
      </section>

      <section class="card" id="bundles-section">
        <div class="card-heading">
          <h2>Bundles &amp; Multi-Spec Workflow</h2>
          <span class="badge" id="bundle-budget-badge">0 / 40 tools</span>
        </div>
        <p class="hint">
          Build a curated tool surface across contracts/specs. Select operations from
          bound source contracts, shape names, then publish a <code>bundle:&lt;id&gt;</code>
          contract. Publishing uses the admin API only; missing sources, collisions, and
          oversize selections fail closed.
        </p>

        <div class="grid">
          <label>
            Tenant
            <input id="bundle-tenant" spellcheck="false" placeholder="tenant-a" />
          </label>
          <label>
            Bundle id
            <input id="bundle-id" spellcheck="false" placeholder="agent-core" />
          </label>
        </div>
        <div class="grid">
          <label>
            Max tools
            <input id="bundle-max-tools" type="number" min="1" max="10000" value="40" />
          </label>
          <label>
            Publish mode
            <select id="bundle-mode">
              <option value="direct">Publish and activate directly</option>
              <option value="proposal">Submit as HITL proposal</option>
            </select>
          </label>
        </div>
        <div class="actions">
          <button id="bundle-load-sources" type="button" class="secondary">Refresh source inventory</button>
          <button id="bundle-load-list" type="button" class="secondary">Load bundles</button>
          <button id="bundle-publish" type="button" class="primary">Publish bundle</button>
          <label style="display:flex;align-items:center;gap:0.35rem;margin:0;">
            <span class="hint" style="margin:0;">Insights window</span>
            <select id="bundle-insights-window">
              <option value="3600000">1 hour</option>
              <option value="86400000">24 hours</option>
              <option value="604800000">7 days</option>
            </select>
          </label>
          <span id="bundle-status" class="status" role="status" aria-live="polite"></span>
        </div>
        <div class="grid" style="margin-top:0.75rem;">
          <label>
            Proposal author (HITL mode)
            <input id="bundle-proposed-by" spellcheck="false" placeholder="operator" />
          </label>
          <label>
            Proposal reason (HITL mode)
            <input id="bundle-proposal-reason" spellcheck="false" placeholder="Optional rationale" />
          </label>
        </div>

        <div class="grid" style="margin-top:0.75rem;">
          <label>
            Spec intake contract (optional; auto-derived from title)
            <input id="bundle-spec-contract" spellcheck="false" placeholder="users-api" />
          </label>
          <label>
            Spec URL (optional)
            <input id="bundle-spec-url" spellcheck="false" placeholder="https://..." />
          </label>
        </div>
        <div class="grid" style="margin-top:0.5rem;">
          <label>
            Destination base URL (required for new contracts)
            <input id="bundle-spec-base-url" spellcheck="false" placeholder="https://api.example.com" />
          </label>
          <label>
            Additional allowed hosts (comma separated)
            <input id="bundle-spec-allowed-hosts" spellcheck="false" placeholder="api.example.com, auth.example.com" />
          </label>
        </div>
        <div class="grid" style="margin-top:0.5rem;">
          <label style="justify-content:flex-end;">
            <span>Strict compile</span>
            <input id="bundle-spec-strict" type="checkbox" checked />
          </label>
          <label style="justify-content:flex-end;">
            <span>Activate revision after intake</span>
            <input id="bundle-spec-activate" type="checkbox" checked />
          </label>
        </div>
        <label for="bundle-spec-content">Spec content (drop or paste OpenAPI JSON/YAML; leave empty to use URL or file)</label>
        <textarea id="bundle-spec-content" rows="6" spellcheck="false" placeholder="Drop a .yaml/.json file or paste spec content here"></textarea>
        <div class="grid" style="margin-top:0.5rem;">
          <label>
            Spec file upload
            <input id="bundle-spec-file" type="file" accept=".json,.yaml,.yml,application/json,text/yaml" />
          </label>
        </div>
        <div class="actions">
          <button id="bundle-spec-intake" type="button" class="secondary">Ingest spec</button>
        </div>
        <pre id="bundle-spec-diagnostics" class="code-block" aria-live="polite"></pre>

        <h3 style="margin-top:1rem;font-size:0.9rem;">Sources &amp; revisions</h3>
        <div id="bundle-sources-list" class="tools-list">
          <p class="hint">Load contracts to see sources. Sources can be checked, filtered, or removed from the bundle draft.</p>
        </div>

        <h3 style="margin-top:1rem;font-size:0.9rem;">Operation inventory</h3>
        <label for="bundle-inventory-search">Search operations</label>
        <input id="bundle-inventory-search" spellcheck="false" placeholder="filter by contract, method, path, or tool name" />
        <div id="bundle-inventory" class="tools-list">
          <p class="hint">Load sources to see selectable operations across contracts.</p>
        </div>

        <h3 style="margin-top:1rem;font-size:0.9rem;">Bundle composer</h3>
        <div id="bundle-composer" class="tools-list">
          <p class="hint">No tools selected.</p>
        </div>

        <div class="playground-tokens" style="margin-top:0.75rem;">
          <span class="token-metric">Selected: <strong id="bundle-selected-count">0</strong></span>
          <span class="token-metric">Budget: <strong id="bundle-budget-count">40</strong></span>
          <span class="token-metric">Est. declaration tokens: <strong id="bundle-token-estimate">0</strong> <span class="hint" id="bundle-token-hint" style="margin:0;">(configured tokenizer via preview)</span></span>
        </div>

        <h3 style="margin-top:1rem;font-size:0.9rem;">tools/list preview (exact declarations)</h3>
        <pre id="bundle-preview" class="code-block" aria-live="polite">[]</pre>

        <h3 style="margin-top:1rem;font-size:0.9rem;">Published bundles</h3>
        <div id="bundle-list" class="tools-list">
          <p class="hint">Load bundles to inspect revisions and lifecycle actions.</p>
        </div>
        <div id="bundle-insights" class="tools-list hidden" style="margin-top:1rem;"></div>
      </section>

      <section class="card" id="playground-section">
        <div class="card-heading">
          <h2>Interactive Projection Playground</h2>
          <span class="badge" id="playground-tool-badge">Select a tool</span>
        </div>
        <p class="hint">
          Test-fire tools against upstream APIs in sandboxed, non-cached mode.
          Configure field inclusion and exclusion paths to inspect raw vs projected
          payloads side by side and calculate context token savings.
        </p>

        <div class="grid">
          <label>
            Tool to test
            <select id="pg-tool-select">
              <option value="">Load tools first</option>
            </select>
          </label>
          <label>
            Include fields (comma-separated, e.g. <code>id, name</code>)
            <input id="pg-include" spellcheck="false" placeholder="id, name, email" />
          </label>
        </div>

        <div class="grid">
          <label>
            Exclude fields (comma-separated, e.g. <code>metadata, internalId</code>)
            <input id="pg-exclude" spellcheck="false" placeholder="metadata, internalId" />
          </label>
          <div class="playground-tokens" id="pg-metrics-summary">
            <span class="token-metric">Raw: <strong id="m-raw-tokens">-</strong> tokens</span>
            <span class="token-metric">Projected: <strong id="m-proj-tokens">-</strong> tokens</span>
            <span class="token-metric savings">Reduction: <strong id="m-savings-pct">-</strong></span>
          </div>
        </div>

        <label for="pg-arguments">Arguments (JSON object)<textarea id="pg-arguments" rows="4" spellcheck="false">{}</textarea></label>

        <div class="actions">
          <button id="pg-test-fire" type="button" class="primary">Test Fire Upstream</button>
          <span id="pg-status" class="status" role="status" aria-live="polite"></span>
        </div>

        <div class="playground-diff-grid">
          <div>
            <h3>Raw Upstream Output</h3>
            <pre id="pg-raw-output">Ready to fire.</pre>
          </div>
          <div>
            <h3>Projected LLM Output</h3>
            <pre id="pg-projected-output">Ready to fire.</pre>
          </div>
        </div>
      </section>

      <section class="card" id="observability-section">
        <div class="card-heading">
          <h2>Shield &amp; OTel Observability</h2>
          <div class="header-actions">
            <label class="inline-select">
              Live Auto-Refresh
              <select id="obs-auto-refresh">
                <option value="0">Off</option>
                <option value="3000">Every 3s</option>
                <option value="5000">Every 5s</option>
                <option value="10000">Every 10s</option>
              </select>
            </label>
            <button id="obs-refresh" type="button" class="secondary">
              Refresh metrics
            </button>
          </div>
        </div>
        <p class="hint">
          Real-time governance, token accounting, cache shield efficiency, and
          OTel span correlation querying directly from storage.
        </p>

        <div class="grid filter-bar">
          <label>
            Time Window
            <select id="obs-time-window">
              <option value="300000">Last 5 minutes</option>
              <option value="900000">Last 15 minutes</option>
              <option value="3600000" selected>Last 1 hour</option>
              <option value="86400000">Last 24 hours</option>
            </select>
          </label>
          <label>
            Tool Filter
            <select id="obs-tool-filter">
              <option value="">All Tools</option>
            </select>
          </label>
          <label>
            Status
            <select id="obs-status-filter">
              <option value="all">All (Success &amp; Error)</option>
              <option value="success">Success only</option>
              <option value="error">Errors only</option>
            </select>
          </label>
        </div>

        <div class="metrics-cards-grid" id="obs-metrics-cards">
          <div class="metric-card">
            <span class="metric-title">Invocation Volume</span>
            <span class="metric-value" id="m-val-requests">0</span>
            <span class="metric-sub" id="m-sub-requests">0 errors</span>
          </div>
          <div class="metric-card">
            <span class="metric-title">Shield Cache Hit Ratio</span>
            <span class="metric-value highlight" id="m-val-cache">0%</span>
            <span class="metric-sub" id="m-sub-cache">0 cached requests</span>
          </div>
          <div class="metric-card">
            <span class="metric-title">Error Rate</span>
            <span class="metric-value" id="m-val-errors">0%</span>
            <span class="metric-sub" id="m-sub-errors">healthy</span>
          </div>
          <div class="metric-card">
            <span class="metric-title">Token Consumption</span>
            <span class="metric-value" id="m-val-tokens">0</span>
            <span class="metric-sub" id="m-sub-tokens">0 avg / req</span>
          </div>
          <div class="metric-card">
            <span class="metric-title">p95 Latency</span>
            <span class="metric-value" id="m-val-p95">0ms</span>
            <span class="metric-sub" id="m-sub-latency">p50: 0ms | p99: 0ms</span>
          </div>
        </div>

        <div class="telemetry-table-container">
          <h3>Recent Invocations &amp; Spans</h3>
          <table class="telemetry-table" id="obs-telemetry-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Tool</th>
                <th>Status</th>
                <th>Cache</th>
                <th>Duration</th>
                <th>Tokens</th>
                <th>Trace / Span</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="obs-telemetry-body">
              <tr>
                <td colspan="8" class="empty-state">No recent events recorded.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="telemetry-table-container" style="margin-top: 1.5rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
            <h3>Automated Optimization Hints &amp; Diagnostics</h3>
            <span id="diag-badge-count" style="font-size: 0.75rem; padding: 0.2rem 0.5rem; background: #e0e7ff; color: #3730a3; border-radius: 9999px; font-weight: 600;">0 hints</span>
          </div>
          <table class="telemetry-table" id="obs-diagnostics-table">
            <thead>
              <tr>
                <th>Severity</th>
                <th>Category</th>
                <th>Tool</th>
                <th>Finding</th>
                <th>Recommendation</th>
              </tr>
            </thead>
            <tbody id="obs-diagnostics-body">
              <tr>
                <td colspan="5" class="empty-state">No optimization hints detected. All tools operating within nominal parameters.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div id="obs-detail-modal" class="modal-backdrop hidden">
          <div class="modal-card">
            <div class="modal-heading">
              <h3>Telemetry Event Details</h3>
              <button id="obs-modal-close" type="button" class="close-btn">&times;</button>
            </div>
            <pre id="obs-modal-content">Loading...</pre>
          </div>
        </div>
      </section>

      <section class="card" id="export-section">
        <div class="card-heading">
          <h2>Client Export Snippets</h2>
          <button id="load-snippets" type="button" class="secondary">
            Refresh snippets
          </button>
        </div>
        <p class="hint">
          One-click configuration snippets for Claude Desktop, Cursor, and Claude Code CLI,
          pre-populated with correct server paths, transport options, and automatic secret redaction.
        </p>

        <div class="grid">
          <label>
            Transport
            <select id="export-transport">
              <option value="stdio">Local stdio (npx @chainmcp/cli)</option>
              <option value="sse">Remote SSE (mcp-remote / HTTP)</option>
            </select>
          </label>
          <label>
            Server Name
            <input id="export-server-name" spellcheck="false" placeholder="chainmcp" />
          </label>
        </div>

        <div class="tab-controls" role="tablist">
          <button id="tab-claude" type="button" class="tab-btn active" role="tab" aria-selected="true">Claude Desktop</button>
          <button id="tab-cursor" type="button" class="tab-btn" role="tab" aria-selected="false">Cursor</button>
          <button id="tab-code" type="button" class="tab-btn" role="tab" aria-selected="false">Claude Code CLI</button>
        </div>

        <div class="snippet-panel">
          <div class="snippet-header">
            <span id="snippet-filename" class="code-path">claude_desktop_config.json</span>
            <button id="copy-snippet" type="button" class="secondary">Copy snippet</button>
          </div>
          <pre id="snippet-content" class="code-block" aria-live="polite">Ready to export snippets.</pre>
        </div>

        <div id="env-instructions-container" class="env-instructions hidden">
          <h3 class="env-title">Required Environment Variables</h3>
          <p class="hint">Export these in your shell before launching the MCP client:</p>
          <pre id="env-instructions-content" class="code-block"></pre>
        </div>
      </section>

      <section class="card" id="proposals-section">
        <div class="card-heading">
          <h2>Agent Proposals &amp; HITL Approval Gates</h2>
          <div class="actions">
            <span id="proposal-badge-count" style="font-size: 0.75rem; padding: 0.2rem 0.5rem; background: #fef3c7; color: #92400e; border-radius: 9999px; font-weight: 600;">0 pending</span>
            <button id="load-proposals" type="button" class="secondary">
              Refresh proposals
            </button>
          </div>
        </div>
        <p class="hint">
          Human-in-the-Loop review for agent-proposed tool curations, projection filters, descriptions, and cache policies.
          Review diffs and estimated context token savings before publishing atomically to the active gateway runtime.
        </p>

        <div id="proposals-list" class="tools-list">
          <p class="hint">Load a contract to inspect pending proposals.</p>
        </div>

        <div id="proposal-diff-modal" class="modal-backdrop hidden">
          <div class="modal-card">
            <div class="modal-heading">
              <h3 id="proposal-modal-title">Proposal Review &amp; Diff</h3>
              <button id="proposal-modal-close" type="button" class="close-btn">&times;</button>
            </div>
            <pre id="proposal-modal-content" style="overflow-y: auto; max-height: 60vh; font-size: 0.85rem; padding: 0.75rem; background: var(--bg); border: 1px solid var(--border); border-radius: 6px;">Loading...</pre>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-heading">
          <h2>Builder</h2>
          <button id="example" type="button" class="secondary">
            Reset example
          </button>
        </div>
        <div class="grid">
          <label>Name<input id="b-name" spellcheck="false" placeholder="get_user" /></label>
          <label>Method
            <select id="b-method">
              <option>GET</option><option>POST</option><option>PUT</option>
              <option>PATCH</option><option>DELETE</option><option>HEAD</option>
            </select>
          </label>
          <label>Path<input id="b-path" spellcheck="false" placeholder="/users/{userId}" /></label>
        </div>
        <label for="b-description">Description<textarea id="b-description" rows="2"></textarea></label>
        <label>Parameter (name)<input id="b-p-name" spellcheck="false" placeholder="userId" /></label>
        <label>Parameter location
          <select id="b-p-in"><option>path</option><option>query</option><option>header</option><option>cookie</option></select>
        </label>
        <label>Parameter type
          <select id="b-p-type"><option>string</option><option>number</option><option>integer</option><option>boolean</option></select>
        </label>
        <div class="actions"><button id="add-param" type="button" class="secondary">Add parameter</button></div>
        <label class="sr-only" for="descriptors">Descriptor JSON</label>
        <textarea id="descriptors" spellcheck="false" rows="16"></textarea>
        <div class="actions">
          <button id="validate" type="button">Validate</button>
          <button id="preview" type="button">Preview</button>
          <button id="publish" type="button" class="primary">Publish</button>
          <button id="rollback" type="button" class="secondary">
            Roll back to revision
          </button>
        </div>
        <p class="hint">
          Publishing replaces the contract's active toolset with this
          descriptor set. Descriptors are re-validated and lowered through the
          same bounded executor as compiled contracts. Rollback republishes a
          stored revision, so it also works after a restart when the admin
          server uses a durable store.
        </p>
      </section>

      <section class="card">
        <h2>Result</h2>
        <pre id="output" aria-live="polite">Ready.</pre>
      </section>
    </main>

    <noscript>This console requires JavaScript. The API is usable directly.</noscript>
    <script src="/ui/app.js"></script>
  </body>
</html>
`;

export const ADMIN_APP_CSS = `:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --card: #ffffff;
  --border: #d9dee6;
  --text: #1b2028;
  --muted: #5d6673;
  --accent: #1f6feb;
  --danger: #b42318;
  --ok: #0f7b3f;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #12151a;
    --card: #1a1e25;
    --border: #2d333d;
    --text: #e7ebf0;
    --muted: #9aa4b2;
    --accent: #4c8dff;
    --danger: #ff8a7a;
    --ok: #58d68d;
  }
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  padding: 2rem 1.25rem 4rem;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}

.site-header,
main {
  max-width: 60rem;
  margin: 0 auto;
}

.site-header h1 {
  margin: 0 0 0.35rem;
  font-size: 1.6rem;
}

.site-header p {
  margin: 0 0 1.5rem;
  color: var(--muted);
  max-width: 46rem;
}

.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 1rem 1.15rem 1.15rem;
  margin-bottom: 1.15rem;
}

.card h2 {
  margin: 0 0 0.75rem;
  font-size: 1rem;
  letter-spacing: 0.01em;
}

.card-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
  gap: 0.85rem;
}

label {
  display: block;
  font-size: 0.85rem;
  color: var(--muted);
}

input,
select,
textarea {
  display: block;
  width: 100%;
  margin-top: 0.3rem;
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 0.9rem;
}

textarea {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.82rem;
  resize: vertical;
  white-space: pre;
  overflow-wrap: normal;
  overflow-x: auto;
}

textarea:focus-visible,
input:focus-visible,
select:focus-visible,
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  margin-top: 0.9rem;
}

button {
  padding: 0.45rem 0.85rem;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 0.88rem;
  cursor: pointer;
}

button:hover:not(:disabled) {
  border-color: var(--accent);
}

button.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

button.secondary {
  font-size: 0.8rem;
}

button:disabled {
  opacity: 0.55;
  cursor: progress;
}

.status {
  font-size: 0.85rem;
  color: var(--muted);
}

.status.ok {
  color: var(--ok);
}

.status.error {
  color: var(--danger);
}

.tools-list {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  margin-top: 0.5rem;
}

.tool-item {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding: 0.75rem 1rem;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  gap: 1rem;
}

.tool-info {
  flex: 1;
}

.tool-header-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.25rem;
}

.tool-name {
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.9rem;
}

.badge {
  font-size: 0.7rem;
  padding: 0.15rem 0.4rem;
  border-radius: 4px;
  font-weight: 600;
  text-transform: uppercase;
}

.badge.enabled {
  background: rgba(15, 123, 63, 0.15);
  color: var(--ok);
}

.badge.disabled {
  background: rgba(180, 35, 24, 0.15);
  color: var(--danger);
}

.tool-desc {
  font-size: 0.85rem;
  color: var(--muted);
  margin-bottom: 0.5rem;
}

.tool-schema {
  margin-top: 0.35rem;
  font-size: 0.75rem;
  max-height: 10rem;
}

.tool-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.5rem;
}

.playground-diff-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
  margin-top: 1rem;
}

@media (max-width: 768px) {
  .playground-diff-grid {
    grid-template-columns: 1fr;
  }
}

.playground-tokens {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.5rem 0.75rem;
  font-size: 0.8rem;
}

.token-metric.savings strong {
  color: var(--ok);
}

.hint {
  margin: 0.75rem 0 0;
  font-size: 0.8rem;
  color: var(--muted);
}

pre {
  margin: 0;
  padding: 0.85rem;
  min-height: 6rem;
  max-height: 34rem;
  overflow: auto;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.8rem;
  white-space: pre-wrap;
  word-break: break-word;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.inline-select {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.8rem;
}

.inline-select select {
  margin: 0;
  padding: 0.35rem 0.5rem;
  font-size: 0.8rem;
}

.metrics-cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
  margin: 1rem 0;
}

.metric-card {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.75rem 1rem;
  display: flex;
  flex-direction: column;
}

.metric-title {
  font-size: 0.75rem;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.03em;
  margin-bottom: 0.25rem;
}

.metric-value {
  font-size: 1.5rem;
  font-weight: 700;
  line-height: 1.2;
}

.metric-value.highlight {
  color: var(--ok);
}

.metric-sub {
  font-size: 0.75rem;
  color: var(--muted);
  margin-top: 0.25rem;
}

.telemetry-table-container {
  margin-top: 1.25rem;
  overflow-x: auto;
}

.telemetry-table-container h3 {
  font-size: 0.9rem;
  margin: 0 0 0.5rem;
}

.telemetry-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8rem;
  text-align: left;
}

.telemetry-table th,
.telemetry-table td {
  padding: 0.5rem 0.65rem;
  border-bottom: 1px solid var(--border);
}

.telemetry-table th {
  color: var(--muted);
  font-weight: 600;
  border-top: 1px solid var(--border);
}

.badge.cached {
  background: rgba(14, 116, 144, 0.15);
  color: var(--brand);
}

.badge.trace {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.7rem;
  text-transform: none;
  background: rgba(120, 120, 120, 0.12);
  color: var(--fg);
}

.empty-state {
  text-align: center;
  color: var(--muted);
  padding: 1.5rem !important;
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.modal-backdrop.hidden {
  display: none;
}

.modal-card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 10px;
  width: 90%;
  max-width: 44rem;
  max-height: 85vh;
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
}

.modal-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.75rem;
}

.modal-heading h3 {
  margin: 0;
  font-size: 1.1rem;
}

.close-btn {
  background: transparent;
  border: none;
  font-size: 1.4rem;
  cursor: pointer;
  color: var(--muted);
  padding: 0 0.4rem;
}

.close-btn:hover {
  color: var(--fg);
}

.tab-controls {
  display: flex;
  gap: 0.5rem;
  margin-top: 1rem;
  margin-bottom: 0.75rem;
  border-bottom: 1px solid var(--border);
  padding-bottom: 0.5rem;
}

.tab-btn {
  padding: 0.4rem 0.8rem;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 0.85rem;
  cursor: pointer;
  transition: all 0.15s ease;
}

.tab-btn:hover {
  color: var(--text);
  border-color: var(--border);
}

.tab-btn.active {
  background: var(--card);
  color: var(--accent);
  border-color: var(--border);
  font-weight: 600;
}

.snippet-panel {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  overflow: hidden;
  margin-top: 0.5rem;
}

.snippet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.5rem 0.75rem;
  background: var(--card);
  border-bottom: 1px solid var(--border);
}

.code-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.8rem;
  color: var(--muted);
}

.code-block {
  margin: 0;
  padding: 0.85rem 1rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.82rem;
  line-height: 1.45;
  overflow-x: auto;
  white-space: pre;
}

.env-instructions {
  margin-top: 1rem;
  border-top: 1px dashed var(--border);
  padding-top: 0.75rem;
}

.env-title {
  margin: 0 0 0.35rem;
  font-size: 0.9rem;
}

noscript {
  display: block;
  max-width: 60rem;
  margin: 1rem auto 0;
  color: var(--muted);
}
`;

export const ADMIN_APP_JS = `(function () {
  "use strict";

  var EXAMPLE = [
    {
      descriptorVersion: 1,
      name: "get_user",
      description: "Fetches one user from the upstream directory",
      request: {
        method: "GET",
        path: "/users/{userId}",
        parameters: [
          { name: "userId", in: "path", required: true },
          { name: "limit", in: "query" }
        ]
      },
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["userId"],
        properties: {
          userId: { type: "string", minLength: 1 },
          limit: { type: "integer", minimum: 1, maximum: 100 }
        }
      },
      policy: { cacheTtlSeconds: 30, timeoutMs: 10000 }
    }
  ];

  var tokenInput = document.getElementById("token");
  var contractSelect = document.getElementById("contract");
  var textarea = document.getElementById("descriptors");
  var output = document.getElementById("output");
  var status = document.getElementById("status");
  var toolsList = document.getElementById("tools-list");
  var pgToolSelect = document.getElementById("pg-tool-select");
  var pgInclude = document.getElementById("pg-include");
  var pgExclude = document.getElementById("pg-exclude");
  var pgArguments = document.getElementById("pg-arguments");
  var pgRawOutput = document.getElementById("pg-raw-output");
  var pgProjectedOutput = document.getElementById("pg-projected-output");
  var pgStatus = document.getElementById("pg-status");
  var pgBadge = document.getElementById("playground-tool-badge");
  var mRawTokens = document.getElementById("m-raw-tokens");
  var mProjTokens = document.getElementById("m-proj-tokens");
  var mSavingsPct = document.getElementById("m-savings-pct");
  var buttons = [
    document.getElementById("load"),
    document.getElementById("revisions"),
    document.getElementById("load-tools"),
    document.getElementById("pg-test-fire"),
    document.getElementById("validate"),
    document.getElementById("preview"),
    document.getElementById("publish"),
    document.getElementById("rollback"),
    document.getElementById("example"),
    document.getElementById("bundle-load-sources"),
    document.getElementById("bundle-load-list"),
    document.getElementById("bundle-publish"),
    document.getElementById("bundle-spec-intake")
  ];
  var contracts = [];

  function setStatus(message, kind) {
    status.textContent = message;
    status.className = "status" + (kind ? " " + kind : "");
  }

  function setBusy(busy) {
    for (var i = 0; i < buttons.length; i += 1) {
      buttons[i].disabled = busy;
    }
  }

  function show(title, payload) {
    output.textContent = title + "\\n\\n" + JSON.stringify(payload, null, 2);
  }

  function showError(error) {
    output.textContent = String(error);
    setStatus("Request failed", "error");
  }

  function selectedContract() {
    var picked = contracts[contractSelect.selectedIndex];
    if (!picked) throw new Error("Load contracts and choose one first");
    return picked;
  }

  function endpoint(action) {
    var picked = selectedContract();
    return (
      "/api/v1/tenants/" +
      encodeURIComponent(picked.tenantId) +
      "/contracts/" +
      encodeURIComponent(picked.contractName) +
      "/" +
      action
    );
  }

  function authorization() {
    var token = tokenInput.value.trim();
    if (!token) throw new Error("Enter an admin bearer token");
    return "Bearer " + token;
  }

  function readDescriptors() {
    var parsed;
    try {
      parsed = JSON.parse(textarea.value);
    } catch (error) {
      throw new Error("Descriptor editor does not contain valid JSON: " + error.message);
    }
    if (!Array.isArray(parsed)) throw new Error("Descriptors must be a JSON array");
    return parsed;
  }

  async function request(method, path, body) {
    var headers = { authorization: authorization() };
    var isForm = typeof FormData !== "undefined" && body instanceof FormData;
    if (body !== undefined && !isForm) headers["content-type"] = "application/json";
    var response = await fetch(path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : (isForm ? body : JSON.stringify(body)),
      cache: "no-store",
      credentials: "omit"
    });
    var text = await response.text();
    var payload;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch (ignored) {
      payload = text;
    }
    return { status: response.status, ok: response.ok, payload: payload };
  }

  var bundleTenantInput = document.getElementById("bundle-tenant");
  var bundleIdInput = document.getElementById("bundle-id");
  var bundleMaxToolsInput = document.getElementById("bundle-max-tools");
  var bundleSourceSelect = document.getElementById("bundle-source-contract");
  var bundleSourcesList = document.getElementById("bundle-sources-list");
  var bundleInventory = document.getElementById("bundle-inventory");
  var bundleInventorySearch = document.getElementById("bundle-inventory-search");
  var bundleComposer = document.getElementById("bundle-composer");
  var bundleListEl = document.getElementById("bundle-list");
  var bundlePreview = document.getElementById("bundle-preview");
  var bundleStatus = document.getElementById("bundle-status");
  var bundleSelectedCount = document.getElementById("bundle-selected-count");
  var bundleBudgetCount = document.getElementById("bundle-budget-count");
  var bundleBudgetBadge = document.getElementById("bundle-budget-badge");
  var bundleTokenEstimate = document.getElementById("bundle-token-estimate");
  var bundleTokenHint = document.getElementById("bundle-token-hint");
  var bundleModeSelect = document.getElementById("bundle-mode");
  var bundleProposedByInput = document.getElementById("bundle-proposed-by");
  var bundleProposalReasonInput = document.getElementById("bundle-proposal-reason");
  var bundleSpecContractInput = document.getElementById("bundle-spec-contract");
  var bundleSpecUrlInput = document.getElementById("bundle-spec-url");
  var bundleSpecBaseUrlInput = document.getElementById("bundle-spec-base-url");
  var bundleSpecAllowedHostsInput = document.getElementById("bundle-spec-allowed-hosts");
  var bundleSpecStrictInput = document.getElementById("bundle-spec-strict");
  var bundleSpecActivateInput = document.getElementById("bundle-spec-activate");
  var bundleSpecContent = document.getElementById("bundle-spec-content");
  var bundleSpecFileInput = document.getElementById("bundle-spec-file");
  var bundleSpecDiagnostics = document.getElementById("bundle-spec-diagnostics");
  var bundleSpecIntakeBtn = document.getElementById("bundle-spec-intake");
  var bundleInsightsWindow = document.getElementById("bundle-insights-window");
  var bundleInsightsEl = document.getElementById("bundle-insights");
  var bundleLoadSourcesBtn = document.getElementById("bundle-load-sources");
  var bundleLoadListBtn = document.getElementById("bundle-load-list");
  var bundlePublishBtn = document.getElementById("bundle-publish");
  var bundleSelection = [];
  var bundleSources = [];
  var bundlePreviewTimer = null;

  function setBundleStatus(message, kind) {
    if (!bundleStatus) return;
    bundleStatus.textContent = message;
    bundleStatus.className = "status" + (kind ? " " + kind : "");
  }

  function defaultBundleTenant() {
    try { return selectedContract().tenantId; } catch (e) { return ""; }
  }

  function activeBundleTenant() {
    return (bundleTenantInput && bundleTenantInput.value.trim()) || defaultBundleTenant();
  }

  function syncBundleTenant() {
    if (!bundleTenantInput) return;
    var tenant = defaultBundleTenant();
    if (tenant && !bundleTenantInput.value.trim()) bundleTenantInput.value = tenant;
  }

  function tenantScopedPath(suffix) {
    var tenant = activeBundleTenant();
    if (!tenant) throw new Error("Load contracts and choose a tenant first");
    return "/api/v1/tenants/" + encodeURIComponent(tenant) + suffix;
  }

  function estimateDeclarationTokens(tool) {
    var schema = tool.inputSchema ? JSON.stringify(tool.inputSchema) : "{}";
    var text = String(tool.name || "") + "\\n" + String(tool.description || "") + "\\n" + schema;
    return Math.max(1, Math.ceil(text.length / 4));
  }

  function bundleVisibleName(entry) {
    return (entry.prefix ? entry.prefix + "__" : "") + (entry.name || entry.tool);
  }

  function descriptionQuality(description) {
    var text = String(description || "").trim();
    if (!text) return { label: "missing", cls: "disabled" };
    if (text.length < 24) return { label: "short", cls: "warn" };
    return { label: "detailed", cls: "enabled" };
  }

  function projectionFromText(includeText, excludeText) {
    var include = String(includeText || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    var exclude = String(excludeText || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    if (include.length > 0) return { include: include };
    if (exclude.length > 0) return { exclude: exclude };
    return undefined;
  }

  function bundleToolRefs() {
    return bundleSelection.map(function (entry) {
      var ref = { contract: entry.contract, tool: entry.tool, revisionId: entry.revisionId };
      if (entry.name && entry.name !== entry.tool) ref.name = entry.name;
      if (entry.prefix) ref.prefix = entry.prefix;
      if (entry.descriptionOverride && entry.descriptionOverride !== "") ref.description = entry.descriptionOverride;
      if (entry.projection) ref.projection = entry.projection;
      if (entry.cache && entry.cache.ttlSeconds > 0) ref.cache = entry.cache;
      return ref;
    });
  }

  function activeVisibleToolNames() {
    var names = Object.create(null);
    for (var i = 0; i < bundleSources.length; i += 1) {
      var source = bundleSources[i];
      if (!source.enabled) continue;
      for (var j = 0; j < source.tools.length; j += 1) {
        names[source.tools[j].name] = true;
      }
    }
    return names;
  }

  function computeBundlePreview() {
    var count = bundleSelection.length;
    var est = 0;
    var collisions = [];
    var seen = Object.create(null);
    var activeNames = activeVisibleToolNames();
    var preview = [];
    for (var i = 0; i < bundleSelection.length; i += 1) {
      var entry = bundleSelection[i];
      var visible = bundleVisibleName(entry);
      est += estimateDeclarationTokens({
        name: visible,
        description: entry.description || "",
        inputSchema: entry.inputSchema
      });
      var duplicateInSelection = !!seen[visible];
      var collidesWithActive = !!activeNames[visible];
      var collision = duplicateInSelection || collidesWithActive;
      if (collision) collisions.push(visible);
      seen[visible] = true;
      preview.push({
        name: visible,
        description: entry.description || "",
        inputSchema: entry.inputSchema || { type: "object" },
        source: entry.contract + "." + entry.tool,
        sourceRevisionId: entry.revisionId,
        method: entry.method || "",
        path: entry.path || "",
        projection: entry.projection,
        cache: entry.cache,
        collision: collision
      });
    }
    return { preview: preview, est: est, collisions: collisions };
  }

  function refreshBundlePreview() {
    var max = parseInt(bundleMaxToolsInput && bundleMaxToolsInput.value, 10) || 40;
    var count = bundleSelection.length;
    var computed = computeBundlePreview();
    if (bundleSelectedCount) bundleSelectedCount.textContent = String(count);
    if (bundleBudgetCount) bundleBudgetCount.textContent = String(max);
    if (bundleTokenEstimate) bundleTokenEstimate.textContent = String(computed.est);
    if (bundleBudgetBadge) {
      bundleBudgetBadge.textContent = count + " / " + max + " tools";
      bundleBudgetBadge.className = "badge " + (count > max ? "disabled" : count > 0 ? "enabled" : "");
    }
    if (bundlePreview) bundlePreview.textContent = JSON.stringify(computed.preview, null, 2);
    if (computed.collisions.length > 0) {
      setBundleStatus("Name collision(s): " + computed.collisions.join(", "), "error");
    }
    scheduleBackendPreview();
  }

  function scheduleBackendPreview() {
    if (bundlePreviewTimer) clearTimeout(bundlePreviewTimer);
    if (bundleSelection.length === 0) return;
    bundlePreviewTimer = setTimeout(function () {
      bundlePreviewTimer = null;
      if (bundleSelection.length === 0) return;
      var id = (bundleIdInput && bundleIdInput.value.trim()) || "preview-bundle";
      var maxTools = parseInt(bundleMaxToolsInput && bundleMaxToolsInput.value, 10) || 40;
      request("POST", tenantScopedPath("/bundles/preview"), {
        id: id,
        tools: bundleToolRefs(),
        maxTools: maxTools
      }).then(function (res) {
        if (!res.ok) {
          if (res.payload && res.payload.error) {
            setBundleStatus("Preview invalid: " + res.payload.error.code + " · " + res.payload.error.message, "error");
          }
          return;
        }
        if (bundleTokenEstimate) bundleTokenEstimate.textContent = String(res.payload.estimatedDeclarationTokens || 0);
        if (bundleTokenHint) bundleTokenHint.textContent = "(tokenizer: " + (res.payload.tokenizerId || "configured") + ")";
        if (bundlePreview) {
          bundlePreview.textContent = JSON.stringify({
            revision: "preview",
            tools: res.payload.tools,
            destination: res.payload.destination,
            requiredScopes: res.payload.requiredScopes,
            sourceRevisionIds: res.payload.sourceRevisionIds,
            estimatedDeclarationTokens: res.payload.estimatedDeclarationTokens,
            tokenizerId: res.payload.tokenizerId
          }, null, 2);
        }
      }).catch(function () {});
    }, 250);
  }

  function renderBundleComposer() {
    if (!bundleComposer) return;
    bundleComposer.textContent = "";
    if (bundleSelection.length === 0) {
      var hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "No tools selected. Add tools from the operation inventory.";
      bundleComposer.appendChild(hint);
      refreshBundlePreview();
      return;
    }
    for (var i = 0; i < bundleSelection.length; i += 1) {
      (function (index) {
        var entry = bundleSelection[index];
        var row = document.createElement("div");
        row.className = "tool-item";
        var info = document.createElement("div");
        info.className = "tool-info";
        var header = document.createElement("div");
        header.className = "tool-header-row";
        var nm = document.createElement("span");
        nm.className = "tool-name";
        nm.textContent = bundleVisibleName(entry);
        header.appendChild(nm);
        var src = document.createElement("span");
        src.className = "hint";
        src.style.margin = "0";
        src.textContent = entry.contract + "." + entry.tool + " @ " + String(entry.revisionId || "").slice(0, 12);
        header.appendChild(src);
        info.appendChild(header);

        var controls = document.createElement("div");
        controls.className = "grid";
        controls.style.marginTop = "0.5rem";

        function addTextControl(labelText, value, placeholder, onInput) {
          var label = document.createElement("label");
          label.textContent = labelText;
          var input = document.createElement("input");
          input.value = value || "";
          input.placeholder = placeholder || "";
          input.addEventListener("input", function () { onInput(input.value); refreshBundlePreview(); });
          label.appendChild(input);
          controls.appendChild(label);
        }

        addTextControl("Prefix", entry.prefix, "optional prefix", function (v) {
          bundleSelection[index].prefix = v.trim();
          nm.textContent = bundleVisibleName(bundleSelection[index]);
        });
        addTextControl("Name", entry.name || entry.tool, "", function (v) {
          bundleSelection[index].name = v.trim() || entry.tool;
          nm.textContent = bundleVisibleName(bundleSelection[index]);
        });
        addTextControl("Description override", entry.descriptionOverride || "", entry.sourceDescription || entry.description || "optional", function (v) {
          bundleSelection[index].descriptionOverride = v;
          if (v) {
            bundleSelection[index].description = v;
          } else {
            bundleSelection[index].description = bundleSelection[index].sourceDescription || "";
          }
        });
        var initialInclude = entry.projection && entry.projection.include ? entry.projection.include.join(", ") : "";
        var initialExclude = entry.projection && entry.projection.exclude ? entry.projection.exclude.join(", ") : "";
        var includeLabel = document.createElement("label");
        includeLabel.textContent = "Projection include (comma separated)";
        var includeInput = document.createElement("input");
        includeInput.value = initialInclude;
        includeInput.placeholder = "orders, id";
        includeLabel.appendChild(includeInput);
        controls.appendChild(includeLabel);
        var excludeLabel = document.createElement("label");
        excludeLabel.textContent = "Projection exclude (comma separated)";
        var excludeInput = document.createElement("input");
        excludeInput.value = initialExclude;
        excludeInput.placeholder = "debug, rawLogs";
        excludeLabel.appendChild(excludeInput);
        controls.appendChild(excludeLabel);
        function updateProjection() {
          bundleSelection[index].projection = projectionFromText(includeInput.value, excludeInput.value);
          refreshBundlePreview();
        }
        includeInput.addEventListener("input", updateProjection);
        excludeInput.addEventListener("input", updateProjection);

        var cacheLabel = document.createElement("label");
        cacheLabel.textContent = "Cache TTL seconds (read-only tools only)";
        var cacheInput = document.createElement("input");
        cacheInput.type = "number";
        cacheInput.min = "0";
        cacheInput.value = entry.cache ? String(entry.cache.ttlSeconds) : "";
        var mutating = ["post", "put", "patch", "delete"].indexOf(String(entry.method || "").toLowerCase()) !== -1;
        if (mutating) cacheInput.disabled = true;
        cacheInput.addEventListener("input", function () {
          var ttl = parseInt(cacheInput.value, 10);
          bundleSelection[index].cache = ttl > 0 && !mutating ? { ttlSeconds: ttl } : undefined;
          refreshBundlePreview();
        });
        cacheLabel.appendChild(cacheInput);
        controls.appendChild(cacheLabel);

        info.appendChild(controls);
        row.appendChild(info);

        var actions = document.createElement("div");
        actions.className = "tool-actions";
        var up = document.createElement("button");
        up.type = "button"; up.className = "secondary"; up.textContent = "Up";
        up.disabled = index === 0;
        up.addEventListener("click", function () {
          if (index === 0) return;
          var tmp = bundleSelection[index - 1]; bundleSelection[index - 1] = bundleSelection[index]; bundleSelection[index] = tmp;
          renderBundleComposer();
        });
        var down = document.createElement("button");
        down.type = "button"; down.className = "secondary"; down.textContent = "Down";
        down.disabled = index === bundleSelection.length - 1;
        down.addEventListener("click", function () {
          if (index >= bundleSelection.length - 1) return;
          var tmp = bundleSelection[index + 1]; bundleSelection[index + 1] = bundleSelection[index]; bundleSelection[index] = tmp;
          renderBundleComposer();
        });
        var remove = document.createElement("button");
        remove.type = "button"; remove.className = "secondary"; remove.textContent = "Remove";
        remove.addEventListener("click", function () {
          bundleSelection.splice(index, 1);
          renderBundleComposer();
        });
        actions.appendChild(up); actions.appendChild(down); actions.appendChild(remove);
        row.appendChild(actions);
        bundleComposer.appendChild(row);
      })(i);
    }
    refreshBundlePreview();
  }

  function addToolToBundle(source, tool) {
    for (var i = 0; i < bundleSelection.length; i += 1) {
      var e = bundleSelection[i];
      if (e.contract === source.contractName && e.tool === tool.name && e.revisionId === (source.revisionId || "")) {
        setBundleStatus("Tool already selected: " + source.contractName + "." + tool.name, "error");
        return;
      }
    }
    bundleSelection.push({
      contract: source.contractName,
      revisionId: source.revisionId || "",
      tool: tool.name,
      name: tool.name,
      prefix: "",
      description: tool.description || "",
      sourceDescription: tool.description || "",
      descriptionOverride: undefined,
      inputSchema: tool.inputSchema,
      method: tool.method || "",
      path: tool.path || "",
      projection: undefined,
      cache: undefined
    });
    setBundleStatus("Added " + source.contractName + "." + tool.name, "ok");
    renderBundleComposer();
  }

  async function loadSourceRevisionTools(tenant, contractName, revisionId) {
    var url = "/api/v1/tenants/" + encodeURIComponent(tenant) + "/contracts/" + encodeURIComponent(contractName) + "/tools";
    if (revisionId) url += "?revision=" + encodeURIComponent(revisionId);
    var res = await request("GET", url);
    if (!res.ok) return { tools: [], status: "", revisionId: revisionId || "" };
    var tools = (res.payload && res.payload.tools) || [];
    return {
      tools: tools,
      status: (res.payload && res.payload.status) || (res.payload && res.payload.active ? "active" : ""),
      revisionId: (res.payload && res.payload.revisionId) || revisionId || ""
    };
  }

  function renderBundleSources() {
    if (!bundleSourcesList) return;
    bundleSourcesList.textContent = "";
    if (bundleSources.length === 0) {
      var hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "No sources loaded for this tenant. Ingest a spec above to create one.";
      bundleSourcesList.appendChild(hint);
      return;
    }
    for (var i = 0; i < bundleSources.length; i += 1) {
      (function (index) {
        var source = bundleSources[index];
        var row = document.createElement("div");
        row.className = "tool-item";
        var info = document.createElement("div");
        info.className = "tool-info";
        var label = document.createElement("label");
        label.style.display = "flex";
        label.style.alignItems = "center";
        label.style.gap = "0.5rem";
        var checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = source.enabled;
        checkbox.addEventListener("change", function () {
          bundleSources[index].enabled = checkbox.checked;
          renderBundleInventory();
        });
        label.appendChild(checkbox);
        var name = document.createElement("span");
        name.className = "tool-name";
        name.textContent = source.contractName;
        label.appendChild(name);
        var badge = document.createElement("span");
        var statusLabel = source.status || (source.activeRevisionId && source.activeRevisionId === source.revisionId ? "active" : "draft");
        badge.className = "badge " + (statusLabel === "active" ? "enabled" : statusLabel === "candidate" || statusLabel === "draft" ? "warn" : "disabled");
        badge.textContent = statusLabel;
        label.appendChild(badge);
        if (!source.persisted) {
          var configBadge = document.createElement("span");
          configBadge.className = "badge";
          configBadge.textContent = "config binding";
          label.appendChild(configBadge);
        }
        info.appendChild(label);
        var meta = document.createElement("div");
        meta.className = "hint";
        meta.style.margin = "0.25rem 0 0 0";
        meta.textContent = (source.tools.length || 0) + " operation(s) · selected " + String(source.revisionId || "none").slice(0, 16) + (source.activeRevisionId ? " · active " + String(source.activeRevisionId).slice(0, 16) : " · no active revision");
        info.appendChild(meta);
        var revisions = source.revisions || [];
        if (revisions.length > 0) {
          var revLabel = document.createElement("label");
          revLabel.textContent = "Revision";
          revLabel.style.marginTop = "0.35rem";
          var revSelect = document.createElement("select");
          for (var r = 0; r < revisions.length; r += 1) {
            var rev = revisions[r];
            var opt = document.createElement("option");
            opt.value = rev.revisionId;
            opt.textContent = String(rev.revisionId).slice(0, 16) + " · " + rev.status + (rev.active ? " (active)" : "") + " · " + rev.toolCount + " ops";
            if (rev.revisionId === source.revisionId) opt.selected = true;
            revSelect.appendChild(opt);
          }
          revSelect.addEventListener("change", function () {
            var selected = revSelect.value;
            loadSourceRevisionTools(source.tenantId, source.contractName, selected).then(function (loaded) {
              bundleSources[index].revisionId = selected;
              bundleSources[index].selectedRevisionId = selected;
              bundleSources[index].tools = loaded.tools;
              bundleSources[index].status = loaded.status || (bundleSources[index].activeRevisionId === selected ? "active" : "candidate");
              renderBundleSources();
              renderBundleInventory();
              setBundleStatus("Showing " + source.contractName + " revision " + String(selected).slice(0, 16) + " in inventory", "ok");
            }).catch(function () {});
          });
          revLabel.appendChild(revSelect);
          info.appendChild(revLabel);
        }
        row.appendChild(info);
        var actions = document.createElement("div");
        actions.className = "tool-actions";
        if (source.revisionId && source.revisionId !== source.activeRevisionId) {
          var activate = document.createElement("button");
          activate.type = "button";
          activate.className = "secondary";
          activate.textContent = source.activeRevisionId ? "Rollback to this" : "Activate revision";
          activate.addEventListener("click", function () {
            var actionPath = source.activeRevisionId && source.activeRevisionId !== source.revisionId ? "rollback" : "activate";
            var body = actionPath === "rollback" ? { revisionId: source.revisionId } : undefined;
            request("POST", "/api/v1/tenants/" + encodeURIComponent(source.tenantId) + "/sources/" + encodeURIComponent(source.contractName) + "/" + actionPath, body).then(function (res) {
              if (!res.ok) {
                setBundleStatus("Failed to update source revision: " + ((res.payload && res.payload.error && res.payload.error.message) || res.status), "error");
                return;
              }
              setBundleStatus("Activated " + source.contractName + " revision " + String(source.revisionId).slice(0, 16), "ok");
              return loadBundleSources();
            }).catch(function () {});
          });
          actions.appendChild(activate);
        }
        var newVersion = document.createElement("button");
        newVersion.type = "button";
        newVersion.className = "secondary";
        newVersion.textContent = "New spec revision";
        newVersion.addEventListener("click", function () {
          if (bundleSpecContractInput) bundleSpecContractInput.value = source.contractName;
          if (bundleSpecBaseUrlInput && source.baseUrl) bundleSpecBaseUrlInput.value = source.baseUrl;
          if (bundleSpecAllowedHostsInput) bundleSpecAllowedHostsInput.value = (source.allowedHosts || []).join(", ");
          if (bundleSpecContent) bundleSpecContent.focus();
          setBundleStatus("Paste or upload a new spec version for " + source.contractName, "ok");
        });
        actions.appendChild(newVersion);
        var remove = document.createElement("button");
        remove.type = "button";
        remove.className = "secondary";
        remove.textContent = "Remove source";
        remove.addEventListener("click", function () {
          bundleSources.splice(index, 1);
          renderBundleSources();
          renderBundleInventory();
        });
        actions.appendChild(remove);
        row.appendChild(actions);
        bundleSourcesList.appendChild(row);
      })(i);
    }
  }

  function renderBundleInventory() {
    if (!bundleInventory) return;
    bundleInventory.textContent = "";
    var search = (bundleInventorySearch && bundleInventorySearch.value || "").trim().toLowerCase();
    var entries = [];
    for (var s = 0; s < bundleSources.length; s += 1) {
      var source = bundleSources[s];
      if (!source.enabled) continue;
      for (var t = 0; t < source.tools.length; t += 1) {
        entries.push({ source: source, tool: source.tools[t] });
      }
    }
    if (entries.length === 0) {
      var empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "No operations in the selected sources.";
      bundleInventory.appendChild(empty);
      return;
    }
    var duplicateCounts = Object.create(null);
    for (var d = 0; d < entries.length; d += 1) {
      var key = String(entries[d].tool.method || "").toUpperCase() + " " + String(entries[d].tool.path || "");
      if (!entries[d].tool.method || !entries[d].tool.path) continue;
      duplicateCounts[key] = (duplicateCounts[key] || 0) + 1;
    }
    entries.sort(function (a, b) {
      var ac = a.source.contractName; var bc = b.source.contractName;
      if (ac !== bc) return ac < bc ? -1 : 1;
      var am = String(a.tool.method || "") + " " + String(a.tool.path || "") + " " + a.tool.name;
      var bm = String(b.tool.method || "") + " " + String(b.tool.path || "") + " " + b.tool.name;
      return am < bm ? -1 : am > bm ? 1 : 0;
    });
    var shown = 0;
    for (var i = 0; i < entries.length; i += 1) {
      (function (item) {
        var tool = item.tool;
        var source = item.source;
        var hay = (source.contractName + " " + String(tool.method || "") + " " + String(tool.path || "") + " " + tool.name + " " + (tool.description || "")).toLowerCase();
        if (search && hay.indexOf(search) === -1) return;
        shown += 1;
        var row = document.createElement("div");
        row.className = "tool-item";
        var info = document.createElement("div");
        info.className = "tool-info";
        var header = document.createElement("div");
        header.className = "tool-header-row";
        if (tool.method || tool.path) {
          var op = document.createElement("span");
          op.className = "badge enabled";
          op.textContent = String(tool.method || "").toUpperCase() + " " + String(tool.path || "");
          header.appendChild(op);
        }
        var name = document.createElement("span");
        name.className = "tool-name";
        name.textContent = tool.name;
        header.appendChild(name);
        var contractBadge = document.createElement("span");
        contractBadge.className = "badge";
        contractBadge.textContent = source.contractName;
        header.appendChild(contractBadge);
        var quality = descriptionQuality(tool.description);
        var qualityBadge = document.createElement("span");
        qualityBadge.className = "badge " + quality.cls;
        qualityBadge.textContent = "desc: " + quality.label;
        header.appendChild(qualityBadge);
        var dupKey = String(tool.method || "").toUpperCase() + " " + String(tool.path || "");
        if (tool.method && tool.path && duplicateCounts[dupKey] > 1) {
          var dupBadge = document.createElement("span");
          dupBadge.className = "badge warn";
          dupBadge.textContent = "duplicate in " + duplicateCounts[dupKey] + " sources";
          header.appendChild(dupBadge);
        }
        info.appendChild(header);
        if (tool.description) {
          var desc = document.createElement("div");
          desc.className = "tool-desc";
          desc.textContent = tool.description;
          info.appendChild(desc);
        }
        row.appendChild(info);
        var actions = document.createElement("div");
        actions.className = "tool-actions";
        var addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "secondary";
        addBtn.textContent = "Add to bundle";
        addBtn.addEventListener("click", function () { addToolToBundle(source, tool); });
        actions.appendChild(addBtn);
        row.appendChild(actions);
        bundleInventory.appendChild(row);
      })(entries[i]);
    }
    if (shown === 0) {
      var none = document.createElement("p");
      none.className = "hint";
      none.textContent = "No operations match the current filter.";
      bundleInventory.appendChild(none);
    }
  }

  async function loadBundleSources() {
    syncBundleTenant();
    var tenant = activeBundleTenant();
    if (!tenant) throw new Error("Load contracts and choose a tenant first");
    var sourcesResult = await request("GET", "/api/v1/tenants/" + encodeURIComponent(tenant) + "/sources");
    if (!sourcesResult.ok) {
      throw new Error("Failed to load sources: HTTP " + sourcesResult.status);
    }
    var sourceList = (sourcesResult.payload && sourcesResult.payload.sources) || [];
    var nextSources = [];
    for (var i = 0; i < sourceList.length; i += 1) {
      var source = sourceList[i];
      var previous = bundleSources.filter(function (src) { return src.contractName === source.contractName; })[0];
      var revisions = source.revisions || [];
      var selectedRevisionId = previous && previous.selectedRevisionId && revisions.some(function (rev) { return rev.revisionId === previous.selectedRevisionId; })
        ? previous.selectedRevisionId
        : (source.activeRevisionId || source.latestRevisionId || "");
      var loaded = await loadSourceRevisionTools(tenant, source.contractName, selectedRevisionId);
      var selectedRev = revisions.filter(function (rev) { return rev.revisionId === selectedRevisionId; })[0];
      nextSources.push({
        tenantId: tenant,
        contractName: source.contractName,
        baseUrl: source.destination && source.destination.baseUrl,
        allowedHosts: (source.destination && source.destination.allowedHosts) || [],
        revisionId: loaded.revisionId || selectedRevisionId,
        selectedRevisionId: selectedRevisionId,
        activeRevisionId: source.activeRevisionId || "",
        latestRevisionId: source.latestRevisionId || "",
        revisions: revisions,
        tools: loaded.tools,
        status: loaded.status || (selectedRev && selectedRev.status) || (source.activeRevisionId === selectedRevisionId ? "active" : "candidate"),
        enabled: previous ? previous.enabled : true,
        persisted: !!source.persisted
      });
    }
    bundleSources = nextSources;
    renderBundleSources();
    renderBundleInventory();
    if (bundleSourcesList && bundleSources.length === 0) {
      setBundleStatus("No sources for tenant " + tenant + ". Ingest a spec above.", "error");
    } else {
      setBundleStatus("Loaded " + bundleSources.length + " source contract(s)", "ok");
    }
  }

  function syncBundleSourceSelect() {
    if (!bundleSourceSelect) return;
    bundleSourceSelect.textContent = "";
    if (contracts.length === 0) {
      var empty = document.createElement("option");
      empty.value = ""; empty.textContent = "Load contracts first";
      bundleSourceSelect.appendChild(empty);
      return;
    }
    for (var i = 0; i < contracts.length; i += 1) {
      var opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = contracts[i].tenantId + " / " + contracts[i].contractName;
      bundleSourceSelect.appendChild(opt);
    }
  }

  function showProposalModal(title, payload) {
    var modal = document.getElementById("proposal-diff-modal");
    var modalTitle = document.getElementById("proposal-modal-title");
    var modalContent = document.getElementById("proposal-modal-content");
    if (modalTitle) modalTitle.textContent = title;
    if (modalContent) modalContent.textContent = JSON.stringify(payload, null, 2);
    if (modal) modal.classList.remove("hidden");
  }

  async function fetchSourceRevisionTools(tenant, contractName, revisionId) {
    var url = "/api/v1/tenants/" + encodeURIComponent(tenant) + "/contracts/" + encodeURIComponent(contractName) + "/tools";
    if (revisionId) url += "?revision=" + encodeURIComponent(revisionId);
    var res = await request("GET", url);
    if (!res.ok) return [];
    return (res.payload && res.payload.tools) || [];
  }

  async function loadBundleDefinitionIntoComposer(bundle, definition, revisionId) {
    syncBundleTenant();
    var tenant = (bundle && bundle.tenantId) || activeBundleTenant();
    if (bundleTenantInput) bundleTenantInput.value = tenant;
    if (bundleIdInput) bundleIdInput.value = bundle.id;
    var maxTools = (definition && definition.maxTools) || bundle.maxTools || 40;
    if (bundleMaxToolsInput) bundleMaxToolsInput.value = String(maxTools);
    var refs = (definition && definition.tools) || [];
    var toolCache = {};
    var next = [];
    for (var i = 0; i < refs.length; i += 1) {
      var ref = refs[i];
      var key = ref.contract + "@" + (ref.revisionId || "");
      if (!toolCache[key]) {
        toolCache[key] = await fetchSourceRevisionTools(tenant, ref.contract, ref.revisionId);
      }
      var tool = toolCache[key].filter(function (candidate) { return candidate.name === ref.tool; })[0];
      next.push({
        contract: ref.contract,
        tool: ref.tool,
        revisionId: ref.revisionId || "",
        name: ref.name || ref.tool,
        prefix: ref.prefix || "",
        description: ref.description !== undefined ? ref.description : ((tool && tool.description) || ""),
        sourceDescription: (tool && tool.description) || "",
        descriptionOverride: ref.description,
        inputSchema: tool ? tool.inputSchema : undefined,
        method: (tool && tool.method) || "",
        path: (tool && tool.path) || "",
        projection: ref.projection,
        cache: ref.cache
      });
    }
    bundleSelection = next;
    renderBundleComposer();
    setBundleStatus("Loaded bundle " + bundle.id + (revisionId ? " revision " + String(revisionId).slice(0, 16) : "") + " into composer as a new version", "ok");
  }

  function bundleInsightsWindowMs() {
    var raw = bundleInsightsWindow ? Number(bundleInsightsWindow.value) : 3600000;
    return Number.isFinite(raw) && raw >= 1000 ? raw : 3600000;
  }

  function editableVisibleName(tool) {
    var base = tool.name || tool.tool;
    return tool.prefix ? tool.prefix + "__" + base : base;
  }

  function applySuggestionLocal(definition, suggestion) {
    var next = JSON.parse(JSON.stringify(definition || { maxTools: 40, tools: [] }));
    if (!Array.isArray(next.tools)) next.tools = [];
    if (suggestion.kind === "remove_unused_tool") {
      var remaining = next.tools.filter(function (tool) {
        return editableVisibleName(tool) !== suggestion.toolName;
      });
      if (remaining.length > 0) next.tools = remaining;
      return next;
    }
    if (!suggestion.apply) return next;
    for (var i = 0; i < next.tools.length; i += 1) {
      if (editableVisibleName(next.tools[i]) !== suggestion.toolName) continue;
      if (suggestion.apply.action === "set_projection") {
        next.tools[i].projection = suggestion.apply.projection;
      } else if (suggestion.apply.action === "set_cache") {
        next.tools[i].cache = { ttlSeconds: suggestion.apply.ttlSeconds };
      }
    }
    return next;
  }

  function renderBundleInsights(bundle, insights, compare) {
    if (!bundleInsightsEl) return;
    bundleInsightsEl.textContent = "";
    bundleInsightsEl.classList.remove("hidden");
    var header = document.createElement("div");
    header.className = "card-heading";
    var title = document.createElement("h3");
    title.style.margin = "0";
    title.textContent = "Insights · " + bundle.id + " · revision " + String(insights.revisionId).slice(0, 16);
    header.appendChild(title);
    var headerActions = document.createElement("div");
    headerActions.className = "actions";
    headerActions.style.margin = "0";
    if (insights.suggestions && insights.suggestions.length > 0) {
      var applyAll = document.createElement("button");
      applyAll.type = "button";
      applyAll.className = "primary";
      applyAll.textContent = "Load suggested next version into composer";
      applyAll.addEventListener("click", function () {
        loadBundleDefinitionIntoComposer(bundle, insights.candidateDefinition, insights.revisionId).then(function () {
          setBundleStatus("Loaded " + insights.suggestions.length + " suggestion(s) into composer for " + bundle.id, "ok");
        }).catch(function () {});
      });
      headerActions.appendChild(applyAll);
    }
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "secondary";
    closeBtn.textContent = "Close insights";
    closeBtn.addEventListener("click", function () {
      bundleInsightsEl.classList.add("hidden");
      bundleInsightsEl.textContent = "";
    });
    headerActions.appendChild(closeBtn);
    header.appendChild(headerActions);
    bundleInsightsEl.appendChild(header);

    var summary = insights.metrics.summary;
    var meta = document.createElement("p");
    meta.className = "hint";
    meta.textContent = "Window " + new Date(insights.window.since).toLocaleString() + " → " + new Date(insights.window.until).toLocaleString() + " · " + insights.toolCount + " tool(s) · " + summary.totalRequests + " call(s)";
    bundleInsightsEl.appendChild(meta);

    var cards = document.createElement("div");
    cards.className = "grid";
    var metricPairs = [
      ["Calls", summary.totalRequests],
      ["Errors", summary.totalErrors],
      ["Error rate", Math.round(summary.errorRate * 1000) / 10 + "%"],
      ["P95 latency", summary.p95DurationMs + " ms"],
      ["Tokens", summary.totalTokens],
      ["Cache hit ratio", Math.round(summary.cacheHitRatio * 1000) / 10 + "%"]
    ];
    for (var c = 0; c < metricPairs.length; c += 1) {
      var card = document.createElement("div");
      card.className = "tool-item";
      card.style.flexDirection = "column";
      card.style.alignItems = "flex-start";
      var label = document.createElement("span");
      label.className = "hint";
      label.style.margin = "0";
      label.textContent = metricPairs[c][0];
      var value = document.createElement("strong");
      value.style.fontSize = "1.15rem";
      value.textContent = String(metricPairs[c][1]);
      card.appendChild(label);
      card.appendChild(value);
      cards.appendChild(card);
    }
    bundleInsightsEl.appendChild(cards);

    if (insights.unusedTools && insights.unusedTools.length > 0) {
      var unused = document.createElement("p");
      unused.className = "hint";
      unused.textContent = "Unused tools: " + insights.unusedTools.join(", ");
      bundleInsightsEl.appendChild(unused);
    }

    if (compare && compare.fromRevisionId !== compare.toRevisionId) {
      var compareBox = document.createElement("div");
      compareBox.className = "tool-item";
      compareBox.style.flexDirection = "column";
      compareBox.style.alignItems = "stretch";
      var compareTitle = document.createElement("strong");
      compareTitle.textContent = "Revision comparison: " + String(compare.fromRevisionId).slice(0, 14) + " → " + String(compare.toRevisionId).slice(0, 14);
      compareBox.appendChild(compareTitle);
      var compareMeta = document.createElement("div");
      compareMeta.className = "hint";
      compareMeta.textContent = "Calls Δ " + compare.delta.requests + " · Errors Δ " + compare.delta.errors + " · Tokens Δ " + compare.delta.totalTokens + " · P95 ms Δ " + compare.delta.p95DurationMs + " · Cache hit Δ " + Math.round(compare.delta.cacheHitRatio * 1000) / 10 + "%";
      compareBox.appendChild(compareMeta);
      if (compare.byTool && compare.byTool.length > 0) {
        for (var ci = 0; ci < compare.byTool.length; ci += 1) {
          var deltaRow = document.createElement("div");
          deltaRow.className = "hint";
          deltaRow.style.margin = "0.15rem 0 0 0";
          var d = compare.byTool[ci];
          deltaRow.textContent = d.toolName + ": calls " + (d.from ? d.from.requests : 0) + " → " + (d.to ? d.to.requests : 0) + ", errors " + (d.from ? d.from.errors : 0) + " → " + (d.to ? d.to.errors : 0) + ", tokens " + (d.from ? d.from.tokens : 0) + " → " + (d.to ? d.to.tokens : 0);
          compareBox.appendChild(deltaRow);
        }
      }
      bundleInsightsEl.appendChild(compareBox);
    }

    var table = document.createElement("table");
    table.className = "table";
    var thead = document.createElement("thead");
    var headRow = document.createElement("tr");
    var headers = ["Tool", "Calls", "Errors", "Avg ms", "Tokens", "Cached", "Last used"];
    for (var h = 0; h < headers.length; h += 1) {
      var th = document.createElement("th");
      th.textContent = headers[h];
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = document.createElement("tbody");
    var byTool = insights.metrics.byTool || [];
    if (byTool.length === 0) {
      var emptyRow = document.createElement("tr");
      var emptyCell = document.createElement("td");
      emptyCell.colSpan = headers.length;
      emptyCell.className = "hint";
      emptyCell.textContent = "No tool calls recorded in this window yet. Invoke the bundle MCP endpoint and refresh insights.";
      emptyRow.appendChild(emptyCell);
      tbody.appendChild(emptyRow);
    }
    for (var t = 0; t < byTool.length; t += 1) {
      var tool = byTool[t];
      var tr = document.createElement("tr");
      var lastUsed = insights.lastUsedByTool && insights.lastUsedByTool[tool.toolName] ? new Date(insights.lastUsedByTool[tool.toolName]).toLocaleString() : "-";
      var values = [tool.toolName, tool.requests, tool.errors, tool.avgDurationMs, tool.tokens, tool.cached, lastUsed];
      for (var v = 0; v < values.length; v += 1) {
        var td = document.createElement("td");
        td.textContent = String(values[v]);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    bundleInsightsEl.appendChild(table);

    var suggestionTitle = document.createElement("h3");
    suggestionTitle.style.margin = "1rem 0 0.5rem 0";
    suggestionTitle.style.fontSize = "0.9rem";
    suggestionTitle.textContent = "Suggestions (" + ((insights.suggestions && insights.suggestions.length) || 0) + ")";
    bundleInsightsEl.appendChild(suggestionTitle);

    if (!insights.suggestions || insights.suggestions.length === 0) {
      var noHints = document.createElement("p");
      noHints.className = "hint";
      noHints.textContent = "No optimization suggestions for this revision and window.";
      bundleInsightsEl.appendChild(noHints);
    } else {
      for (var s = 0; s < insights.suggestions.length; s += 1) {
        (function (suggestion) {
          var row = document.createElement("div");
          row.className = "tool-item";
          row.style.flexDirection = "column";
          row.style.alignItems = "stretch";
          var rowHead = document.createElement("div");
          rowHead.style.display = "flex";
          rowHead.style.justifyContent = "space-between";
          rowHead.style.alignItems = "center";
          rowHead.style.gap = "0.5rem";
          var rowTitle = document.createElement("strong");
          rowTitle.textContent = suggestion.title;
          rowHead.appendChild(rowTitle);
          var actions = document.createElement("div");
          actions.className = "actions";
          actions.style.margin = "0";
          var badge = document.createElement("span");
          badge.className = "badge " + (suggestion.severity === "critical" ? "disabled" : suggestion.severity === "warning" ? "warn" : "");
          badge.textContent = suggestion.severity;
          actions.appendChild(badge);
          if (suggestion.apply) {
            var applyBtn = document.createElement("button");
            applyBtn.type = "button";
            applyBtn.className = "secondary";
            applyBtn.textContent = "Apply in composer";
            applyBtn.addEventListener("click", function () {
              var single = applySuggestionLocal(insights.baseDefinition, suggestion);
              loadBundleDefinitionIntoComposer(bundle, single, insights.revisionId).then(function () {
                setBundleStatus("Applied suggestion '" + suggestion.title + "' in composer", "ok");
              }).catch(function () {});
            });
            actions.appendChild(applyBtn);
          }
          rowHead.appendChild(actions);
          row.appendChild(rowHead);
          var message = document.createElement("div");
          message.className = "hint";
          message.style.margin = "0.25rem 0 0 0";
          message.textContent = suggestion.message;
          row.appendChild(message);
          var evidence = document.createElement("pre");
          evidence.className = "code-block";
          evidence.style.margin = "0.35rem 0 0 0";
          evidence.style.maxHeight = "120px";
          evidence.textContent = JSON.stringify(suggestion.evidence || {}, null, 2);
          row.appendChild(evidence);
          bundleInsightsEl.appendChild(row);
        })(insights.suggestions[s]);
      }
    }
  }

  async function loadBundles() {
    syncBundleTenant();
    var result = await request("GET", tenantScopedPath("/bundles"));
    if (!result.ok) {
      show("Bundles", result);
      setBundleStatus("Failed to load bundles: HTTP " + result.status, "error");
      return;
    }
    var bundles = (result.payload && result.payload.bundles) || [];
    bundleListEl.textContent = "";
    if (bundles.length === 0) {
      var empty = document.createElement("p");
      empty.className = "hint"; empty.textContent = "No bundles for this tenant.";
      bundleListEl.appendChild(empty);
      setBundleStatus("No bundles", "ok");
      return;
    }
    for (var i = 0; i < bundles.length; i += 1) {
      var summary = bundles[i];
      var detailRes = await request("GET", tenantScopedPath("/bundles/" + encodeURIComponent(summary.id)));
      var bundle = detailRes.ok ? detailRes.payload : summary;
      (function (bundle) {
        var item = document.createElement("div");
        item.className = "tool-item";
        item.style.flexDirection = "column";
        item.style.alignItems = "stretch";
        var info = document.createElement("div"); info.className = "tool-info";
        var header = document.createElement("div"); header.className = "tool-header-row";
        var name = document.createElement("span"); name.className = "tool-name"; name.textContent = bundle.id; header.appendChild(name);
        var badge = document.createElement("span"); badge.className = "badge " + (bundle.status === "active" ? "enabled" : bundle.status === "proposal" ? "warn" : "disabled"); badge.textContent = bundle.status; header.appendChild(badge);
        if (bundle.activeRevisionId) {
          var revBadge = document.createElement("span"); revBadge.className = "badge"; revBadge.textContent = "active rev " + String(bundle.activeRevisionId).slice(0, 14); header.appendChild(revBadge);
        }
        var outdatedCount = (bundle.tools || []).filter(function (tool) { return tool.sourceOutdated; }).length;
        if (outdatedCount > 0) {
          var staleBadge = document.createElement("span"); staleBadge.className = "badge warn"; staleBadge.textContent = outdatedCount + " stale source pin(s)"; header.appendChild(staleBadge);
        }
        info.appendChild(header);
        var desc = document.createElement("div"); desc.className = "tool-desc";
        desc.textContent = (bundle.toolCount || 0) + " tool(s) · scopes: " + ((bundle.requiredScopes || []).join(", ") || "none") + " · hosts: " + ((bundle.destination && bundle.destination.allowedHosts) || []).join(", ");
        info.appendChild(desc);
        var names = document.createElement("div"); names.className = "hint"; names.style.margin = "0";
        names.textContent = "tools: " + ((bundle.tools || []).map(function (t) { return t.name; }).join(", ") || "(none)");
        info.appendChild(names);
        item.appendChild(info);

        var exportLine = document.createElement("div");
        exportLine.className = "hint";
        exportLine.style.margin = "0.5rem 0";
        exportLine.textContent = "Eject: npx chainmcp eject --bundle " + bundle.id + " --tenant " + bundle.tenantId + (bundle.activeRevisionId ? " --revision " + bundle.activeRevisionId : "");
        item.appendChild(exportLine);

        var revisions = bundle.revisions || [];
        var revisionSelect = document.createElement("select");
        for (var r = 0; r < revisions.length; r += 1) {
          var opt = document.createElement("option");
          opt.value = revisions[r].revisionId;
          opt.textContent = revisions[r].revisionId + " · " + revisions[r].status + " · " + revisions[r].toolCount + " tool(s)";
          if (revisions[r].revisionId === bundle.activeRevisionId) opt.selected = true;
          revisionSelect.appendChild(opt);
        }
        item.appendChild(revisionSelect);

        var actions = document.createElement("div"); actions.className = "tool-actions"; actions.style.marginTop = "0.5rem";
        function addAction(label, handler) {
          var btn = document.createElement("button"); btn.type = "button"; btn.className = "secondary"; btn.textContent = label;
          btn.addEventListener("click", action(handler));
          actions.appendChild(btn);
        }
        addAction("Load into composer / new version", async function () {
          var chosenId = revisionSelect.value;
          var chosenRevision = (bundle.revisions || []).filter(function (rev) { return rev.revisionId === chosenId; })[0];
          var definition = (chosenRevision && chosenRevision.definition) || bundle.definition;
          if (!definition) {
            setBundleStatus("No editable definition is available for bundle " + bundle.id, "error");
            return;
          }
          await loadBundleDefinitionIntoComposer(bundle, definition, chosenId);
        });
        addAction("Diff revisions", async function () {
          var query = "?to=" + encodeURIComponent(revisionSelect.value);
          if (bundle.activeRevisionId) query += "&from=" + encodeURIComponent(bundle.activeRevisionId);
          var res = await request("GET", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/diff" + query));
          show("Bundle revision diff", res);
          if (res.ok) {
            showProposalModal("Bundle revision diff: " + bundle.id, res.payload);
            setBundleStatus("Loaded diff for bundle " + bundle.id, "ok");
          } else {
            setBundleStatus("Diff failed: HTTP " + res.status, "error");
          }
        });
        addAction("Refresh source pins", async function () {
          var res = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/refresh-pins"), { revisionId: revisionSelect.value });
          show("Refresh bundle source pins", res);
          if (!res.ok) {
            setBundleStatus("Refresh pins failed: " + ((res.payload && res.payload.error && res.payload.error.message) || ("HTTP " + res.status)), "error");
            return;
          }
          var changed = (res.payload && res.payload.changedPins) || [];
          showProposalModal("Source pin updates: " + bundle.id, res.payload);
          if (changed.length === 0) {
            setBundleStatus("All source pins for " + bundle.id + " are current", "ok");
            return;
          }
          if (window.confirm("Load " + changed.length + " updated source pin(s) into the composer?")) {
            await loadBundleDefinitionIntoComposer(bundle, res.payload.definition, revisionSelect.value);
            setBundleStatus("Loaded upgraded source pins into composer for " + bundle.id, "ok");
          }
        });
        addAction("Insights", async function () {
          var windowMs = bundleInsightsWindowMs();
          var revisionId = revisionSelect.value;
          var insightsRes = await request("GET", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/insights?revision=" + encodeURIComponent(revisionId) + "&windowMs=" + windowMs));
          show("Bundle insights", insightsRes);
          if (!insightsRes.ok) {
            setBundleStatus("Insights failed: " + ((insightsRes.payload && insightsRes.payload.error && insightsRes.payload.error.message) || ("HTTP " + insightsRes.status)), "error");
            return;
          }
          var compareRes = await request("GET", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/compare?to=" + encodeURIComponent(revisionId) + "&windowMs=" + windowMs));
          renderBundleInsights(bundle, insightsRes.payload, compareRes.ok ? compareRes.payload : null);
          setBundleStatus("Insights loaded for " + bundle.id + " · " + insightsRes.payload.metrics.summary.totalRequests + " call(s) in window", "ok");
        });
        addAction("Download self-hosted zip", async function () {
          var url = tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/export?revision=" + encodeURIComponent(revisionSelect.value));
          setBundleStatus("Building self-hosted archive for " + bundle.id + "...", "ok");
          var res = await fetch(url, { headers: { authorization: authorization() } });
          if (!res.ok) {
            var message = "HTTP " + res.status;
            try {
              var payload = await res.json();
              message = (payload && payload.error && payload.error.message) || message;
            } catch (e) {}
            setBundleStatus("Export failed: " + message, "error");
            return;
          }
          var blob = await res.blob();
          var disposition = res.headers.get("content-disposition") || "";
          var match = /filename="([^"]+)"/.exec(disposition);
          var fileName = match && match[1] ? match[1] : "chainmcp-bundle-" + bundle.id + ".zip";
          var link = document.createElement("a");
          var objectUrl = URL.createObjectURL(blob);
          link.href = objectUrl;
          link.download = fileName;
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(function () { URL.revokeObjectURL(objectUrl); }, 1000);
          setBundleStatus("Downloaded self-hosted archive " + fileName + " · set CHAINMCP_TOKEN on your host", "ok");
        });
        addAction("Connect MCP", async function () {
          var res = await request("GET", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/connect"));
          show("Bundle MCP connection", res);
          if (!res.ok) {
            setBundleStatus("Connection details failed: HTTP " + res.status, "error");
            return;
          }
          showProposalModal("Connect MCP server: " + bundle.id, res.payload);
          if (res.payload && res.payload.ready) {
            setBundleStatus("MCP ready at " + res.payload.mcp.url + " · " + res.payload.toolCount + " tool(s)", "ok");
          } else {
            setBundleStatus("MCP endpoint not active: " + ((res.payload && res.payload.notice) || bundle.id), "error");
          }
        });
        addAction("Test tools/list", async function () {
          var res = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/mcp/test"));
          show("MCP tools/list test", res);
          if (!res.ok) {
            setBundleStatus("MCP tools/list failed: " + ((res.payload && res.payload.error && res.payload.error.message) || ("HTTP " + res.status)), "error");
            return;
          }
          var names = (res.payload && res.payload.toolNames) || [];
          showProposalModal("MCP tools/list: " + bundle.id, res.payload);
          setBundleStatus("tools/list returned " + names.length + " tool(s)" + (res.payload && res.payload.matchesPreview ? " (matches preview)" : " (differs from preview)") + ": " + names.join(", "), res.payload && res.payload.matchesPreview ? "ok" : "error");
        });
        addAction("Activate revision", async function () {
          var res = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/activate"), { revisionId: revisionSelect.value });
          show("Bundle activate", res);
          setBundleStatus("Activate " + bundle.id + ": HTTP " + res.status, res.ok ? "ok" : "error");
          if (res.ok) await loadBundles();
        });
        addAction("Rollback", async function () {
          var res = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/rollback"), { revisionId: revisionSelect.value });
          show("Bundle rollback", res);
          setBundleStatus("Rollback " + bundle.id + ": HTTP " + res.status, res.ok ? "ok" : "error");
          if (res.ok) await loadBundles();
        });
        addAction("Disable", async function () {
          var res = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/disable"), {});
          show("Bundle disable", res);
          setBundleStatus("Disable " + bundle.id + ": HTTP " + res.status, res.ok ? "ok" : "error");
          if (res.ok) await loadBundles();
        });
        addAction("Load snippets", async function () {
          var res = await request("GET", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/snippets?transport=sse"));
          show("Bundle snippets", res);
          if (res.ok) {
            showProposalModal("Bundle snippets: " + bundle.id, res.payload);
            setBundleStatus("Loaded snippets for bundle " + bundle.id, "ok");
          } else {
            setBundleStatus("Snippets failed: HTTP " + res.status, "error");
          }
        });
        item.appendChild(actions);

        var pending = bundle.proposals || [];
        if (pending.length > 0) {
          var propHeading = document.createElement("div");
          propHeading.style.marginTop = "0.75rem";
          propHeading.style.fontWeight = "600";
          propHeading.textContent = "Pending proposals (" + pending.length + ")";
          item.appendChild(propHeading);
          for (var p = 0; p < pending.length; p += 1) {
            (function (proposal) {
              var pRow = document.createElement("div");
              pRow.style.marginTop = "0.35rem";
              pRow.style.padding = "0.5rem";
              pRow.style.border = "1px solid var(--border)";
              pRow.style.borderRadius = "6px";
              var pTitle = document.createElement("div");
              pTitle.style.fontWeight = "600";
              pTitle.textContent = "Proposal " + proposal.revisionId + " · by " + (proposal.proposedBy || "agent");
              pRow.appendChild(pTitle);
              var pMeta = document.createElement("div");
              pMeta.className = "hint";
              pMeta.style.margin = "0.2rem 0";
              pMeta.textContent = (proposal.toolCount || 0) + " tool(s)" + (proposal.estimatedTokenSavings ? " · ~" + proposal.estimatedTokenSavings + " tokens/call saved" : "") + (proposal.proposalReason ? " · " + proposal.proposalReason : "");
              pRow.appendChild(pMeta);
              var pActions = document.createElement("div");
              pActions.className = "tool-actions";
              function pAction(label, handler) {
                var btn = document.createElement("button"); btn.type = "button"; btn.className = "secondary"; btn.textContent = label;
                btn.addEventListener("click", action(handler));
                pActions.appendChild(btn);
              }
              pAction("Review diff", async function () {
                var diffRes = await request("GET", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/proposals/" + encodeURIComponent(proposal.revisionId)));
                if (!diffRes.ok) { alert("Failed to load diff: HTTP " + diffRes.status); return; }
                showProposalModal("Bundle Proposal Review: " + proposal.revisionId, diffRes.payload);
              });
              pAction("Approve & publish", async function () {
                if (!window.confirm("Approve bundle proposal " + proposal.revisionId + " and activate it?")) return;
                var res = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/proposals/" + encodeURIComponent(proposal.revisionId) + "/approve"), {});
                show("Bundle proposal approve", res);
                setBundleStatus("Proposal " + proposal.revisionId + " approved: HTTP " + res.status, res.ok ? "ok" : "error");
                if (res.ok) await loadBundles();
              });
              pAction("Reject", async function () {
                var reason = window.prompt("Optional rejection reason for " + proposal.revisionId + ":");
                if (reason === null) return;
                var res = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(bundle.id) + "/proposals/" + encodeURIComponent(proposal.revisionId) + "/reject"), { reason: reason || "Rejected by operator in Web Studio" });
                show("Bundle proposal reject", res);
                setBundleStatus("Proposal " + proposal.revisionId + " rejected: HTTP " + res.status, res.ok ? "ok" : "error");
                if (res.ok) await loadBundles();
              });
              pRow.appendChild(pActions);
              item.appendChild(pRow);
            })(pending[p]);
          }
        }
        bundleListEl.appendChild(item);
      })(bundle);
    }
    setBundleStatus("Loaded " + bundles.length + " bundle(s)", "ok");
  }

  async function publishBundle() {
    syncBundleTenant();
    var id = (bundleIdInput && bundleIdInput.value || "").trim();
    if (!id) throw new Error("Bundle id is required");
    if (bundleSelection.length === 0) throw new Error("Select at least one tool for the bundle");
    var maxTools = parseInt(bundleMaxToolsInput && bundleMaxToolsInput.value, 10) || 40;
    var tools = bundleToolRefs();
    var mode = bundleModeSelect ? bundleModeSelect.value : "direct";
    if (mode === "proposal") {
      var proposalBody = { id: id, tools: tools, maxTools: maxTools };
      if (bundleProposedByInput && bundleProposedByInput.value.trim()) proposalBody.proposedBy = bundleProposedByInput.value.trim();
      if (bundleProposalReasonInput && bundleProposalReasonInput.value.trim()) proposalBody.proposalReason = bundleProposalReasonInput.value.trim();
      var proposalRes = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(id) + "/proposals"), proposalBody);
      show("Bundle proposal", proposalRes);
      if (!proposalRes.ok) {
        setBundleStatus("Proposal failed: HTTP " + proposalRes.status + (proposalRes.payload && proposalRes.payload.error ? " · " + proposalRes.payload.error.code : ""), "error");
        return;
      }
      setBundleStatus("Submitted proposal " + proposalRes.payload.proposal.revisionId + " for approval", "ok");
      await loadBundles();
      return;
    }
    var diffRes = await request("POST", tenantScopedPath("/bundles/" + encodeURIComponent(id) + "/diff"), { tools: tools, maxTools: maxTools });
    if (diffRes.ok && diffRes.payload && diffRes.payload.diff) {
      showProposalModal("Bundle change preview: " + id, diffRes.payload);
      if (!window.confirm("Publish this revision of bundle '" + id + "'?")) {
        setBundleStatus("Publish cancelled after reviewing the diff", "ok");
        return;
      }
    }
    var body = { id: id, tools: tools, maxTools: maxTools, autoActivate: true };
    var result = await request("POST", tenantScopedPath("/bundles"), body);
    show("Bundle publish", result);
    if (!result.ok) {
      setBundleStatus("Publish failed: HTTP " + result.status + (result.payload && result.payload.error ? " · " + result.payload.error.code : ""), "error");
      return;
    }
    var payload = result.payload || {};
    setBundleStatus("Published bundle " + id + " (" + tools.length + " tool(s)) · revision " + (payload.latestRevisionId || payload.activeRevisionId || "") + " · hosts " + (((payload.destination && payload.destination.allowedHosts) || []).join(", ")), "ok");
    await loadBundles();
  }

  function renderSpecDiagnostics(payload, fallbackMessage) {
    if (!bundleSpecDiagnostics) return;
    if (payload && Array.isArray(payload.diagnostics) && payload.diagnostics.length > 0) {
      bundleSpecDiagnostics.textContent = JSON.stringify(payload.diagnostics, null, 2);
      return;
    }
    if (payload && payload.error) {
      bundleSpecDiagnostics.textContent = JSON.stringify(payload, null, 2);
      return;
    }
    bundleSpecDiagnostics.textContent = fallbackMessage || "No diagnostics.";
  }

  async function ingestSpec() {
    syncBundleTenant();
    var contract = (bundleSpecContractInput && bundleSpecContractInput.value || "").trim();
    var specUrl = (bundleSpecUrlInput && bundleSpecUrlInput.value || "").trim();
    var baseUrl = (bundleSpecBaseUrlInput && bundleSpecBaseUrlInput.value || "").trim();
    var allowedHosts = (bundleSpecAllowedHostsInput && bundleSpecAllowedHostsInput.value || "").trim();
    var strict = bundleSpecStrictInput ? !!bundleSpecStrictInput.checked : true;
    var activate = bundleSpecActivateInput ? !!bundleSpecActivateInput.checked : false;
    var content = (bundleSpecContent && bundleSpecContent.value || "").trim();
    var file = bundleSpecFileInput && bundleSpecFileInput.files && bundleSpecFileInput.files[0];
    if (file && (specUrl || content)) throw new Error("Provide a spec file, URL, or pasted content, not more than one");
    if (!file && !specUrl && !content) throw new Error("Provide spec file, URL, or pasted content");
    if (!file && specUrl && content) throw new Error("Provide either spec URL or pasted content, not both");
    if (bundleSpecDiagnostics) bundleSpecDiagnostics.textContent = "";
    if (file) {
      var form = new FormData();
      if (contract) form.append("contract", contract);
      if (baseUrl) form.append("baseUrl", baseUrl);
      if (allowedHosts) form.append("allowedHosts", allowedHosts);
      form.append("strict", String(strict));
      form.append("activate", String(activate));
      form.append("file", file);
      var uploadRes = await request("POST", tenantScopedPath("/specs"), form);
      show("Spec intake", uploadRes);
      if (!uploadRes.ok) {
        renderSpecDiagnostics(uploadRes.payload, "Spec intake failed");
        setBundleStatus("Spec intake failed: HTTP " + uploadRes.status + (uploadRes.payload && uploadRes.payload.error ? " · " + uploadRes.payload.error.code : ""), "error");
        return;
      }
      renderSpecDiagnostics(uploadRes.payload, "Compiled without diagnostics.");
      if (bundleSpecContractInput && !contract) bundleSpecContractInput.value = uploadRes.payload.contractName || "";
      setBundleStatus("Spec file ingested for " + uploadRes.payload.contractName + " (" + ((uploadRes.payload && uploadRes.payload.toolCount) || 0) + " tools) · " + uploadRes.payload.status, "ok");
      await loadContracts();
      await loadBundleSources();
      return;
    }
    var body = {};
    if (contract) body.contract = contract;
    if (baseUrl) body.baseUrl = baseUrl;
    if (allowedHosts) body.allowedHosts = allowedHosts.split(/[\\s,]+/).map(function (host) { return host.trim(); }).filter(Boolean);
    body.strict = strict;
    body.activate = activate;
    if (specUrl) body.url = specUrl; else body.content = content;
    var result = await request("POST", tenantScopedPath("/specs"), body);
    show("Spec intake", result);
    if (!result.ok) {
      renderSpecDiagnostics(result.payload, "Spec intake failed");
      setBundleStatus("Spec intake failed: HTTP " + result.status + (result.payload && result.payload.error ? " · " + result.payload.error.code + " · " + result.payload.error.message : ""), "error");
      return;
    }
    renderSpecDiagnostics(result.payload, "Compiled without diagnostics.");
    if (bundleSpecContractInput && !contract) bundleSpecContractInput.value = result.payload.contractName || "";
    setBundleStatus("Spec ingested for " + result.payload.contractName + " (" + ((result.payload && result.payload.toolCount) || 0) + " tools) · " + result.payload.status, "ok");
    await loadContracts();
    await loadBundleSources();
  }

  async function loadContracts() {
    var result = await request("GET", "/api/v1/contracts");
    if (!result.ok) {
      show("Contracts", result);
      setStatus("HTTP " + result.status, "error");
      return;
    }
    contracts = result.payload.contracts || [];
    contractSelect.textContent = "";
    if (contracts.length === 0) {
      var empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "No contracts are bound to this token";
      contractSelect.appendChild(empty);
      setStatus("No contracts bound", "error");
      return;
    }
    for (var i = 0; i < contracts.length; i += 1) {
      var option = document.createElement("option");
      option.value = String(i);
      option.textContent = contracts[i].tenantId + " / " + contracts[i].contractName;
      contractSelect.appendChild(option);
    }
    show("Contracts", result.payload);
    setStatus(contracts.length + " contract(s)", "ok");
    await loadTools();
  }

  async function loadTools() {
    if (!toolsList) return;
    var picked;
    try {
      picked = selectedContract();
    } catch {
      toolsList.textContent = "";
      var hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "Load a contract to inspect and curate its endpoints.";
      toolsList.appendChild(hint);
      return;
    }
    var result = await request("GET", endpoint("tools"));
    if (!result.ok) {
      show("Tools", result);
      setStatus("Failed to load tools: HTTP " + result.status, "error");
      return;
    }
    var tools = (result.payload && result.payload.tools) || [];
    toolsList.textContent = "";
    if (pgToolSelect) {
      pgToolSelect.textContent = "";
    }
    if (obsToolFilter) {
      obsToolFilter.textContent = "";
      var allOpt = document.createElement("option");
      allOpt.value = "";
      allOpt.textContent = "All Tools";
      obsToolFilter.appendChild(allOpt);
    }
    if (tools.length === 0) {
      var emptyMsg = document.createElement("p");
      emptyMsg.className = "hint";
      emptyMsg.textContent = "No tools defined in this contract.";
      toolsList.appendChild(emptyMsg);
      if (pgBadge) pgBadge.textContent = "No tools";
      loadObservabilityMetrics().catch(function () {});
      return;
    }

    if (pgBadge && tools.length > 0) {
      pgBadge.textContent = tools[0].name;
    }

    for (var i = 0; i < tools.length; i += 1) {
      if (pgToolSelect) {
        var opt = document.createElement("option");
        opt.value = tools[i].name;
        opt.textContent = tools[i].name + (tools[i].enabled === false ? " (pruned)" : "");
        pgToolSelect.appendChild(opt);
      }
      if (obsToolFilter) {
        var toOpt = document.createElement("option");
        toOpt.value = tools[i].name;
        toOpt.textContent = tools[i].name;
        obsToolFilter.appendChild(toOpt);
      }
      (function (tool) {
        var item = document.createElement("div");
        item.className = "tool-item";

        var info = document.createElement("div");
        info.className = "tool-info";

        var headerRow = document.createElement("div");
        headerRow.className = "tool-header-row";

        var nameSpan = document.createElement("span");
        nameSpan.className = "tool-name";
        nameSpan.textContent = tool.name;
        headerRow.appendChild(nameSpan);

        var badge = document.createElement("span");
        badge.className = "badge " + (tool.enabled !== false ? "enabled" : "disabled");
        badge.textContent = tool.enabled !== false ? "Active" : "Pruned";
        headerRow.appendChild(badge);

        info.appendChild(headerRow);

        if (tool.description) {
          var descP = document.createElement("div");
          descP.className = "tool-desc";
          descP.textContent = tool.description;
          info.appendChild(descP);
        }

        if (tool.inputSchema) {
          var schemaDetails = document.createElement("details");
          var summary = document.createElement("summary");
          summary.textContent = "Input Schema";
          summary.className = "hint";
          summary.style.cursor = "pointer";
          schemaDetails.appendChild(summary);
          var pre = document.createElement("pre");
          pre.className = "tool-schema";
          pre.textContent = JSON.stringify(tool.inputSchema, null, 2);
          schemaDetails.appendChild(pre);
          info.appendChild(schemaDetails);
        }

        item.appendChild(info);

        var actions = document.createElement("div");
        actions.className = "tool-actions";

        var toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = tool.enabled !== false ? "secondary" : "primary";
        toggleBtn.textContent = tool.enabled !== false ? "Prune" : "Enable";
        toggleBtn.addEventListener("click", action(async function () {
          var targetEnabled = tool.enabled === false;
          var patchRes = await request(
            "PATCH",
            endpoint("tools/" + encodeURIComponent(tool.name)),
            { enabled: targetEnabled }
          );
          if (!patchRes.ok) {
            show("Curate Tool", patchRes);
            setStatus(
              "Curate failed: HTTP " + patchRes.status + (patchRes.payload && patchRes.payload.error ? " · " + patchRes.payload.error.code : ""),
              "error"
            );
            return;
          }
          setStatus("Tool '" + tool.name + "' " + (targetEnabled ? "enabled" : "pruned"), "ok");
          await loadTools();
        }));

        var playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = "secondary";
        playBtn.textContent = "Playground";
        playBtn.addEventListener("click", function () {
          if (pgToolSelect) pgToolSelect.value = tool.name;
          if (pgBadge) pgBadge.textContent = tool.name;
          var el = document.getElementById("playground-section");
          if (el) el.scrollIntoView({ behavior: "smooth" });
          if (pgArguments) pgArguments.focus();
        });

        actions.appendChild(toggleBtn);
        actions.appendChild(playBtn);
        item.appendChild(actions);

        toolsList.appendChild(item);
      })(tools[i]);
    }
    loadObservabilityMetrics().catch(function () {});
    loadClientSnippets().catch(function () {});
    loadProposals().catch(function () {});
  }

  async function testFireTool() {
    var toolName = pgToolSelect ? pgToolSelect.value : "";
    if (!toolName) {
      setStatus("Select a tool to test first", "error");
      return;
    }
    var parsedArgs = {};
    var rawArgs = pgArguments ? pgArguments.value.trim() : "";
    if (rawArgs) {
      try {
        parsedArgs = JSON.parse(rawArgs);
      } catch (err) {
        showError("Arguments must be valid JSON: " + (err && err.message ? err.message : String(err)));
        return;
      }
    }
    var body = { arguments: parsedArgs };
    var inc = pgInclude ? pgInclude.value.trim() : "";
    var exc = pgExclude ? pgExclude.value.trim() : "";
    if (inc || exc) {
      body.projection = {};
      if (inc) body.projection.include = inc.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
      if (exc) body.projection.exclude = exc.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    }

    if (pgStatus) {
      pgStatus.textContent = "Test firing upstream...";
      pgStatus.className = "status";
    }

    var res = await request(
      "POST",
      endpoint("tools/" + encodeURIComponent(toolName) + "/test"),
      body
    );

    if (!res.ok) {
      if (pgRawOutput) pgRawOutput.textContent = JSON.stringify(res.payload, null, 2);
      if (pgProjectedOutput) pgProjectedOutput.textContent = "Execution failed.";
      if (pgStatus) {
        pgStatus.textContent = "HTTP " + res.status + " · Test failed";
        pgStatus.className = "status error";
      }
      loadObservabilityMetrics().catch(function () {});
      return;
    }

    var data = res.payload;
    if (pgRawOutput) pgRawOutput.textContent = JSON.stringify(data.raw, null, 2);
    if (pgProjectedOutput) pgProjectedOutput.textContent = JSON.stringify(data.projected, null, 2);
    if (data.metrics) {
      if (mRawTokens) mRawTokens.textContent = String(data.metrics.rawTokens);
      if (mProjTokens) mProjTokens.textContent = String(data.metrics.projectedTokens);
      if (mSavingsPct) mSavingsPct.textContent = data.metrics.percentSavings + "% (" + data.metrics.savedTokens + " tokens)";
    }
    if (pgStatus) {
      pgStatus.textContent = "HTTP 200 · " + data.executionTimeMs + " ms";
      pgStatus.className = "status ok";
    }
    setStatus("Tool '" + toolName + "' test fired in " + data.executionTimeMs + " ms", "ok");
    loadObservabilityMetrics().catch(function () {});
  }

  async function submit(action) {
    var body = { descriptors: readDescriptors() };
    var result = await request("POST", endpoint(action), body);
    show(action.toUpperCase() + " HTTP " + result.status, result.payload);
    if (!result.ok) {
      setStatus(
        "HTTP " + result.status + (result.payload && result.payload.error ? " · " + result.payload.error.code : ""),
        "error"
      );
      return;
    }
    var count = result.payload && result.payload.tools ? result.payload.tools.length : 0;
    setStatus("HTTP " + result.status + " · " + count + " tool(s)", "ok");
  }

  async function loadRevisions() {
    var result = await request("GET", endpoint("revisions"));
    show("REVISIONS HTTP " + result.status, result.payload);
    if (!result.ok) {
      setStatus("HTTP " + result.status, "error");
      return;
    }
    var count = result.payload && result.payload.revisions ? result.payload.revisions.length : 0;
    setStatus(count + " revision(s)", "ok");
  }

  function action(handler) {
    return async function () {
      setBusy(true);
      try {
        await handler();
      } catch (error) {
        showError(error && error.message ? error.message : error);
      } finally {
        setBusy(false);
      }
    };
  }

  document.getElementById("load").addEventListener("click", action(async function () {
    await loadContracts();
    syncBundleSourceSelect();
    syncBundleTenant();
  }));
  document.getElementById("revisions").addEventListener("click", action(loadRevisions));
  document.getElementById("load-tools").addEventListener("click", action(loadTools));
  if (pgToolSelect) {
    pgToolSelect.addEventListener("change", function () {
      if (pgBadge) pgBadge.textContent = pgToolSelect.value;
    });
  }
  var testFireBtn = document.getElementById("pg-test-fire");
  if (testFireBtn) {
    testFireBtn.addEventListener("click", action(testFireTool));
  }
  contractSelect.addEventListener("change", action(loadTools));
  document.getElementById("validate").addEventListener("click", action(function () {
    return submit("validate");
  }));
  document.getElementById("preview").addEventListener("click", action(function () {
    return submit("preview");
  }));
  document.getElementById("publish").addEventListener("click", action(async function () {
    var picked = selectedContract();
    var confirmed = window.confirm(
      "Replace the active toolset of " + picked.tenantId + " / " + picked.contractName + "?"
    );
    if (!confirmed) {
      setStatus("Publish cancelled");
      return;
    }
    await submit("publish");
    await loadTools();
  }));
  document.getElementById("rollback").addEventListener("click", action(async function () {
    var picked = selectedContract();
    var revisionId = window.prompt(
      "Stored revision id to restore for " + picked.tenantId + " / " + picked.contractName + " (dset_…):"
    );
    if (!revisionId) {
      setStatus("Rollback cancelled");
      return;
    }
    var result = await request("POST", endpoint("rollback"), {
      revisionId: revisionId.trim()
    });
    show("ROLLBACK HTTP " + result.status, result.payload);
    if (!result.ok) {
      setStatus(
        "HTTP " + result.status + (result.payload && result.payload.error ? " · " + result.payload.error.code : ""),
        "error"
      );
      return;
    }
    setStatus("Rolled back to " + revisionId.trim(), "ok");
    await loadTools();
  }));
  document.getElementById("example").addEventListener("click", function () {
    textarea.value = JSON.stringify(EXAMPLE, null, 2);
    setStatus("Example restored");
  });

  textarea.value = JSON.stringify(EXAMPLE, null, 2);

  // ---- Visual builder: forms emit one descriptor (array of one) ----
  var bName = document.getElementById("b-name");
  var bMethod = document.getElementById("b-method");
  var bPath = document.getElementById("b-path");
  var bDesc = document.getElementById("b-description");
  var bPName = document.getElementById("b-p-name");
  var bPIn = document.getElementById("b-p-in");
  var bPType = document.getElementById("b-p-type");
  var params = [];

  function emitDescriptor() {
    var name = bName.value.trim() || "example_tool";
    var props = {};
    var required = [];
    var requestParams = [];
    for (var i = 0; i < params.length; i += 1) {
      props[params[i].name] = { type: params[i].type };
      if (params[i].in === "path") required.push(params[i].name);
      requestParams.push({ name: params[i].name, in: params[i].in, required: params[i].in === "path" });
    }
    var descriptor = {
      descriptorVersion: 1,
      name: name,
      description: bDesc.value.trim() || "Descriptor built in the visual builder",
      request: {
        method: bMethod.value,
        path: bPath.value.trim() || "/example",
        ...(requestParams.length > 0 ? { parameters: requestParams } : {})
      },
      inputSchema: {
        type: "object",
        additionalProperties: false,
        ...(required.length > 0 ? { required: required } : {}),
        properties: props
      }
    };
    textarea.value = JSON.stringify([descriptor], null, 2);
  }

  [bName, bMethod, bPath, bDesc].forEach(function (el) {
    if (el) el.addEventListener("input", emitDescriptor);
    if (el) el.addEventListener("change", emitDescriptor);
  });
  var addParam = document.getElementById("add-param");
  if (addParam) {
    addParam.addEventListener("click", function () {
      var n = bPName.value.trim();
      if (!n) {
        setStatus("Enter a parameter name first", "error");
        return;
      }
      params.push({ name: n, in: bPIn.value, type: bPType.value });
      bPName.value = "";
      emitDescriptor();
      setStatus("Parameter added: " + n, "ok");
    });
  }
  // Observability & Shield Dashboard controller
  var obsAutoRefresh = document.getElementById("obs-auto-refresh");
  var obsRefreshBtn = document.getElementById("obs-refresh");
  var obsTimeWindow = document.getElementById("obs-time-window");
  var obsToolFilter = document.getElementById("obs-tool-filter");
  var obsStatusFilter = document.getElementById("obs-status-filter");
  var mValRequests = document.getElementById("m-val-requests");
  var mSubRequests = document.getElementById("m-sub-requests");
  var mValCache = document.getElementById("m-val-cache");
  var mSubCache = document.getElementById("m-sub-cache");
  var mValErrors = document.getElementById("m-val-errors");
  var mSubErrors = document.getElementById("m-sub-errors");
  var mValTokens = document.getElementById("m-val-tokens");
  var mSubTokens = document.getElementById("m-sub-tokens");
  var mValP95 = document.getElementById("m-val-p95");
  var mSubLatency = document.getElementById("m-sub-latency");
  var obsTelemetryBody = document.getElementById("obs-telemetry-body");
  var obsDiagnosticsBody = document.getElementById("obs-diagnostics-body");
  var diagBadgeCount = document.getElementById("diag-badge-count");
  var obsDetailModal = document.getElementById("obs-detail-modal");
  var obsModalContent = document.getElementById("obs-modal-content");
  var obsModalClose = document.getElementById("obs-modal-close");
  var obsTimer = null;

  async function loadObservabilityMetrics() {
    var windowMs = obsTimeWindow ? Number(obsTimeWindow.value || 3600000) : 3600000;
    var until = Date.now();
    var since = until - windowMs;
    var tool = obsToolFilter ? obsToolFilter.value : "";
    var statusVal = obsStatusFilter ? obsStatusFilter.value : "all";

    var qs = "since=" + since + "&until=" + until;
    if (tool) qs += "&tool=" + encodeURIComponent(tool);

    var picked;
    try {
      picked = selectedContract();
    } catch {
      picked = null;
    }

    var metricsPath = picked
      ? "/api/v1/tenants/" + encodeURIComponent(picked.tenantId) + "/telemetry/metrics?" + qs
      : "/api/v1/telemetry/metrics?" + qs;

    var telemPath = picked
      ? "/api/v1/tenants/" + encodeURIComponent(picked.tenantId) + "/telemetry?" + qs
      : "/api/v1/telemetry?" + qs;

    if (statusVal && statusVal !== "all") {
      telemPath += "&status=" + encodeURIComponent(statusVal);
    }
    telemPath += "&limit=50&order=desc";

    var diagPath = picked
      ? "/api/v1/tenants/" + encodeURIComponent(picked.tenantId) + "/diagnostics?" + qs
      : "/api/v1/diagnostics?" + qs;

    var [metricsRes, telemRes, diagRes] = await Promise.all([
      request("GET", metricsPath),
      request("GET", telemPath),
      request("GET", diagPath)
    ]);

    if (metricsRes.ok && metricsRes.payload && metricsRes.payload.summary) {
      var s = metricsRes.payload.summary;
      if (mValRequests) mValRequests.textContent = Number(s.totalRequests || 0).toLocaleString();
      if (mSubRequests) mSubRequests.textContent = (s.totalErrors || 0) + " errors (" + Math.round((s.errorRate || 0) * 100) + "%)";
      if (mValCache) mValCache.textContent = Math.round((s.cacheHitRatio || 0) * 100) + "%";
      if (mSubCache) mSubCache.textContent = (s.totalCached || 0) + " cached requests";
      if (mValErrors) mValErrors.textContent = Math.round((s.errorRate || 0) * 100) + "%";
      if (mSubErrors) mSubErrors.textContent = s.totalErrors > 0 ? s.totalErrors + " failed" : "healthy";
      if (mValTokens) mValTokens.textContent = Number(s.totalTokens || 0).toLocaleString();
      if (mSubTokens) mSubTokens.textContent = (s.avgTokensPerRequest || 0) + " avg / req";
      if (mValP95) mValP95.textContent = (s.p95DurationMs || 0) + "ms";
      if (mSubLatency) mSubLatency.textContent = "p50: " + (s.p50DurationMs || 0) + "ms | p99: " + (s.p99DurationMs || 0) + "ms";
    }

    if (telemRes.ok && telemRes.payload && Array.isArray(telemRes.payload.events) && obsTelemetryBody) {
      var events = telemRes.payload.events;
      obsTelemetryBody.textContent = "";
      if (events.length === 0) {
        var emptyRow = document.createElement("tr");
        var emptyCell = document.createElement("td");
        emptyCell.colSpan = 8;
        emptyCell.className = "empty-state";
        emptyCell.textContent = "No recent telemetry events recorded.";
        emptyRow.appendChild(emptyCell);
        obsTelemetryBody.appendChild(emptyRow);
      } else {
        events.forEach(function (ev) {
          var tr = document.createElement("tr");

          var tdTime = document.createElement("td");
          tdTime.textContent = new Date(ev.timestamp).toLocaleTimeString();
          tr.appendChild(tdTime);

          var tdTool = document.createElement("td");
          tdTool.className = "tool-name";
          tdTool.textContent = ev.toolName || "-";
          if (ev.contractName) {
            var contractHint = document.createElement("div");
            contractHint.className = "hint";
            contractHint.style.margin = "0";
            contractHint.textContent = ev.contractName + (ev.contractRevision ? " @ " + String(ev.contractRevision).slice(0, 14) : "");
            tdTool.appendChild(contractHint);
          }
          tr.appendChild(tdTool);

          var tdStatus = document.createElement("td");
          var stBadge = document.createElement("span");
          stBadge.className = "badge " + (ev.isError ? "disabled" : "enabled");
          stBadge.textContent = ev.isError ? (ev.errorCode || "error") : "ok";
          tdStatus.appendChild(stBadge);
          tr.appendChild(tdStatus);

          var tdCache = document.createElement("td");
          var cBadge = document.createElement("span");
          cBadge.className = "badge " + (ev.cached ? "cached" : "");
          cBadge.textContent = ev.cached ? "HIT" : "MISS";
          tdCache.appendChild(cBadge);
          tr.appendChild(tdCache);

          var tdDuration = document.createElement("td");
          tdDuration.textContent = ev.durationMs !== undefined ? ev.durationMs + "ms" : "-";
          tr.appendChild(tdDuration);

          var tdTokens = document.createElement("td");
          tdTokens.textContent = ev.tokenCount !== undefined ? String(ev.tokenCount) : "-";
          tr.appendChild(tdTokens);

          var tdTrace = document.createElement("td");
          if (ev.traceId) {
            var trBadge = document.createElement("span");
            trBadge.className = "badge trace";
            trBadge.title = ev.traceId;
            trBadge.textContent = ev.traceId.slice(0, 8) + "...";
            tdTrace.appendChild(trBadge);
          } else {
            tdTrace.textContent = "-";
          }
          tr.appendChild(tdTrace);

          var tdActions = document.createElement("td");
          var btnInspect = document.createElement("button");
          btnInspect.type = "button";
          btnInspect.className = "secondary";
          btnInspect.style.padding = "0.2rem 0.5rem";
          btnInspect.style.fontSize = "0.75rem";
          btnInspect.textContent = "Inspect";
          btnInspect.addEventListener("click", function () {
            if (obsModalContent) obsModalContent.textContent = JSON.stringify(ev, null, 2);
            if (obsDetailModal) obsDetailModal.classList.remove("hidden");
          });
          tdActions.appendChild(btnInspect);
          tr.appendChild(tdActions);

          obsTelemetryBody.appendChild(tr);
        });
      }
    }

    if (diagRes && diagRes.ok && diagRes.payload && obsDiagnosticsBody) {
      var dReport = diagRes.payload;
      var dSummary = dReport.summary || {};
      if (diagBadgeCount) {
        diagBadgeCount.textContent = (dSummary.totalHints || 0) + " hints";
        diagBadgeCount.style.background = (dSummary.totalHints || 0) > 0 ? "#fef3c7" : "#e0e7ff";
        diagBadgeCount.style.color = (dSummary.totalHints || 0) > 0 ? "#92400e" : "#3730a3";
      }

      obsDiagnosticsBody.textContent = "";
      var hints = dReport.hints || [];
      if (hints.length === 0) {
        var emptyD = document.createElement("tr");
        var emptyDCell = document.createElement("td");
        emptyDCell.colSpan = 5;
        emptyDCell.className = "empty-state";
        emptyDCell.textContent = "No optimization hints detected. All tools operating within nominal parameters.";
        emptyD.appendChild(emptyDCell);
        obsDiagnosticsBody.appendChild(emptyD);
      } else {
        hints.forEach(function (h) {
          var tr = document.createElement("tr");

          var tdSev = document.createElement("td");
          var sBadge = document.createElement("span");
          var sColor = h.severity === "critical" ? "#dc2626" : h.severity === "warning" ? "#d97706" : "#2563eb";
          sBadge.className = "badge";
          sBadge.style.background = sColor + "20";
          sBadge.style.color = sColor;
          sBadge.style.fontWeight = "600";
          sBadge.textContent = h.severity ? h.severity.toUpperCase() : "INFO";
          tdSev.appendChild(sBadge);
          tr.appendChild(tdSev);

          var tdCat = document.createElement("td");
          tdCat.textContent = h.category ? h.category.replace(/_/g, " ") : "-";
          tr.appendChild(tdCat);

          var tdTool = document.createElement("td");
          tdTool.className = "tool-name";
          tdTool.textContent = h.toolName || "-";
          tr.appendChild(tdTool);

          var tdFinding = document.createElement("td");
          tdFinding.textContent = h.title || "-";
          tr.appendChild(tdFinding);

          var tdRec = document.createElement("td");
          tdRec.textContent = h.message || "-";
          tr.appendChild(tdRec);

          obsDiagnosticsBody.appendChild(tr);
        });
      }
    }
  }

  if (obsRefreshBtn) {
    obsRefreshBtn.addEventListener("click", action(loadObservabilityMetrics));
  }
  if (obsTimeWindow) {
    obsTimeWindow.addEventListener("change", action(loadObservabilityMetrics));
  }
  if (obsToolFilter) {
    obsToolFilter.addEventListener("change", action(loadObservabilityMetrics));
  }
  if (obsStatusFilter) {
    obsStatusFilter.addEventListener("change", action(loadObservabilityMetrics));
  }
  if (obsAutoRefresh) {
    obsAutoRefresh.addEventListener("change", function () {
      if (obsTimer) {
        clearInterval(obsTimer);
        obsTimer = null;
      }
      var ms = Number(obsAutoRefresh.value || 0);
      if (ms > 0) {
        obsTimer = setInterval(function () {
          loadObservabilityMetrics().catch(function () {});
        }, ms);
      }
    });
  }
  if (obsModalClose && obsDetailModal) {
    obsModalClose.addEventListener("click", function () {
      obsDetailModal.classList.add("hidden");
    });
    obsDetailModal.addEventListener("click", function (e) {
      if (e.target === obsDetailModal) obsDetailModal.classList.add("hidden");
    });
  }

  // 6. Client Export Snippets
  var exportTransport = document.getElementById("export-transport");
  var exportServerName = document.getElementById("export-server-name");
  var loadSnippetsBtn = document.getElementById("load-snippets");
  var tabClaude = document.getElementById("tab-claude");
  var tabCursor = document.getElementById("tab-cursor");
  var tabCode = document.getElementById("tab-code");
  var snippetFilename = document.getElementById("snippet-filename");
  var snippetContent = document.getElementById("snippet-content");
  var copySnippetBtn = document.getElementById("copy-snippet");
  var envContainer = document.getElementById("env-instructions-container");
  var envContent = document.getElementById("env-instructions-content");

  var currentSnippets = null;
  var activeClientTab = "claude-desktop";

  function updateSnippetDisplay() {
    if (!currentSnippets || !currentSnippets.snippets) return;
    if (activeClientTab === "claude-desktop") {
      var d = currentSnippets.snippets.claudeDesktop;
      if (snippetFilename) snippetFilename.textContent = d.filename || "claude_desktop_config.json";
      if (snippetContent) snippetContent.textContent = d.snippet;
    } else if (activeClientTab === "cursor") {
      var c = currentSnippets.snippets.cursor;
      if (snippetFilename) snippetFilename.textContent = c.filename || ".cursor/mcp.json";
      if (snippetContent) snippetContent.textContent = c.snippet;
    } else if (activeClientTab === "claude-code") {
      var k = currentSnippets.snippets.claudeCode;
      if (snippetFilename) snippetFilename.textContent = "Claude Code CLI";
      if (snippetContent) snippetContent.textContent = k.snippet;
    }

    if (envContainer && envContent) {
      if (currentSnippets.envInstructions && currentSnippets.envInstructions.length > 0) {
        var lines = currentSnippets.envInstructions
          .map(function (inst) {
            return (
              "# " +
              inst.description +
              "\\n" +
              inst.bashExport +
              "\\n# PowerShell:\\n" +
              inst.powershellExport
            );
          })
          .join("\\n\\n");
        envContent.textContent = lines;
        envContainer.classList.remove("hidden");
      } else {
        envContainer.classList.add("hidden");
      }
    }
  }

  function setActiveTab(tab) {
    activeClientTab = tab;
    if (tabClaude) {
      tabClaude.classList.toggle("active", tab === "claude-desktop");
      tabClaude.setAttribute("aria-selected", tab === "claude-desktop" ? "true" : "false");
    }
    if (tabCursor) {
      tabCursor.classList.toggle("active", tab === "cursor");
      tabCursor.setAttribute("aria-selected", tab === "cursor" ? "true" : "false");
    }
    if (tabCode) {
      tabCode.classList.toggle("active", tab === "claude-code");
      tabCode.setAttribute("aria-selected", tab === "claude-code" ? "true" : "false");
    }
    updateSnippetDisplay();
  }

  async function loadClientSnippets() {
    try {
      var transport = exportTransport ? exportTransport.value : "stdio";
      var name = exportServerName && exportServerName.value ? exportServerName.value.trim() : "";
      var endpoint;
      var picked;
      try {
        picked = selectedContract();
      } catch (ignored) {}

      if (picked) {
        endpoint =
          "/api/v1/tenants/" +
          encodeURIComponent(picked.tenantId) +
          "/contracts/" +
          encodeURIComponent(picked.contractName) +
          "/snippets?transport=" +
          encodeURIComponent(transport) +
          (name ? "&name=" + encodeURIComponent(name) : "");
      } else {
        endpoint =
          "/api/v1/export/snippets?transport=" +
          encodeURIComponent(transport) +
          (name ? "&name=" + encodeURIComponent(name) : "");
      }
      var res = await request("GET", endpoint);
      if (res.ok && res.payload) {
        currentSnippets = res.payload;
        if (exportServerName && !exportServerName.value && res.payload.serverName) {
          exportServerName.value = res.payload.serverName;
        }
        updateSnippetDisplay();
      } else if (snippetContent) {
        snippetContent.textContent = "Failed to load snippets (HTTP " + res.status + ")";
      }
    } catch (err) {
      if (snippetContent) {
        snippetContent.textContent = "Failed to load snippets: " + (err.message || String(err));
      }
    }
  }

  if (tabClaude) {
    tabClaude.addEventListener("click", function () {
      setActiveTab("claude-desktop");
    });
  }
  if (tabCursor) {
    tabCursor.addEventListener("click", function () {
      setActiveTab("cursor");
    });
  }
  if (tabCode) {
    tabCode.addEventListener("click", function () {
      setActiveTab("claude-code");
    });
  }
  if (loadSnippetsBtn) {
    loadSnippetsBtn.addEventListener("click", action(loadClientSnippets));
  }
  if (exportTransport) {
    exportTransport.addEventListener("change", action(loadClientSnippets));
  }
  if (exportServerName) {
    exportServerName.addEventListener("change", action(loadClientSnippets));
  }

  if (copySnippetBtn) {
    copySnippetBtn.addEventListener("click", function () {
      if (snippetContent && snippetContent.textContent) {
        navigator.clipboard.writeText(snippetContent.textContent).then(function () {
          var prev = copySnippetBtn.textContent;
          copySnippetBtn.textContent = "Copied!";
          setTimeout(function () {
            copySnippetBtn.textContent = prev;
          }, 1500);
        }).catch(function () {});
      }
    });
  }

  // ---- HITL Proposals Review & Approval ----
  var proposalsList = document.getElementById("proposals-list");
  var proposalBadge = document.getElementById("proposal-badge-count");
  var proposalDiffModal = document.getElementById("proposal-diff-modal");
  var proposalModalContent = document.getElementById("proposal-modal-content");
  var proposalModalTitle = document.getElementById("proposal-modal-title");
  var proposalModalClose = document.getElementById("proposal-modal-close");
  var loadProposalsBtn = document.getElementById("load-proposals");

  if (proposalModalClose && proposalDiffModal) {
    proposalModalClose.addEventListener("click", function () {
      proposalDiffModal.classList.add("hidden");
    });
  }

  async function loadProposals() {
    if (!proposalsList) return;
    var picked;
    try {
      picked = selectedContract();
    } catch {
      proposalsList.textContent = "";
      var hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "Load a contract to inspect pending proposals.";
      proposalsList.appendChild(hint);
      if (proposalBadge) proposalBadge.textContent = "0 pending";
      return;
    }
    var result = await request("GET", endpoint("proposals"));
    if (!result.ok) {
      if (proposalBadge) proposalBadge.textContent = "0 pending";
      return;
    }
    var proposals = (result.payload && result.payload.proposals) || [];
    if (proposalBadge) {
      proposalBadge.textContent = proposals.length + " pending";
      proposalBadge.style.background = proposals.length > 0 ? "#fef3c7" : "#e0e7ff";
      proposalBadge.style.color = proposals.length > 0 ? "#92400e" : "#3730a3";
    }
    proposalsList.textContent = "";
    if (proposals.length === 0) {
      var emptyMsg = document.createElement("p");
      emptyMsg.className = "hint";
      emptyMsg.textContent = "No pending agent proposals for this contract. All changes are currently up to date.";
      proposalsList.appendChild(emptyMsg);
      return;
    }

    for (var i = 0; i < proposals.length; i += 1) {
      (function (prop) {
        var card = document.createElement("div");
        card.className = "tool-item";
        card.style.display = "flex";
        card.style.flexDirection = "column";
        card.style.gap = "0.5rem";
        card.style.padding = "0.75rem";
        card.style.border = "1px solid var(--border)";
        card.style.borderRadius = "8px";
        card.style.marginBottom = "0.75rem";
        card.style.background = "var(--card)";

        var headerRow = document.createElement("div");
        headerRow.style.display = "flex";
        headerRow.style.justifyContent = "space-between";
        headerRow.style.alignItems = "center";

        var titleSpan = document.createElement("span");
        titleSpan.style.fontWeight = "600";
        titleSpan.textContent = "Proposal " + prop.revisionId;
        headerRow.appendChild(titleSpan);

        var badgeContainer = document.createElement("div");
        badgeContainer.style.display = "flex";
        badgeContainer.style.gap = "0.5rem";

        if (prop.estimatedTokenSavings) {
          var savBadge = document.createElement("span");
          savBadge.style.fontSize = "0.75rem";
          savBadge.style.padding = "0.15rem 0.4rem";
          savBadge.style.borderRadius = "4px";
          savBadge.style.background = "#dcfce7";
          savBadge.style.color = "#166534";
          savBadge.style.fontWeight = "600";
          savBadge.textContent = "~" + prop.estimatedTokenSavings + " tokens/call saved";
          badgeContainer.appendChild(savBadge);
        }

        var propBadge = document.createElement("span");
        propBadge.style.fontSize = "0.75rem";
        propBadge.style.padding = "0.15rem 0.4rem";
        propBadge.style.borderRadius = "4px";
        propBadge.style.background = "#fef3c7";
        propBadge.style.color = "#92400e";
        propBadge.textContent = prop.status;
        badgeContainer.appendChild(propBadge);
        headerRow.appendChild(badgeContainer);
        card.appendChild(headerRow);

        var metaRow = document.createElement("div");
        metaRow.style.fontSize = "0.8rem";
        metaRow.style.color = "var(--muted)";
        metaRow.textContent = "Proposed by: " + (prop.proposedBy || "agent") + " · " + new Date(prop.createdAt).toLocaleString() + " · " + prop.toolCount + " tool(s)";
        card.appendChild(metaRow);

        if (prop.proposalReason) {
          var reasonRow = document.createElement("div");
          reasonRow.style.fontSize = "0.85rem";
          reasonRow.textContent = "Reason: " + prop.proposalReason;
          card.appendChild(reasonRow);
        }

        var actionsRow = document.createElement("div");
        actionsRow.style.display = "flex";
        actionsRow.style.gap = "0.5rem";
        actionsRow.style.marginTop = "0.25rem";

        var diffBtn = document.createElement("button");
        diffBtn.type = "button";
        diffBtn.className = "secondary";
        diffBtn.textContent = "Review Diff";
        diffBtn.addEventListener("click", async function () {
          var diffRes = await request("GET", endpoint("proposals/" + encodeURIComponent(prop.revisionId)));
          if (!diffRes.ok) {
            alert("Failed to load diff: HTTP " + diffRes.status);
            return;
          }
          if (proposalModalTitle) {
            proposalModalTitle.textContent = "Proposal Review: " + prop.revisionId;
          }
          if (proposalModalContent) {
            proposalModalContent.textContent = JSON.stringify(diffRes.payload, null, 2);
          }
          if (proposalDiffModal) {
            proposalDiffModal.classList.remove("hidden");
          }
        });
        actionsRow.appendChild(diffBtn);

        var approveBtn = document.createElement("button");
        approveBtn.type = "button";
        approveBtn.className = "primary";
        approveBtn.textContent = "Approve & Publish";
        approveBtn.addEventListener("click", async function () {
          var confirmed = window.confirm(
            "Approve proposal " + prop.revisionId + " and publish atomically to active gateway runtime?"
          );
          if (!confirmed) return;
          var res = await request("POST", endpoint("proposals/" + encodeURIComponent(prop.revisionId) + "/approve"), {});
          if (!res.ok) {
            alert("Approval failed: HTTP " + res.status + " · " + JSON.stringify(res.payload));
            return;
          }
          setStatus("Proposal " + prop.revisionId + " approved & published!", "ok");
          await loadTools();
          await loadProposals();
        });
        actionsRow.appendChild(approveBtn);

        var rejectBtn = document.createElement("button");
        rejectBtn.type = "button";
        rejectBtn.className = "danger";
        rejectBtn.style.color = "var(--danger)";
        rejectBtn.textContent = "Reject";
        rejectBtn.addEventListener("click", async function () {
          var reason = window.prompt("Optional rejection reason for proposal " + prop.revisionId + ":");
          if (reason === null) return;
          var res = await request("POST", endpoint("proposals/" + encodeURIComponent(prop.revisionId) + "/reject"), {
            reason: reason || "Rejected by operator in Web Studio"
          });
          if (!res.ok) {
            alert("Rejection failed: HTTP " + res.status);
            return;
          }
          setStatus("Proposal " + prop.revisionId + " rejected.", "ok");
          await loadProposals();
        });
        actionsRow.appendChild(rejectBtn);

        card.appendChild(actionsRow);
        proposalsList.appendChild(card);
      })(proposals[i]);
    }
  }

  if (loadProposalsBtn) {
    loadProposalsBtn.addEventListener("click", action(loadProposals));
  }

  if (bundleLoadSourcesBtn) bundleLoadSourcesBtn.addEventListener("click", action(loadBundleSources));
  if (bundleLoadListBtn) bundleLoadListBtn.addEventListener("click", action(loadBundles));
  if (bundlePublishBtn) bundlePublishBtn.addEventListener("click", action(publishBundle));
  if (bundleSpecIntakeBtn) bundleSpecIntakeBtn.addEventListener("click", action(ingestSpec));
  if (bundleMaxToolsInput) bundleMaxToolsInput.addEventListener("input", refreshBundlePreview);
  if (bundleInventorySearch) bundleInventorySearch.addEventListener("input", renderBundleInventory);
  if (bundleSpecFileInput) {
    bundleSpecFileInput.addEventListener("change", function () {
      var file = bundleSpecFileInput.files && bundleSpecFileInput.files[0];
      if (!file) return;
      if (bundleSpecContent) {
        var reader = new FileReader();
        reader.onload = function () {
          if (bundleSpecContent && !bundleSpecFileInput.files.length) bundleSpecContent.value = String(reader.result || "");
        };
        reader.readAsText(file);
      }
      if (!bundleSpecContractInput || !bundleSpecContractInput.value.trim()) {
        var base = file.name.replace(/\\.(ya?ml|json)$/i, "");
        if (bundleSpecContractInput && /^[A-Za-z0-9_-]{1,64}$/.test(base)) bundleSpecContractInput.value = base;
      }
    });
  }
  if (bundleSpecContent) {
    bundleSpecContent.addEventListener("dragover", function (event) { event.preventDefault(); });
    bundleSpecContent.addEventListener("drop", function (event) {
      event.preventDefault();
      var file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (!file) return;
      if (bundleSpecFileInput) {
        try {
          var dt = new DataTransfer();
          dt.items.add(file);
          bundleSpecFileInput.files = dt.files;
        } catch (ignored) {}
      }
      var reader = new FileReader();
      reader.onload = function () { bundleSpecContent.value = String(reader.result || ""); };
      reader.readAsText(file);
    });
  }

  renderBundleComposer();

  async function checkStudioStatus() {
    try {
      var res = await fetch("/api/v1/status", { cache: "no-store" });
      if (res.ok) {
        var data = await res.json();
        var el = document.getElementById("studio-status");
        if (el && data && data.storage) {
          el.textContent = "Studio ready (" + (data.storage.driver || "memory") + " storage)";
          el.className = "status ok";
        }
      }
    } catch (ignored) {}
  }
  checkStudioStatus();
})();

`;
