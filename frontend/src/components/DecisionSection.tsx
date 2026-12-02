/**
 * DecisionSection.tsx — Live Deployment Decision & Real Canary Control Plane
 *
 * Clearly distinguishes:
 *  - CANARY RECOMMENDED
 *  - CANARY DEPLOYMENT IN PROGRESS
 *  - CANARY PROMOTED
 *  - CANARY ROLLED BACK
 * Renders traffic split %, versions, health, telemetry, and rollout history
 * strictly from live Gateway responses (no fake progress bars or mock data).
 */
import { useRef, useState } from 'react'
import { motion, useInView } from 'framer-motion'
import {
  GitBranch,
  Shield,
  AlertTriangle,
  CheckCircle2,
  ArrowRight,
  Info,
  Loader2,
  Play,
  RotateCcw,
  FastForward,
  Activity,
  History,
  Bug,
  KeyRound,
  LogOut,
} from 'lucide-react'
import type { AnalysisReport, CanaryStatusResponse, OperatorAuthStatus } from '../lib/api'

interface DecisionSectionProps {
  analysis: AnalysisReport | null
  loading: boolean
  error: string | null
  backendOnline: boolean
  canaryStatus: CanaryStatusResponse | null
  canaryLoading: boolean
  canaryError: string | null
  faultInjected: boolean
  operatorAuth: OperatorAuthStatus | null
  authBusy: boolean
  authError: string | null
  onLoginOperator: (token: string) => Promise<boolean>
  onLogoutOperator: () => Promise<void>
  onDeployCanary: (autoProgress?: boolean) => void
  onPromoteCanary: () => void
  onRollbackCanary: () => void
  onResetCanary: () => void
  onProbeCanary: () => void
  onToggleFault: (unhealthy: boolean) => void
}

export default function DecisionSection({
  analysis,
  loading,
  error,
  backendOnline,
  canaryStatus,
  canaryLoading,
  canaryError,
  faultInjected,
  operatorAuth,
  authBusy,
  authError,
  onLoginOperator,
  onLogoutOperator,
  onDeployCanary,
  onPromoteCanary,
  onRollbackCanary,
  onResetCanary,
  onProbeCanary,
  onToggleFault,
}: DecisionSectionProps) {
  const ref = useRef<HTMLElement>(null)
  const inView = useInView(ref, { once: true, amount: 0.05 })
  const [operatorTokenInput, setOperatorTokenInput] = useState('')

  // Determine exact authoritative lifecycle display state
  const canaryState = canaryStatus?.state ?? 'IDLE'

  const banner = (() => {
    if (error || !backendOnline) {
      return {
        badge: 'Connection Required',
        label: error ? 'ERROR' : 'OFFLINE',
        headline: 'Backend connection required.',
        sub: error
          ? `Cannot issue decision: ${error}`
          : 'DeployMind Gateway is offline. Start the backend services to run analysis and canary rollouts.',
        color: 'var(--red)',
        glow: '#dc262630',
        Icon: AlertTriangle,
        textGrad: 'linear-gradient(135deg, #dc2626 0%, #f87171 100%)',
      }
    }
    if (loading) {
      return {
        badge: 'Pipeline Executing',
        label: 'ANALYZING',
        headline: 'Running DeployMind pipeline…',
        sub: 'Evaluating code changes, dependencies, blast radius, risk score, and live validations.',
        color: 'var(--lavender)',
        glow: '#7c3aed35',
        Icon: Loader2,
        textGrad: 'linear-gradient(135deg, #7c3aed 0%, #38bdf8 100%)',
      }
    }
    if (canaryState === 'IN_PROGRESS') {
      return {
        badge: 'CANARY DEPLOYMENT IN PROGRESS',
        label: `CANARY ${canaryStatus?.canary_weight ?? 0}%`,
        headline: 'Live weighted canary rollout in progress.',
        sub: `Routing ${canaryStatus?.canary_weight ?? 0}% of traffic to ${canaryStatus?.canary_version ?? 'canary'} and ${canaryStatus?.stable_weight ?? 100}% to ${canaryStatus?.stable_version ?? 'stable'}.`,
        color: 'var(--amber)',
        glow: '#d9770645',
        Icon: Activity,
        textGrad: 'linear-gradient(135deg, #d97706 0%, #f59e0b 100%)',
      }
    }
    if (canaryState === 'PROMOTED') {
      return {
        badge: 'CANARY PROMOTED',
        label: 'PROMOTED',
        headline: 'Canary rollout completed at 100%.',
        sub: `${canaryStatus?.canary_version ?? 'Canary'} passed all health & SLO checks and is receiving 100% of traffic.`,
        color: 'var(--green)',
        glow: '#05966945',
        Icon: CheckCircle2,
        textGrad: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
      }
    }
    if (canaryState === 'ROLLED_BACK') {
      return {
        badge: 'CANARY ROLLED BACK',
        label: 'ROLLED BACK',
        headline: 'Traffic reverted to 100% stable.',
        sub:
          canaryStatus?.active_rollout?.rollback_reason ||
          'Canary failed health/error gates and was automatically rolled back to stable.',
        color: 'var(--red)',
        glow: '#dc262645',
        Icon: AlertTriangle,
        textGrad: 'linear-gradient(135deg, #dc2626 0%, #f43f5e 100%)',
      }
    }
    if (!analysis) {
      return {
        badge: 'Deployment Decision',
        label: 'READY',
        headline: 'Submit a diff to evaluate.',
        sub: 'Use the Change Analyzer in the Risk section above to receive a SAFE, CANARY RECOMMENDED, or BLOCKED verdict.',
        color: 'var(--powder)',
        glow: '#2563eb30',
        Icon: Shield,
        textGrad: 'linear-gradient(135deg, #93c5fd 0%, #a78bfa 100%)',
      }
    }
    if (analysis.final_decision === 'SAFE') {
      return {
        badge: 'SAFE Verdict',
        label: 'SAFE',
        headline: 'Low risk. Safe to ship.',
        sub: analysis.reason,
        color: 'var(--green)',
        glow: '#05966940',
        Icon: CheckCircle2,
        textGrad: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
      }
    }
    if (analysis.final_decision === 'BLOCKED') {
      return {
        badge: 'BLOCKED Verdict',
        label: 'BLOCKED',
        headline: 'Deployment blocked by policy.',
        sub: analysis.reason,
        color: 'var(--red)',
        glow: '#dc262640',
        Icon: AlertTriangle,
        textGrad: 'linear-gradient(135deg, #dc2626 0%, #ef4444 100%)',
      }
    }
    return {
      badge: 'CANARY RECOMMENDED',
      label: 'CANARY',
      headline: `Recommended: ${analysis.rollout_policy?.initial_canary_weight ?? (analysis.risk_level === 'HIGH' ? 5 : 10)}% canary start.`,
      sub: analysis.reason,
      color: 'var(--amber)',
      glow: '#d9770640',
      Icon: GitBranch,
      textGrad: 'linear-gradient(135deg, #d97706 0%, #f59e0b 100%)',
    }
  })()

  const BannerIcon = banner.Icon

  const pipelineSteps = analysis
    ? [
        {
          name: 'Change Analysis',
          result: `${analysis.changed_files.length} file(s) · ${analysis.affected_services.join(', ') || 'none'}`,
          done: true,
        },
        {
          name: 'Dependency Analysis',
          result: `${analysis.dependency_graph?.services?.length ?? 0} service(s) mapped`,
          done: true,
        },
        {
          name: 'Blast Radius',
          result: `${analysis.blast_radius.total_affected_service_count} impacted caller(s)`,
          done: true,
        },
        {
          name: 'Risk Scoring',
          result: `Score ${analysis.risk_score} — ${analysis.risk_level}`,
          done: true,
        },
        {
          name: 'Validation',
          result: `${Object.values(analysis.validation_results).filter((v) => String(v).toUpperCase().startsWith('PASS')).length} of ${analysis.recommended_validations.length} passed`,
          done: true,
        },
        {
          name: 'Decision Engine',
          result: `${analysis.final_decision} (${analysis.rollout_policy?.strategy || 'policy'})`,
          done: true,
          highlight: true,
        },
      ]
    : [
        { name: 'Change Analysis', result: 'Awaiting git diff input', done: false },
        { name: 'Dependency Analysis', result: 'Awaiting execution', done: false },
        { name: 'Blast Radius', result: 'Awaiting execution', done: false },
        { name: 'Risk Scoring', result: 'Awaiting execution', done: false },
        { name: 'Validation', result: 'Awaiting execution', done: false },
        { name: 'Decision Engine', result: 'No verdict yet', done: false, highlight: false },
      ]

  const passedCount = analysis
    ? Object.values(analysis.validation_results).filter((v) => String(v).toUpperCase().startsWith('PASS')).length
    : 0

  const isExternalProject = analysis?.analysis_scope === 'external_project'
  const isAuthorizedOperator = Boolean(operatorAuth?.can_deploy)

  const canStartCanary =
    isAuthorizedOperator &&
    Boolean(canaryStatus?.canary_configured) &&
    canaryState !== 'IN_PROGRESS' &&
    Boolean(analysis && analysis.final_decision === 'CANARY') &&
    !isExternalProject

  return (
    <section
      ref={ref}
      style={{
        padding: '120px 8%',
        background: 'var(--ink)',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div style={{
        position: 'absolute', inset: 0, pointerEvents: 'none',
        background: `radial-gradient(ellipse 60% 50% at 50% 45%, ${banner.glow} 0%, transparent 70%)`,
      }} />

      <div style={{
        position: 'absolute', inset: 0, pointerEvents: 'none', opacity: 0.04,
        backgroundImage: 'linear-gradient(var(--ink-5) 1px, transparent 1px), linear-gradient(90deg, var(--ink-5) 1px, transparent 1px)',
        backgroundSize: '48px 48px',
      }} />

      <div style={{ maxWidth: 1140, margin: '0 auto', position: 'relative' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 64, alignItems: 'start' }}>

          {/* Left — Big decision + lifecycle verdict */}
          <div>
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={inView ? { opacity: 1, y: 0 } : {}}
              style={{ marginBottom: 22 }}
            >
              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '6px 14px', borderRadius: 999,
                background: `${banner.color}18`, border: `1px solid ${banner.color}45`,
                fontSize: 11, fontWeight: 700, color: banner.color, letterSpacing: '0.08em',
                textTransform: 'uppercase',
              }}>
                <BannerIcon size={11} className={loading || canaryState === 'IN_PROGRESS' ? 'animate-spin' : ''} />
                {banner.badge}
              </span>
            </motion.div>

            <motion.div
              key={banner.label}
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              style={{
                fontSize: 'clamp(3rem, 7.5vw, 6.2rem)',
                fontWeight: 900,
                letterSpacing: '-0.055em',
                lineHeight: 0.95,
                marginBottom: 24,
                background: banner.textGrad,
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                filter: `drop-shadow(0 0 50px ${banner.glow})`,
              }}
            >
              {banner.label}
            </motion.div>

            <h2 style={{ fontSize: 26, fontWeight: 700, color: 'white', marginBottom: 12 }}>
              {banner.headline}
            </h2>

            <p style={{ fontSize: 15, color: 'var(--ink-5)', lineHeight: 1.7, marginBottom: 24 }}>
              {banner.sub}
            </p>

            {/* Real Canary Deployment Control Panel (only when backend /canary/status returns real data) */}
            {canaryStatus && (
              <div
                id="canary-control-panel"
                style={{
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: 20,
                  padding: '22px',
                  marginBottom: 24,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'white', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                    Live Traffic Router ({canaryStatus.traffic_splitting_mode})
                  </div>
                  <span style={{
                    fontSize: 11, fontWeight: 700,
                    padding: '3px 10px', borderRadius: 999,
                    background: `${banner.color}20`, color: banner.color,
                  }}>
                    {canaryStatus.canary_weight}% Canary · {canaryStatus.stable_weight}% Stable
                  </span>
                </div>

                {/* Actual Traffic Weight Bar (reflects exact backend canary_weight — zero fake animation) */}
                <div style={{ height: 10, borderRadius: 999, background: 'rgba(255,255,255,0.1)', overflow: 'hidden', display: 'flex', marginBottom: 16 }}>
                  <div
                    style={{
                      width: `${canaryStatus.stable_weight}%`,
                      background: '#38bdf8',
                      transition: 'width 0.35s ease',
                    }}
                    title={`Stable ${canaryStatus.stable_weight}%`}
                  />
                  <div
                    style={{
                      width: `${canaryStatus.canary_weight}%`,
                      background: canaryState === 'PROMOTED' ? '#10b981' : canaryState === 'ROLLED_BACK' ? '#ef4444' : '#f59e0b',
                      transition: 'width 0.35s ease',
                    }}
                    title={`Canary ${canaryStatus.canary_weight}%`}
                  />
                </div>

                {/* Live Versions & Health Status */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 16 }}>
                  <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ fontSize: 10, color: 'var(--ink-4)', textTransform: 'uppercase', marginBottom: 4 }}>Stable Version</div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'white', fontFamily: 'ui-monospace, monospace' }}>
                      {canaryStatus.stable_version}
                    </div>
                    <div style={{ fontSize: 11, marginTop: 4, color: canaryStatus.stable_healthy ? '#34d399' : '#f87171' }}>
                      {canaryStatus.stable_healthy ? 'Healthy' : 'Unhealthy'}
                      {canaryStatus.stable_health_latency_ms != null ? ` (${canaryStatus.stable_health_latency_ms}ms)` : ''}
                    </div>
                  </div>

                  <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ fontSize: 10, color: 'var(--ink-4)', textTransform: 'uppercase', marginBottom: 4 }}>Canary Version</div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'white', fontFamily: 'ui-monospace, monospace' }}>
                      {canaryStatus.canary_version || (canaryStatus.canary_configured ? 'Unknown' : 'Not configured')}
                    </div>
                    <div style={{ fontSize: 11, marginTop: 4, color: canaryStatus.canary_healthy ? '#34d399' : '#f87171' }}>
                      {canaryStatus.canary_healthy ? 'Healthy' : 'Unhealthy'}
                      {canaryStatus.canary_health_latency_ms != null ? ` (${canaryStatus.canary_health_latency_ms}ms)` : ''}
                    </div>
                  </div>
                </div>

                {/* Live Split Counters */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 16, fontSize: 12 }}>
                  {[
                    { k: 'Stable Reqs', v: canaryStatus.metrics.stable_requests },
                    { k: 'Canary Reqs', v: canaryStatus.metrics.canary_requests },
                    { k: 'Error Rate', v: `${canaryStatus.metrics.canary_error_rate_pct}%` },
                    { k: 'Avg Latency', v: `${canaryStatus.metrics.canary_avg_latency_ms}ms` },
                  ].map((m) => (
                    <div key={m.k} style={{ padding: '8px 10px', borderRadius: 10, background: 'rgba(255,255,255,0.03)' }}>
                      <div style={{ fontWeight: 800, color: 'white', fontSize: 14 }}>{m.v}</div>
                      <div style={{ fontSize: 10, color: 'var(--ink-4)' }}>{m.k}</div>
                    </div>
                  ))}
                </div>

                {/* Operator Authorization Strip */}
                <div style={{
                  marginBottom: 14, padding: '10px 12px', borderRadius: 12,
                  background: isAuthorizedOperator ? 'rgba(16,185,129,0.12)' : 'rgba(255,255,255,0.04)',
                  border: `1px solid ${isAuthorizedOperator ? 'rgba(16,185,129,0.35)' : 'rgba(255,255,255,0.12)'}`,
                  display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
                    <KeyRound size={12} style={{ color: isAuthorizedOperator ? '#34d399' : '#fbbf24' }} />
                    {isAuthorizedOperator ? (
                      <span style={{ color: '#a7f3d0', fontWeight: 600 }}>
                        Authorized ({operatorAuth?.role}: {operatorAuth?.subject})
                      </span>
                    ) : operatorAuth?.authenticated ? (
                      <span style={{ color: '#fca5a5', fontWeight: 600 }}>
                        Signed in as {operatorAuth.subject} (role: {operatorAuth.role}) — operator role required to deploy/rollback
                      </span>
                    ) : (
                      <span style={{ color: '#fde68a', fontWeight: 600 }}>
                        Operator sign-in required for canary deploy, promote, rollback &amp; reset
                      </span>
                    )}
                  </div>

                  {isAuthorizedOperator ? (
                    operatorAuth?.auth_method === 'operator_session' && (
                      <button
                        type="button"
                        disabled={authBusy}
                        onClick={() => void onLogoutOperator()}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: 5,
                          padding: '5px 10px', borderRadius: 8,
                          border: '1px solid rgba(255,255,255,0.2)',
                          background: 'rgba(255,255,255,0.06)', color: 'white',
                          fontSize: 11, fontWeight: 600, cursor: 'pointer',
                        }}
                      >
                        <LogOut size={11} /> Lock
                      </button>
                    )
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="password"
                        aria-label="Operator API token"
                        placeholder="Operator token"
                        value={operatorTokenInput}
                        onChange={(e) => setOperatorTokenInput(e.target.value)}
                        style={{
                          padding: '5px 9px', borderRadius: 8,
                          border: '1px solid rgba(255,255,255,0.2)',
                          background: 'rgba(0,0,0,0.25)', color: 'white',
                          fontSize: 11, width: 150,
                        }}
                      />
                      <button
                        id="operator-login-btn"
                        type="button"
                        disabled={authBusy || !operatorTokenInput.trim()}
                        onClick={async () => {
                          const ok = await onLoginOperator(operatorTokenInput.trim())
                          if (ok) setOperatorTokenInput('')
                        }}
                        style={{
                          padding: '5px 10px', borderRadius: 8, border: 'none',
                          background: '#7c3aed', color: 'white',
                          fontSize: 11, fontWeight: 700,
                          cursor: authBusy || !operatorTokenInput.trim() ? 'not-allowed' : 'pointer',
                          opacity: authBusy || !operatorTokenInput.trim() ? 0.6 : 1,
                        }}
                      >
                        {authBusy ? 'Verifying…' : 'Unlock'}
                      </button>
                    </div>
                  )}
                </div>

                {authError && (
                  <div style={{ marginBottom: 12, fontSize: 12, color: '#fca5a5', background: 'rgba(220,38,38,0.18)', padding: '8px 12px', borderRadius: 8 }}>
                    {authError}
                  </div>
                )}

                {/* Rollout Controls */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {canaryState !== 'IN_PROGRESS' && (
                    <button
                      id="start-canary-btn"
                      type="button"
                      disabled={!canStartCanary || canaryLoading}
                      onClick={() => onDeployCanary(true)}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        padding: '9px 15px', borderRadius: 10, border: 'none',
                        background: canStartCanary ? 'linear-gradient(135deg, #d97706, #f59e0b)' : 'rgba(255,255,255,0.08)',
                        color: canStartCanary ? 'white' : 'var(--ink-4)',
                        fontSize: 12, fontWeight: 700,
                        cursor: canStartCanary && !canaryLoading ? 'pointer' : 'not-allowed',
                      }}
                    >
                      {canaryLoading ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
                      Start Canary Rollout
                    </button>
                  )}

                  {canaryState === 'IN_PROGRESS' && (
                    <>
                      <button
                        id="promote-canary-btn"
                        type="button"
                        disabled={canaryLoading || !isAuthorizedOperator}
                        onClick={onPromoteCanary}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: 6,
                          padding: '9px 14px', borderRadius: 10, border: 'none',
                          background: isAuthorizedOperator ? '#059669' : 'rgba(255,255,255,0.08)',
                          color: isAuthorizedOperator ? 'white' : 'var(--ink-4)',
                          fontSize: 12, fontWeight: 700,
                          cursor: isAuthorizedOperator && !canaryLoading ? 'pointer' : 'not-allowed',
                        }}
                      >
                        <FastForward size={13} /> Promote Step
                      </button>

                      <button
                        id="rollback-canary-btn"
                        type="button"
                        disabled={canaryLoading || !isAuthorizedOperator}
                        onClick={onRollbackCanary}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: 6,
                          padding: '9px 14px', borderRadius: 10, border: 'none',
                          background: isAuthorizedOperator ? '#dc2626' : 'rgba(255,255,255,0.08)',
                          color: isAuthorizedOperator ? 'white' : 'var(--ink-4)',
                          fontSize: 12, fontWeight: 700,
                          cursor: isAuthorizedOperator && !canaryLoading ? 'pointer' : 'not-allowed',
                        }}
                      >
                        <RotateCcw size={13} /> Rollback Now
                      </button>

                      <button
                        id="probe-canary-btn"
                        type="button"
                        disabled={canaryLoading || !isAuthorizedOperator}
                        onClick={onProbeCanary}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: 6,
                          padding: '9px 12px', borderRadius: 10,
                          border: '1px solid rgba(255,255,255,0.2)',
                          background: 'rgba(255,255,255,0.06)',
                          color: isAuthorizedOperator ? 'white' : 'var(--ink-4)',
                          fontSize: 12, fontWeight: 600,
                          cursor: isAuthorizedOperator && !canaryLoading ? 'pointer' : 'not-allowed',
                        }}
                      >
                        <Activity size={13} /> Send 10 Live Reqs
                      </button>
                    </>
                  )}

                  {canaryStatus.canary_configured && (
                    <button
                      id="toggle-fault-btn"
                      type="button"
                      disabled={!isAuthorizedOperator}
                      onClick={() => onToggleFault(!faultInjected)}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        padding: '9px 12px', borderRadius: 10,
                        border: `1px solid ${faultInjected ? '#f87171' : 'rgba(255,255,255,0.16)'}`,
                        background: faultInjected ? 'rgba(220,38,38,0.25)' : 'rgba(255,255,255,0.04)',
                        color: !isAuthorizedOperator ? 'var(--ink-4)' : faultInjected ? '#fecaca' : 'var(--ink-5)',
                        fontSize: 12, fontWeight: 600,
                        cursor: isAuthorizedOperator ? 'pointer' : 'not-allowed',
                      }}
                    >
                      <Bug size={13} /> {faultInjected ? 'Restore Canary Health' : 'Simulate Canary Fault'}
                    </button>
                  )}

                  {(canaryState === 'PROMOTED' || canaryState === 'ROLLED_BACK') && (
                    <button
                      id="reset-canary-btn"
                      type="button"
                      disabled={!isAuthorizedOperator}
                      onClick={onResetCanary}
                      style={{
                        padding: '9px 12px', borderRadius: 10,
                        border: '1px solid rgba(255,255,255,0.16)',
                        background: 'rgba(255,255,255,0.05)',
                        color: isAuthorizedOperator ? 'white' : 'var(--ink-4)',
                        fontSize: 12, fontWeight: 600,
                        cursor: isAuthorizedOperator ? 'pointer' : 'not-allowed',
                      }}
                    >
                      Reset to Idle (100% Stable)
                    </button>
                  )}
                </div>

                {canaryError && (
                  <div style={{ marginTop: 12, fontSize: 12, color: '#fca5a5', background: 'rgba(220,38,38,0.18)', padding: '8px 12px', borderRadius: 8 }}>
                    {canaryError}
                  </div>
                )}

                {/* Infrastructure distinction */}
                <div style={{
                  marginTop: 14, fontSize: 11, color: 'var(--ink-4)', lineHeight: 1.5,
                  display: 'flex', gap: 8, alignItems: 'flex-start',
                }}>
                  <Info size={13} style={{ flexShrink: 0, marginTop: 2, color: '#93c5fd' }} />
                  <span>
                    {isExternalProject
                      ? `External submission (${analysis?.project_overview?.project_name || 'archive/GitHub'}) was evaluated statically without running uploaded code. The local canary proxy applies only when evaluating DeployMind's own running services.`
                      : `Local weighted proxy routes live requests between task_service and task_service_canary. Production AWS traffic splitting (${canaryStatus.aws_integration.target_mechanism}) is not yet provisioned (${canaryStatus.aws_integration.blueprint_path}).`}
                  </span>
                </div>
              </div>
            )}

            {/* Stats row */}
            <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
              {[
                { value: analysis ? String(analysis.risk_score) : '—', label: 'Risk Score' },
                { value: analysis ? analysis.risk_level : '—', label: 'Risk Level' },
                { value: analysis ? `${passedCount}/${analysis.recommended_validations.length}` : '—', label: 'Validations Passed' },
              ].map((s, i) => (
                <div key={s.label} style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
                  {i > 0 && <div style={{ width: 1, height: 36, background: 'var(--ink-2)' }} />}
                  <div>
                    <div style={{ fontSize: 20, fontWeight: 800, color: 'white', letterSpacing: '-0.03em' }}>
                      {s.value}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ink-4)', marginTop: 2 }}>{s.label}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right — Pipeline summary + Real Rollout Events & History */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div style={{
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: 24,
              padding: '28px',
              position: 'relative',
              zIndex: 1,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 20 }}>
                <BannerIcon size={16} style={{ color: banner.color }} className={loading ? 'animate-spin' : ''} />
                <span style={{ fontSize: 13, fontWeight: 600, color: 'white' }}>Pipeline Summary</span>
                <div style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--ink-4)' }}>
                  {analysis ? '6 stages complete' : 'Idle'}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {pipelineSteps.map((step, i) => (
                  <div
                    key={step.name}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 14,
                      padding: '10px 12px', borderRadius: 12,
                      background: step.highlight ? `${banner.color}18` : 'transparent',
                      border: step.highlight ? `1px solid ${banner.color}30` : '1px solid transparent',
                    }}
                  >
                    <div style={{
                      width: 24, height: 24, borderRadius: '50%', flexShrink: 0,
                      background: step.highlight ? banner.color : 'rgba(255,255,255,0.08)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      {step.done
                        ? <CheckCircle2 size={12} style={{ color: step.highlight ? 'white' : 'var(--green)' }} />
                        : <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--ink-4)' }}>{i + 1}</span>
                      }
                    </div>

                    <div style={{ flex: 1 }}>
                      <div style={{
                        fontSize: 13, fontWeight: step.highlight ? 700 : 500,
                        color: step.highlight ? 'white' : 'var(--ink-5)',
                      }}>
                        {step.name}
                      </div>
                      <div style={{ fontSize: 11, color: step.highlight ? banner.color : 'var(--ink-4)', marginTop: 2 }}>
                        {step.result}
                      </div>
                    </div>

                    <ArrowRight size={12} style={{ color: 'var(--ink-3)', flexShrink: 0 }} />
                  </div>
                ))}
              </div>
            </div>

            {/* Real Canary Events & History Card */}
            {canaryStatus && (canaryStatus.events.length > 0 || canaryStatus.rollout_history.length > 0) && (
              <div style={{
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.1)',
                borderRadius: 20,
                padding: '22px',
              }}>
                {canaryStatus.events.length > 0 && (
                  <div style={{ marginBottom: canaryStatus.rollout_history.length > 0 ? 18 : 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                      <Activity size={14} style={{ color: banner.color }} />
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'white', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                        Deployment Events
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 170, overflowY: 'auto' }}>
                      {canaryStatus.events.map((ev, idx) => (
                        <div key={`${ev.timestamp}-${idx}`} style={{ fontSize: 12, color: 'var(--ink-5)', padding: '8px 10px', borderRadius: 10, background: 'rgba(255,255,255,0.03)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                            <span style={{ fontWeight: 700, color: ev.event.includes('ROLLED_BACK') ? '#f87171' : ev.event.includes('PROMOTED') ? '#34d399' : '#fbbf24' }}>
                              {ev.event} ({ev.canary_weight}%)
                            </span>
                            <span style={{ fontSize: 10, color: 'var(--ink-4)', fontFamily: 'ui-monospace, monospace' }}>
                              {new Date(ev.timestamp).toLocaleTimeString()}
                            </span>
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--ink-4)', lineHeight: 1.4 }}>{ev.detail}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {canaryStatus.rollout_history.length > 0 && (
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                      <History size={14} style={{ color: '#93c5fd' }} />
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'white', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                        Rollout History ({canaryStatus.rollout_history.length})
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 140, overflowY: 'auto' }}>
                      {canaryStatus.rollout_history.slice(0, 5).map((rec) => (
                        <div key={rec.rollout_id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, padding: '7px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                          <div>
                            <span style={{ color: 'white', fontFamily: 'ui-monospace, monospace', fontWeight: 700 }}>#{rec.rollout_id}</span>
                            <span style={{ color: 'var(--ink-4)', marginLeft: 8 }}>
                              {rec.canary_version} · peak {rec.peak_canary_weight}%
                            </span>
                          </div>
                          <span style={{
                            fontWeight: 700,
                            color: rec.status === 'PROMOTED' ? '#34d399' : rec.status === 'ROLLED_BACK' ? '#f87171' : '#fbbf24',
                          }}>
                            {rec.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

        </div>
      </div>
    </section>
  )
}
