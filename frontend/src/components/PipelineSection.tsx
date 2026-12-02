/**
 * PipelineSection.tsx — "DeployMind Universe" scroll-driven cinematic section
 *
 * Preserves the full 3D UniverseCanvas & 6-stage pipeline grid, now dynamically
 * highlighting live blast radius nodes returned by the backend /analyze pipeline.
 */
import { Suspense, useMemo, useRef, useState } from 'react'
import { motion, useInView, useScroll, useTransform } from 'framer-motion'
import { Zap, Server, ArrowRight, GitBranch, Shield, CheckCircle2, BarChart3, MousePointer2 } from 'lucide-react'
import UniverseCanvas, { SERVICE_NODES, EDGES } from './UniverseCanvas'
import type { AnalysisReport, ServiceStatus } from '../lib/api'

const SPRING = { type: 'spring' as const, stiffness: 70, damping: 18 }

const STAGES = [
  {
    step: '01',
    title: 'Change Analysis',
    desc: 'Detect modified files, calculate code churn and classify change types — added, modified, renamed, deleted.',
    color: '#7c3aed',
    bg: 'var(--violet-lt)',
    Icon: GitBranch,
  },
  {
    step: '02',
    title: 'Dependency Mapping',
    desc: 'Parse docker-compose and source files to build a live dependency graph across all three microservices.',
    color: '#2563eb',
    bg: 'var(--blue-lt)',
    Icon: BarChart3,
  },
  {
    step: '03',
    title: 'Blast Radius',
    desc: 'Traverse the reverse dependency graph to identify every directly and indirectly affected caller service.',
    color: '#dc2626',
    bg: 'var(--red-lt)',
    Icon: Zap,
  },
  {
    step: '04',
    title: 'Risk Scoring',
    desc: 'Score risk 0–100 across RiskEngine rules: code churn, file volume, service criticality, chain depth and more.',
    color: '#d97706',
    bg: 'var(--amber-lt)',
    Icon: Shield,
  },
  {
    step: '05',
    title: 'Validation Agent',
    desc: 'Select and run checks based on risk level — health checks, live API tests, dependency checks, or load tests.',
    color: '#059669',
    bg: 'var(--green-lt)',
    Icon: CheckCircle2,
  },
  {
    step: '06',
    title: 'Decision Engine',
    desc: 'Issue a real decision: SAFE for low risk, CANARY for medium/high risk with passing checks, BLOCKED on failures.',
    color: '#7c3aed',
    bg: 'var(--violet-lt)',
    Icon: Server,
  },
]

const NODE_INFO: Record<string, { headline: string; facts: string[] }> = {
  gateway: {
    headline: 'Gateway — API Entry Point',
    facts: [
      'Entry point hosting /tasks and /analyze pipeline routes',
      'Classified in RiskEngine.CRITICAL_SERVICES (+20 pts when modified)',
      'Upstream caller of Task Service via TASK_SERVICE_URL',
      'Port :8000 · /health · /tasks · /analyze · /metrics',
    ],
  },
  task_service: {
    headline: 'Task Service — Task Lifecycle',
    facts: [
      'Receives task operations from Gateway over HTTP',
      'Called by Gateway; forwards execution to Worker Service',
      'Directly impacted when Worker Service changes',
      'Port :8001 · /health · /tasks · /tasks/{id}/process',
    ],
  },
  worker_service: {
    headline: 'Worker Service — Task Execution',
    facts: [
      'Executes tasks via POST /process',
      'Changes propagate backward: Task Service (direct) -> Gateway (indirect)',
      'Critical to end-to-end verify_task_completed validation',
      'Port :8002 · /health · /process · /metrics',
    ],
  },
}

function StageCard({ stage, idx }: { stage: (typeof STAGES)[0]; idx: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { once: true, amount: 0.05 })
  const { Icon, step, title, desc, color, bg } = stage

  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, y: 32 }}
      animate={inView ? { opacity: 1, y: 0 } : {}}
      transition={{ ...SPRING, delay: idx * 0.08 }}
      className="card"
      style={{ padding: '24px 24px 22px', position: 'relative', overflow: 'hidden' }}
      whileHover={{ y: -4, boxShadow: '0 12px 40px rgba(0,0,0,0.09)' }}
    >
      <div style={{
        position: 'absolute', top: 12, right: 16,
        fontSize: 48, fontWeight: 900, color: 'var(--fog)',
        letterSpacing: '-0.05em', lineHeight: 1,
        userSelect: 'none',
      }}>
        {step}
      </div>

      <motion.div
        style={{
          position: 'absolute', top: 0, left: 0, right: 0, height: 2,
          background: `linear-gradient(90deg, ${color}, transparent)`,
          borderRadius: '20px 20px 0 0',
          opacity: 0,
        }}
        whileHover={{ opacity: 1 }}
        transition={{ duration: 0.2 }}
      />

      <div style={{ width: 36, height: 36, borderRadius: 10, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
        <Icon size={16} style={{ color }} />
      </div>

      <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)', marginBottom: 8, letterSpacing: '-0.02em' }}>
        {title}
      </h3>
      <p style={{ fontSize: 13, color: 'var(--ink-3)', lineHeight: 1.65 }}>{desc}</p>
    </motion.div>
  )
}

interface PipelineSectionProps {
  services?: ServiceStatus[]
  analysis?: AnalysisReport | null
}

export default function PipelineSection({ services = [], analysis = null }: PipelineSectionProps) {
  const sectionRef = useRef<HTMLElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const headerInView = useInView(headerRef, { once: true, amount: 0.05 })
  const stagesRef = useRef<HTMLDivElement>(null)

  const [selectedId, setSelectedId] = useState<string | null>(null)

  const blastIds = useMemo(() => {
    if (!analysis?.blast_radius) return []
    const cs = analysis.blast_radius.changed_service
    const changed = Array.isArray(cs) ? cs : [cs]
    return Array.from(
      new Set([
        ...changed,
        ...analysis.blast_radius.directly_affected_services,
        ...analysis.blast_radius.indirectly_affected_services,
      ])
    ).filter((id) => SERVICE_NODES.some((n) => n.id === id))
  }, [analysis])

  const { scrollYProgress } = useScroll({ target: sectionRef, offset: ['start end', 'end start'] })
  const canvasY = useTransform(scrollYProgress, [0, 1], [30, -30])
  const canvasScale = useTransform(scrollYProgress, [0, 0.3, 0.7, 1], [0.95, 1, 1, 0.97])

  const selectedNode = selectedId ? SERVICE_NODES.find(n => n.id === selectedId) : null
  const selectedInfo = selectedId ? NODE_INFO[selectedId] : null

  return (
    <section
      ref={sectionRef}
      id="universe"
      style={{ padding: '100px 0 120px', background: 'var(--ivory)', overflow: 'hidden' }}
    >
      {/* ── Section Header ── */}
      <div ref={headerRef} style={{ padding: '0 8%', maxWidth: 1200, margin: '0 auto', marginBottom: 64 }}>
        <div style={{ maxWidth: 640 }}>
          <motion.div
            initial={{ opacity: 0, y: 16 }} animate={headerInView ? { opacity: 1, y: 0 } : {}}
            style={{ marginBottom: 16 }}
          >
            <span className="badge" style={{ background: 'white', color: 'var(--ink-3)', border: '1px solid var(--border)' }}>
              <Zap size={9} />
              How DeployMind Works
            </span>
          </motion.div>

          <motion.h2
            initial={{ opacity: 0, y: 24 }} animate={headerInView ? { opacity: 1, y: 0 } : {}} transition={{ delay: 0.1 }}
            className="text-heading" style={{ color: 'var(--ink)', marginBottom: 20 }}
          >
            Six stages.{' '}
            <br />
            <span className="text-grad">Zero guesswork.</span>
          </motion.h2>

          <motion.p
            initial={{ opacity: 0, y: 16 }} animate={headerInView ? { opacity: 1, y: 0 } : {}} transition={{ delay: 0.18 }}
            className="text-body"
          >
            Every deployment triggers an automated pipeline connecting change detection to a final deploy decision.
            Click any service node to explore its role{blastIds.length > 0 ? ' — live blast radius highlighted in red.' : '.'}
          </motion.p>
        </div>
      </div>

      {/* ── 3D Universe Canvas ── */}
      <motion.div
        style={{ y: canvasY, scale: canvasScale }}
        transition={{ type: 'spring', stiffness: 60, damping: 30 }}
      >
        <div
          style={{
            margin: '0 4%',
            borderRadius: 32,
            overflow: 'hidden',
            height: 520,
            position: 'relative',
            background: 'linear-gradient(170deg, #f0eeff 0%, #eef4ff 50%, #edfff6 100%)',
            border: '1px solid var(--border)',
            boxShadow: '0 8px 60px rgba(124,58,237,0.08), 0 2px 8px rgba(0,0,0,0.04)',
          }}
        >
          <Suspense fallback={
            <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ textAlign: 'center', color: 'var(--ink-4)' }}>
                <div style={{ width: 36, height: 36, borderRadius: '50%', border: '3px solid var(--violet-mid)', borderTopColor: 'var(--violet)', animation: 'spin 1s linear infinite', margin: '0 auto 12px' }} />
                <p style={{ fontSize: 13 }}>Loading 3D scene…</p>
              </div>
            </div>
          }>
            <UniverseCanvas
              services={services}
              selectedId={selectedId}
              onSelect={setSelectedId}
              blastIds={blastIds}
            />
          </Suspense>

          {!selectedId && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ delay: 1.5 }}
              style={{
                position: 'absolute', bottom: 20, left: '50%', transform: 'translateX(-50%)',
                display: 'flex', alignItems: 'center', gap: 6,
                background: 'rgba(255,255,255,0.78)', backdropFilter: 'blur(12px)',
                border: '1px solid rgba(255,255,255,0.6)',
                borderRadius: 999, padding: '7px 16px',
                pointerEvents: 'none',
              }}
            >
              <MousePointer2 size={12} style={{ color: 'var(--violet)' }} />
              <span style={{ fontSize: 12, color: 'var(--ink-3)', fontWeight: 500 }}>
                {blastIds.length > 0
                  ? `Live blast radius active (${blastIds.join(', ')}) — Click node to inspect`
                  : 'Click a service node to explore'}
              </span>
            </motion.div>
          )}

          {/* Edge legend */}
          <div style={{
            position: 'absolute', top: 20, right: 20,
            background: 'rgba(255,255,255,0.78)', backdropFilter: 'blur(12px)',
            border: '1px solid rgba(255,255,255,0.6)',
            borderRadius: 16, padding: '12px 16px',
            pointerEvents: 'none',
          }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ink-4)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 8 }}>
              Data Flow
            </div>
            {EDGES.map((e) => {
              const fromNode = SERVICE_NODES.find(n => n.id === e.from)!
              return (
                <div key={e.from + e.to} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <div style={{ width: 20, height: 2, background: fromNode.color, borderRadius: 1, opacity: 0.7 }} />
                  <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>{e.label}</span>
                </div>
              )
            })}
          </div>
        </div>

        {/* ── Node info panel ── */}
        <div style={{ padding: '0 4%', marginTop: 24 }}>
          <motion.div
            animate={{
              height: selectedId ? 'auto' : 0,
              opacity: selectedId ? 1 : 0,
            }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
            style={{ overflow: 'hidden' }}
          >
            {selectedNode && selectedInfo && (
              <div style={{
                background: 'white',
                border: `1px solid ${selectedNode.color}30`,
                borderRadius: 24,
                padding: '28px 32px',
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 32,
                boxShadow: `0 4px 32px ${selectedNode.color}12`,
              }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
                    <div style={{
                      width: 44, height: 44, borderRadius: 14,
                      background: selectedNode.colorLight,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      <div style={{ width: 16, height: 16, borderRadius: '50%', background: selectedNode.color }} />
                    </div>
                    <div>
                      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--ink)' }}>{selectedInfo.headline}</div>
                      <div style={{ fontSize: 12, fontFamily: 'ui-monospace, monospace', color: selectedNode.color, marginTop: 2 }}>
                        localhost:{selectedNode.port}
                      </div>
                    </div>
                    <button
                      onClick={() => setSelectedId(null)}
                      style={{
                        marginLeft: 'auto', background: 'var(--fog)', border: 'none',
                        borderRadius: 8, padding: '5px 10px', cursor: 'pointer',
                        fontSize: 11, color: 'var(--ink-3)', fontWeight: 600,
                      }}
                    >
                      ✕ Close
                    </button>
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-4)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 12 }}>
                    Key Properties
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {selectedInfo.facts.map((fact, i) => (
                      <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                        <div style={{ width: 5, height: 5, borderRadius: '50%', background: selectedNode.color, flexShrink: 0, marginTop: 5 }} />
                        <span style={{ fontSize: 13, color: 'var(--ink-3)', lineHeight: 1.5 }}>{fact}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </motion.div>
        </div>

        {/* ── Service Architecture pill row ── */}
        <div style={{ padding: '24px 4% 0', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
          {SERVICE_NODES.map((node, i) => (
            <div key={node.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {i > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <div style={{ width: 24, height: 1, background: 'var(--border)' }} />
                  <ArrowRight size={12} style={{ color: 'var(--ink-4)' }} />
                  <div style={{ width: 24, height: 1, background: 'var(--border)' }} />
                </div>
              )}
              <button
                onClick={() => setSelectedId(selectedId === node.id ? null : node.id)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '8px 16px', borderRadius: 999, cursor: 'pointer',
                  background: selectedId === node.id ? node.colorLight : 'white',
                  border: `1px solid ${selectedId === node.id ? node.color + '50' : blastIds.includes(node.id) ? '#dc2626' : 'var(--border)'}`,
                  transition: 'all 0.2s',
                  boxShadow: selectedId === node.id ? `0 2px 12px ${node.color}20` : 'none',
                }}
              >
                <div style={{ width: 8, height: 8, borderRadius: '50%', background: blastIds.includes(node.id) ? '#dc2626' : node.color }} />
                <span style={{ fontSize: 13, fontWeight: 600, color: selectedId === node.id ? node.color : 'var(--ink)' }}>
                  {node.label}
                </span>
                <span style={{ fontSize: 11, fontFamily: 'ui-monospace, monospace', color: 'var(--ink-4)' }}>
                  :{node.port}
                </span>
              </button>
            </div>
          ))}
        </div>
      </motion.div>

      {/* ── Pipeline Stage Grid ── */}
      <div ref={stagesRef} style={{ padding: '72px 8% 0', maxWidth: 1200 + 192, margin: '0 auto' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16 }}>
          {STAGES.map((stage, idx) => (
            <StageCard key={stage.step} stage={stage} idx={idx} />
          ))}
        </div>
      </div>
    </section>
  )
}
