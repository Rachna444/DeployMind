/**
 * ValidationSection.tsx — Live pre-deployment validation checks
 *
 * Displays only genuine recommended validations, execution statuses,
 * timings, and agent reasoning returned by Gateway POST /analyze.
 */
import { useRef } from 'react'
import { motion, useInView } from 'framer-motion'
import { CheckCircle2, Activity, Gauge, Server, XCircle, Clock, GitBranch, Loader2, AlertCircle } from 'lucide-react'
import type { AnalysisReport } from '../lib/api'

const VALIDATION_META: Record<string, { label: string; description: string; Icon: React.ElementType; color: string; bg: string }> = {
  health_checks: {
    label: 'Health Checks',
    description: 'Verifies gateway, task_service, and worker_service respond with status: healthy.',
    Icon: Server,
    color: 'var(--violet)',
    bg: 'var(--violet-lt)',
  },
  api_tests: {
    label: 'API Contract Tests',
    description: 'Executes live POST /tasks, GET /tasks, and POST /tasks/{id}/process through Gateway.',
    Icon: Activity,
    color: 'var(--blue)',
    bg: 'var(--blue-lt)',
  },
  dependency_validation: {
    label: 'Dependency Validation',
    description: 'Confirms upstream and downstream service dependencies are reachable and healthy.',
    Icon: GitBranch,
    color: 'var(--green)',
    bg: 'var(--green-lt)',
  },
  load_tests: {
    label: 'Load Tests',
    description: 'Runs concurrent POST /tasks requests when risk level reaches HIGH or wide blast radius.',
    Icon: Gauge,
    color: 'var(--amber)',
    bg: 'var(--amber-lt)',
  },
  archive_security_audit: {
    label: 'Archive Isolation & Security',
    description: 'Verifies archive format, path traversal protection, symlink/binary blocking, and size limits with zero code execution.',
    Icon: Server,
    color: 'var(--green)',
    bg: 'var(--green-lt)',
  },
  manifest_and_config_audit: {
    label: 'Manifest & Config Audit',
    description: 'Inspects dependency manifests, Dockerfiles, and Compose topology statically without running package installs.',
    Icon: GitBranch,
    color: 'var(--blue)',
    bg: 'var(--blue-lt)',
  },
  static_security_scan: {
    label: 'Static Security Scan',
    description: 'Scans source AST and configuration files for secrets, unsafe eval/shell patterns, syntax errors, and privileged containers.',
    Icon: Activity,
    color: 'var(--violet)',
    bg: 'var(--violet-lt)',
  },
  architecture_boundary_check: {
    label: 'Architecture Boundary Check',
    description: 'Validates static service graph & blast radius boundaries (runtime tests require deploying to staging).',
    Icon: GitBranch,
    color: 'var(--amber)',
    bg: 'var(--amber-lt)',
  },
}

function formatDetail(name: string, detail: unknown): string {
  if (!detail || typeof detail !== 'object') return name
  const d = detail as Record<string, unknown>

  if (d.status === 'NOT_EXECUTED' || d.mode === 'dry_run') {
    return typeof d.reason === 'string'
      ? d.reason
      : 'Not executed (live validation execution was disabled in dry-run mode)'
  }

  if (Array.isArray(d.results)) {
    const items = d.results as Array<{ service_name?: string; status?: string; response_time_ms?: number; error_message?: string }>
    return items
      .map((r) =>
        `${r.service_name}: ${r.status}${r.response_time_ms != null ? ` (${r.response_time_ms.toFixed(1)}ms)` : ''}${r.error_message ? ` — ${r.error_message}` : ''}`
      )
      .join(' | ')
  }

  if (Array.isArray(d.tests)) {
    const tests = d.tests as Array<{ test_name?: string; status?: string; error_message?: string }>
    return tests
      .map((t) => `${t.test_name}: ${t.status}${t.error_message ? ` (${t.error_message})` : ''}`)
      .join(' | ')
  }

  if ('success_rate' in d) {
    return `Success rate: ${d.success_rate}% (${d.successful_requests}/${d.total_requests}) · Avg latency: ${Number(d.average_response_time_ms ?? 0).toFixed(1)}ms`
  }

  if ('manifests_found' in d) {
    return `${d.manifests_found} manifest(s) · ${d.dockerfiles_found} Dockerfile(s) · Compose: ${d.compose_present ? 'Yes' : 'No'} · Unpinned deps: ${d.unpinned_count ?? 0}`
  }

  if ('critical_or_blocking_count' in d) {
    return `Blocking issues: ${d.critical_or_blocking_count} · Total static findings: ${d.total_findings}`
  }

  if ('services_count' in d && 'edges_count' in d) {
    return `${d.services_count} service unit(s) · ${d.edges_count} dependency edge(s) mapped · Live HTTP tests not executed`
  }

  if (typeof d.execution === 'string' && d.details && typeof d.details === 'object') {
    const det = d.details as Record<string, unknown>
    return `${det.archive_name ?? 'archive'} (${det.archive_format ?? 'zip'}) · ${det.total_files ?? 0} files isolated (${d.execution})`
  }

  if (typeof d.error === 'string') return d.error
  return JSON.stringify(d)
}

interface ValidationSectionProps {
  analysis: AnalysisReport | null
  loading: boolean
  error: string | null
}

export default function ValidationSection({ analysis, loading, error }: ValidationSectionProps) {
  const ref = useRef<HTMLElement>(null)
  const inView = useInView(ref, { once: true, amount: 0.05 })

  const items = analysis
    ? analysis.recommended_validations.map((valName) => {
        const meta = VALIDATION_META[valName] ?? {
          label: valName,
          description: 'Pipeline validation step.',
          Icon: CheckCircle2,
          color: 'var(--violet)',
          bg: 'var(--violet-lt)',
        }
        const rawStatus = String(analysis.validation_results[valName] ?? 'PENDING').toUpperCase()
        const isPass = rawStatus === 'PASS' || rawStatus === 'PASSED'
        const isFail = rawStatus === 'FAIL' || rawStatus === 'FAILED'
        const isNotExecuted = rawStatus === 'NOT_EXECUTED' || rawStatus === 'SKIPPED'
        const detailObj = analysis.validation_details?.[valName] as Record<string, unknown> | undefined
        const checkType = detailObj?.check_type === 'static' ? 'STATIC' : detailObj?.check_type === 'runtime' ? 'RUNTIME' : null
        const statusCfg = isPass
          ? { label: 'PASS', color: 'var(--green)', bg: 'var(--green-lt)', Icon: CheckCircle2 }
          : isFail
          ? { label: 'FAIL', color: 'var(--red)', bg: 'var(--red-lt)', Icon: XCircle }
          : isNotExecuted
          ? { label: 'NOT EXECUTED', color: 'var(--amber)', bg: 'var(--amber-lt)', Icon: Clock }
          : { label: rawStatus, color: 'var(--amber)', bg: 'var(--amber-lt)', Icon: Clock }

        const reasoning = analysis.validation_reasoning.find((r) => r.startsWith(valName))
        const detailStr = formatDetail(valName, detailObj)

        return { key: valName, meta, statusCfg, reasoning, detailStr, isPass, isFail, checkType }
      })
    : []

  const passedCount = items.filter((i) => i.isPass).length
  const failedCount = items.filter((i) => i.isFail).length

  return (
    <section ref={ref} style={{ padding: '120px 8%', background: 'var(--ivory)' }}>
      <div style={{ maxWidth: 1200, margin: '0 auto' }}>

        {/* Header */}
        <div style={{ maxWidth: 580, marginBottom: 48 }}>
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={inView ? { opacity: 1, y: 0 } : {}}
            style={{ marginBottom: 18 }}
          >
            <span className="badge" style={{ background: 'var(--blue-lt)', color: 'var(--blue)', border: '1px solid var(--powder)' }}>
              <CheckCircle2 size={9} />
              {analysis?.validation_mode === 'static_inspection'
                ? 'Static Audit · Code Never Executed'
                : 'Validation Agent · Live Execution'}
            </span>
          </motion.div>

          <motion.h2
            className="text-heading"
            initial={{ opacity: 0, y: 22 }}
            animate={inView ? { opacity: 1, y: 0 } : {}}
            transition={{ delay: 0.1 }}
            style={{ color: 'var(--ink)', marginBottom: 18 }}
          >
            Automated validation<br />
            <span style={{ background: 'linear-gradient(135deg, var(--blue) 0%, var(--violet) 100%)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
              before every deploy.
            </span>
          </motion.h2>

          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={inView ? { opacity: 1, y: 0 } : {}}
            transition={{ delay: 0.18 }}
            style={{ fontSize: 16, color: 'var(--ink-3)', lineHeight: 1.75 }}
          >
            ValidationAgent selects checks dynamically from the computed risk level and blast radius, then executes them against the live microservices.
          </motion.p>
        </div>

        {/* Summary strip */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 24, marginBottom: 40,
          padding: '16px 24px', borderRadius: 16,
          background: 'white', border: '1px solid var(--border)',
          width: 'fit-content',
        }}>
          {[
            { label: 'Recommended', value: analysis ? String(items.length) : '—' },
            { label: 'Passed', value: analysis ? String(passedCount) : '—', color: 'var(--green)' },
            { label: 'Failed', value: analysis ? String(failedCount) : '—', color: 'var(--red)' },
            {
              label: 'Mode',
              value: analysis
                ? analysis.validation_mode === 'static_inspection'
                  ? 'Static Audit (No Exec)'
                  : analysis.summary.validations_executed_live
                  ? 'Live Runtime'
                  : 'Dry Run'
                : 'Idle',
              color: 'var(--violet)',
            },
          ].map((s, i) => (
            <div key={s.label} style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
              {i > 0 && <div style={{ width: 1, height: 32, background: 'var(--border)' }} />}
              <div>
                <div style={{ fontSize: 22, fontWeight: 800, color: s.color ?? 'var(--ink)', letterSpacing: '-0.03em' }}>
                  {s.value}
                </div>
                <div style={{ fontSize: 11, color: 'var(--ink-4)', fontWeight: 500, marginTop: 2 }}>{s.label}</div>
              </div>
            </div>
          ))}
        </div>

        {/* States */}
        {loading && (
          <div className="card" style={{ padding: '40px', display: 'flex', alignItems: 'center', gap: 12, color: 'var(--ink-3)' }}>
            <Loader2 size={20} className="animate-spin" style={{ color: 'var(--violet)' }} />
            <span>Running live health checks, API integration tests, and load tests…</span>
          </div>
        )}

        {!loading && error && (
          <div
            role="alert"
            style={{
              padding: '24px 28px',
              borderRadius: 20,
              background: 'var(--red-lt)',
              border: '1px solid #fca5a5',
              color: 'var(--red)',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              fontSize: 14,
            }}
          >
            <AlertCircle size={18} />
            <span>Validations did not execute because the analysis request failed: {error}</span>
          </div>
        )}

        {!loading && !error && !analysis && (
          <div className="card" style={{ padding: '36px', color: 'var(--ink-3)', fontSize: 15 }}>
            No validation results yet. Run a deployment analysis in the Risk section above to see real ValidationAgent selections and execution outcomes.
          </div>
        )}

        {!loading && analysis && (
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: 24,
          }}>
            {items.map((item, idx) => {
              const { Icon, label, description, color, bg } = item.meta
              const StatusIcon = item.statusCfg.Icon
              return (
                <motion.div
                  key={item.key}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: idx * 0.08, duration: 0.45 }}
                  style={{
                    background: 'white',
                    border: `1px solid ${item.isFail ? '#fca5a5' : 'var(--border)'}`,
                    borderRadius: 20,
                    padding: '28px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                    boxShadow: '0 2px 20px rgba(0,0,0,0.04)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <div style={{ width: 44, height: 44, borderRadius: 14, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <Icon size={20} style={{ color }} />
                      </div>
                      <div>
                        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)' }}>{label}</div>
                        {item.checkType && (
                          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ink-4)', letterSpacing: '0.06em', marginTop: 2 }}>
                            {item.checkType} CHECK
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{
                      display: 'flex', alignItems: 'center', gap: 5,
                      padding: '5px 12px', borderRadius: 999, flexShrink: 0,
                      background: item.statusCfg.bg, border: `1px solid ${item.statusCfg.color}30`,
                    }}>
                      <StatusIcon size={12} style={{ color: item.statusCfg.color }} />
                      <span style={{ fontSize: 12, fontWeight: 700, color: item.statusCfg.color, letterSpacing: '0.04em' }}>
                        {item.statusCfg.label}
                      </span>
                    </div>
                  </div>

                  <p style={{ fontSize: 14, color: 'var(--ink-3)', lineHeight: 1.6 }}>
                    {item.reasoning || description}
                  </p>

                  <div style={{
                    fontFamily: 'ui-monospace, monospace', fontSize: 11,
                    color: item.isFail ? 'var(--red)' : 'var(--ink-3)',
                    background: item.isFail ? 'var(--red-lt)' : 'var(--ivory)',
                    borderRadius: 10, padding: '10px 14px', lineHeight: 1.6,
                    border: `1px solid ${item.isFail ? '#fca5a5' : 'var(--border-soft)'}`,
                    wordBreak: 'break-word',
                  }}>
                    {item.detailStr}
                  </div>

                  <div style={{ height: 3, background: 'var(--fog)', borderRadius: 99, overflow: 'hidden' }}>
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: '100%' }}
                      transition={{ duration: 0.5 }}
                      style={{ height: '100%', background: item.statusCfg.color, borderRadius: 99 }}
                    />
                  </div>
                </motion.div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
