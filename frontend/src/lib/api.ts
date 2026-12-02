// API client for DeployMind services
import axios, { AxiosError } from 'axios'

const trimSlash = (url: string) => url.replace(/\/+$/, '')

export const API_URLS = {
  gateway: trimSlash(import.meta.env.VITE_GATEWAY_API_URL || '/api/gateway'),
  task: trimSlash(import.meta.env.VITE_TASK_API_URL || '/api/task'),
  worker: trimSlash(import.meta.env.VITE_WORKER_API_URL || '/api/worker'),
}

const gatewayClient = axios.create({
  baseURL: API_URLS.gateway,
  timeout: 60000,
  withCredentials: true,
})

const taskClient = axios.create({
  baseURL: API_URLS.task,
  timeout: 10000,
})

const workerClient = axios.create({
  baseURL: API_URLS.worker,
  timeout: 10000,
})

// ─── Types matching actual backend models ──────────────────────────────────
export interface Task {
  id: string
  task_id: string
  title: string
  status: 'pending' | 'completed'
  payload: Record<string, unknown>
}

export interface TaskCreate {
  title?: string
  payload?: Record<string, unknown>
}

export interface ServiceHealth {
  status: string
  version?: string
  track?: string
}

export interface ServiceStatus {
  name: string
  port: number
  url: string
  healthy: boolean
  message?: string
  latency?: number
}

export interface ChangedFile {
  file_path: string
  affected_service: string
  change_type: string
  added_lines: number
  deleted_lines: number
}

export interface RiskFactor {
  name: string
  points: number
  description: string
}

export interface BlastRadiusResult {
  changed_service: string | string[]
  directly_affected_services: string[]
  indirectly_affected_services: string[]
  dependency_chains: string[]
  total_affected_service_count: number
}

export interface DependencyEdge {
  caller: string
  target: string
  type: string
  details?: string
  source_file?: string
}

export interface DependencyGraphResult {
  services: string[]
  dependencies: DependencyEdge[]
  graph: Record<string, string[]>
}

export interface RolloutPolicy {
  strategy: 'direct' | 'canary' | 'strict_canary' | 'blocked'
  initial_canary_weight: number
  steps: number[]
  step_interval_seconds: number
  max_error_rate_pct: number
  max_latency_ms: number
  requires_monitoring: boolean
  mandatory_load_tests?: boolean
}

export interface CanaryExecutionInfo {
  mode: string
  canary_configured?: boolean
  traffic_splitting_active: boolean
  canary_state?: string
  canary_weight?: number
  aws_provisioning_active?: boolean
  note: string
}

export interface LanguageStat {
  name: string
  file_count: number
}

export interface ProjectServiceInfo {
  name: string
  path: string
  image?: string | null
  ports: string[]
  depends_on: string[]
  source: string
}

export interface ProjectManifestInfo {
  path: string
  ecosystem: string
  dependency_count: number
  sample_dependencies: string[]
  unpinned_dependencies: string[]
}

export interface ProjectDockerfileInfo {
  path: string
  base_images: string[]
  exposed_ports: number[]
  has_non_root_user: boolean
  has_healthcheck: boolean
  entrypoint_hint?: string | null
}

export interface StaticRiskFinding {
  severity: 'critical' | 'high' | 'medium' | 'low'
  category: string
  file: string
  line: number
  title: string
  description: string
}

export interface ProjectExplanation {
  title: string
  detail: string
}

export interface ProjectOverview {
  source_type: string
  project_name: string
  baseline_mode: string
  baseline_explanation: string
  archive_metadata?: Record<string, unknown> | null
  github_metadata?: Record<string, unknown> | null
  explanations: ProjectExplanation[]
  languages: LanguageStat[]
  frameworks: string[]
  services: ProjectServiceInfo[]
  manifests: ProjectManifestInfo[]
  dockerfiles: ProjectDockerfileInfo[]
  compose_config?: { path: string; service_count?: number; parse_error?: string } | null
  important_configs: string[]
  risky_patterns: StaticRiskFinding[]
  critical_services: string[]
  infrastructure_dependencies: string[]
  directory_summary: Record<string, number>
}

export interface ProjectInspectResponse {
  archive_name: string
  archive_format: string
  compressed_bytes: number
  uncompressed_bytes: number
  total_files: number
  ignored_entries_count: number
  stripped_prefix?: string | null
  execution_policy: string
  summary: Omit<ProjectOverview, 'source_type' | 'project_name' | 'baseline_mode' | 'baseline_explanation' | 'explanations'> & {
    dependency_graph?: DependencyGraphResult
  }
  files: Array<{
    path: string
    size_bytes: number
    line_count?: number | null
    is_text: boolean
  }>
}

export interface GitHubUser {
  login: string | null
  name?: string | null
  avatar_url?: string | null
  html_url?: string | null
}

export interface GitHubStatusResponse {
  oauth_configured: boolean
  server_token_configured: boolean
  authenticated: boolean
  auth_method: 'oauth' | 'pat' | null
  user: GitHubUser | null
  expires_at: number | null
}

export interface GitHubRepoItem {
  full_name: string
  name: string
  owner: string
  private: boolean
  default_branch: string
  language?: string | null
  html_url: string
  updated_at?: string
}

export interface GitHubBranchItem {
  name: string
  sha: string
  protected: boolean
}

export interface GitHubPullItem {
  number: number
  title: string
  state: string
  author?: string | null
  head_ref: string
  head_sha: string
  base_ref: string
  base_sha: string
  html_url: string
  updated_at?: string
}

export interface GitHubAnalyzePayload {
  owner: string
  repo: string
  pr_number?: number
  base_branch?: string
  head_branch?: string
}

export interface OperatorAuthStatus {
  token_auth_configured: boolean
  github_operator_configured: boolean
  authenticated: boolean
  subject: string | null
  role: 'viewer' | 'operator' | 'admin' | null
  can_deploy: boolean
  auth_method: 'bearer_token' | 'operator_session' | 'github_session' | null
}

export interface AnalysisReport {
  analysis_id?: string
  changed_files: ChangedFile[]
  affected_services: string[]
  blast_radius: BlastRadiusResult
  risk_score: number
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH'
  risk_factors: RiskFactor[]
  recommended_validations: string[]
  validation_reasoning: string[]
  validation_results: Record<string, string>
  validation_details: Record<string, unknown>
  final_decision: 'SAFE' | 'CANARY' | 'BLOCKED'
  reason: string
  rollout_policy?: RolloutPolicy
  dependency_graph: DependencyGraphResult
  summary: {
    total_changed_files: number
    primary_changed_service: string
    total_affected_services: number
    executed_validations_count: number
    validations_executed_live?: boolean
    total_project_files?: number
  }
  canary_execution?: CanaryExecutionInfo
  analysis_scope?: 'deploymind_cluster' | 'external_project'
  validation_mode?: 'live_runtime' | 'dry_run' | 'static_inspection'
  project_overview?: ProjectOverview
}

export interface AnalyzeRequest {
  diff_text: string
  execute_validations?: boolean
}

export type CanaryLifecycleState = 'IDLE' | 'IN_PROGRESS' | 'PROMOTED' | 'ROLLED_BACK'

export interface CanaryMetrics {
  stable_requests: number
  stable_errors: number
  stable_avg_latency_ms: number
  canary_requests: number
  canary_errors: number
  canary_error_rate_pct: number
  canary_avg_latency_ms: number
}

export interface CanaryEvent {
  timestamp: string
  event: string
  canary_weight: number
  detail: string
}

export interface CanaryRolloutRecord {
  rollout_id: string
  started_at: string
  completed_at: string | null
  status: CanaryLifecycleState
  stable_version: string
  canary_version: string | null
  risk_score: number | null
  risk_level: string | null
  decision_reason: string
  initial_weight: number
  current_canary_weight: number
  peak_canary_weight: number
  stages: number[]
  current_stage_index: number
  max_error_rate_pct: number
  max_latency_ms: number
  rollback_reason: string | null
  metrics?: CanaryMetrics
  events?: CanaryEvent[]
}

export interface CanaryStatusResponse {
  state: CanaryLifecycleState
  canary_configured: boolean
  traffic_splitting_mode: string
  canary_weight: number
  stable_weight: number
  stable_url: string
  canary_url: string | null
  stable_version: string
  canary_version: string | null
  stable_healthy: boolean | null
  canary_healthy: boolean | null
  stable_health_latency_ms: number | null
  canary_health_latency_ms: number | null
  metrics: CanaryMetrics
  active_rollout: CanaryRolloutRecord | null
  events: CanaryEvent[]
  rollout_history: CanaryRolloutRecord[]
  aws_integration: {
    aws_provisioning_active: boolean
    target_mechanism: string
    blueprint_path: string
  }
}

export interface CanaryDeployPayload {
  initial_weight: number
  steps?: number[]
  step_interval_seconds?: number
  max_error_rate_pct?: number
  max_latency_ms?: number
  auto_progress?: boolean
  risk_score?: number
  risk_level?: string
  decision: string
  decision_reason?: string
  analysis_id?: string
}

export interface CanaryProbeResponse {
  sent: number
  stable_routed: number
  canary_routed: number
  results: Array<{
    track: string
    version: string
    status_code: number
    latency_ms?: number
    error?: string
  }>
  status: CanaryStatusResponse
}

export function extractApiError(err: unknown, fallback = 'Request failed'): string {
  if (axios.isAxiosError(err)) {
    const axErr = err as AxiosError<{ detail?: unknown; message?: string }>
    const status = axErr.response?.status
    const data = axErr.response?.data

    if (!axErr.response) {
      return `Cannot connect to DeployMind backend (${axErr.message || 'network unavailable'}).`
    }

    if (data && typeof data === 'object') {
      const detail = data.detail
      if (typeof detail === 'string') {
        return `HTTP ${status}: ${detail}`
      }
      if (Array.isArray(detail)) {
        const msgs = detail
          .map((item) => (typeof item === 'object' && item && 'msg' in item ? String((item as { msg: unknown }).msg) : JSON.stringify(item)))
          .join('; ')
        if (msgs) return `HTTP ${status}: ${msgs}`
      }
      if (typeof data.message === 'string') {
        return `HTTP ${status}: ${data.message}`
      }
    }

    if (status && status >= 500 && (!data || typeof data === 'string')) {
      return `Backend unavailable or returned HTTP ${status}. Ensure Gateway (:8000), Task Service (:8001), and Worker Service (:8002) are running.`
    }

    return `HTTP ${status ?? 'Error'}: ${axErr.message}`
  }

  if (err instanceof Error) return err.message
  return fallback
}

export interface DiffPreset {
  id: string
  label: string
  hint: string
  diff: string
}

export const DIFF_PRESETS: DiffPreset[] = [
  {
    id: 'low-monitoring',
    label: 'Low Risk (monitoring config)',
    hint: 'Small non-critical file change — evaluates via RiskEngine & live validations',
    diff: `diff --git a/monitoring/prometheus/prometheus.yml b/monitoring/prometheus/prometheus.yml
index 1111111..2222222 100644
--- a/monitoring/prometheus/prometheus.yml
+++ b/monitoring/prometheus/prometheus.yml
@@ -1,4 +1,5 @@
 global:
   scrape_interval: 15s
   evaluation_interval: 15s
+  # verified scrape config`,
  },
  {
    id: 'medium-worker',
    label: 'Medium Risk (worker_service)',
    hint: 'Worker change impacts Task Service (direct) & Gateway (indirect)',
    diff: `diff --git a/app/worker_service/main.py b/app/worker_service/main.py
index 1111111..2222222 100644
--- a/app/worker_service/main.py
+++ b/app/worker_service/main.py
@@ -68,3 +68,6 @@
 @app.post("/process")
 def process_task(task: Dict[str, Any] = Body(default_factory=dict)):
     task["status"] = "completed"
+    # trace worker execution
     return task`,
  },
  {
    id: 'medium-gateway',
    label: 'Critical Hub (gateway)',
    hint: 'Gateway is classified as CRITICAL_SERVICE by RiskEngine',
    diff: `diff --git a/app/gateway/main.py b/app/gateway/main.py
index 1111111..2222222 100644
--- a/app/gateway/main.py
+++ b/app/gateway/main.py
@@ -1,3 +1,5 @@
+import logging
+logger = logging.getLogger("gateway")`,
  },
  {
    id: 'high-multi',
    label: 'High Risk (multi-file + load test)',
    hint: 'High churn across services — triggers load_tests and strict 5% canary',
    diff: `diff --git a/app/worker_service/main.py b/app/worker_service/main.py
index 1111111..2222222 100644
--- a/app/worker_service/main.py
+++ b/app/worker_service/main.py
@@ -1,5 +1,25 @@
${Array.from({ length: 24 }, (_, i) => `+worker_line_${i + 1} = True`).join('\n')}
diff --git a/app/task_service/main.py b/app/task_service/main.py
index 3333333..4444444 100644
--- a/app/task_service/main.py
+++ b/app/task_service/main.py
@@ -1,4 +1,12 @@
${Array.from({ length: 12 }, (_, i) => `-old_task_line_${i + 1} = False`).join('\n')}
diff --git a/docker-compose.yml b/docker-compose.yml
deleted file mode 100644
--- a/docker-compose.yml
+++ /dev/null
@@ -1,5 +0,0 @@
-version: '3.8'`,
  },
  {
    id: 'invalid',
    label: 'Invalid Diff (422 error test)',
    hint: 'Malformed text without diff headers to test backend HTTP 422 handling',
    diff: 'this is not a valid git diff payload',
  },
]

// ─── Gateway API ───────────────────────────────────────────────────────────
export const gatewayApi = {
  health: () => gatewayClient.get<ServiceHealth>('/health'),
  authStatus: () => gatewayClient.get<OperatorAuthStatus>('/auth/status'),
  authLogin: (token: string) => gatewayClient.post<OperatorAuthStatus>('/auth/login', { token }),
  authLogout: () => gatewayClient.post<OperatorAuthStatus>('/auth/logout'),
  analyze: (payload: AnalyzeRequest) => gatewayClient.post<AnalysisReport>('/analyze', payload),
  architecture: () => gatewayClient.get<DependencyGraphResult>('/analyze/architecture'),
  createTask: (task: TaskCreate) => gatewayClient.post<Task>('/tasks', task),
  listTasks: () => gatewayClient.get<Task[]>('/tasks'),
  processTask: (taskId: string) => gatewayClient.post(`/tasks/${taskId}/process`),
  canaryStatus: () => gatewayClient.get<CanaryStatusResponse>('/canary/status'),
  canaryDeploy: (payload: CanaryDeployPayload) => gatewayClient.post<CanaryStatusResponse>('/canary/deploy', payload),
  canaryPromote: () => gatewayClient.post<CanaryStatusResponse>('/canary/promote'),
  canaryRollback: (reason?: string) =>
    gatewayClient.post<CanaryStatusResponse>('/canary/rollback', null, { params: reason ? { reason } : {} }),
  canaryReset: () => gatewayClient.post<CanaryStatusResponse>('/canary/reset'),
  canaryProbe: (count = 10) => gatewayClient.post<CanaryProbeResponse>('/canary/probe', { count }),
  canaryFault: (unhealthy: boolean) =>
    gatewayClient.post('/canary/fault', { unhealthy, error_rate: unhealthy ? 1.0 : 0.0, latency_ms: 0 }),

  // ─── Project ZIP Ingestion & Static Analysis ─────────────────────────────
  inspectProjectArchive: (file: File) => {
    const fd = new FormData()
    fd.append('archive', file)
    return gatewayClient.post<ProjectInspectResponse>('/projects/inspect', fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  },
  analyzeProjectArchive: (formData: FormData) =>
    gatewayClient.post<AnalysisReport>('/projects/analyze-archive', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),

  // ─── Secure Backend GitHub Integration ───────────────────────────────────
  githubStatus: () => gatewayClient.get<GitHubStatusResponse>('/github/status'),
  githubOAuthLoginUrl: () => `${API_URLS.gateway}/github/oauth/login`,
  githubConnectToken: (token: string) =>
    gatewayClient.post<GitHubStatusResponse>('/github/session/connect', { token }),
  githubDisconnect: () => gatewayClient.post<GitHubStatusResponse>('/github/session/disconnect'),
  githubRepos: (owner?: string) =>
    gatewayClient.get<{ repos: GitHubRepoItem[] }>('/github/repos', { params: owner ? { owner } : {} }),
  githubBranches: (owner: string, repo: string) =>
    gatewayClient.get<{ repo: GitHubRepoItem; branches: GitHubBranchItem[] }>(`/github/repos/${owner}/${repo}/branches`),
  githubPulls: (owner: string, repo: string, state = 'all') =>
    gatewayClient.get<{ pulls: GitHubPullItem[] }>(`/github/repos/${owner}/${repo}/pulls`, { params: { state } }),
  githubCompare: (owner: string, repo: string, base: string, head: string) =>
    gatewayClient.get(`/github/repos/${owner}/${repo}/compare`, { params: { base, head } }),
  githubAnalyze: (payload: GitHubAnalyzePayload) =>
    gatewayClient.post<AnalysisReport>('/github/analyze', payload),
}

// ─── Task Service (direct) ─────────────────────────────────────────────────
export const taskApi = {
  health: () => taskClient.get<ServiceHealth>('/health'),
  listTasks: () => taskClient.get<Task[]>('/tasks'),
  createTask: (task: TaskCreate) => taskClient.post<Task>('/tasks', task),
  processTask: (taskId: string) => taskClient.post(`/tasks/${taskId}/process`),
}

// ─── Worker Service (direct) ───────────────────────────────────────────────
export const workerApi = {
  health: () => workerClient.get<ServiceHealth>('/health'),
}

// ─── Check all three services ──────────────────────────────────────────────
export async function checkAllServices(): Promise<ServiceStatus[]> {
  const services = [
    { name: 'Gateway', port: 8000, url: API_URLS.gateway },
    { name: 'Task Service', port: 8001, url: API_URLS.task },
    { name: 'Worker Service', port: 8002, url: API_URLS.worker },
  ]

  const results = await Promise.allSettled(
    services.map(async (s) => {
      const start = Date.now()
      try {
        const res = await axios.get<ServiceHealth>(`${s.url}/health`, { timeout: 12000 })
        const isHealthy = res.data?.status === 'healthy'
        return {
          ...s,
          healthy: isHealthy,
          message: res.data?.status ?? 'unexpected response',
          latency: Date.now() - start,
        }
      } catch {
        return {
          ...s,
          healthy: false,
          message: 'unreachable',
          latency: Date.now() - start,
        }
      }
    })
  )

  return results.map((r) =>
    r.status === 'fulfilled'
      ? r.value
      : {
          name: 'unknown',
          port: 0,
          url: '',
          healthy: false,
          message: 'error',
        }
  )
}
