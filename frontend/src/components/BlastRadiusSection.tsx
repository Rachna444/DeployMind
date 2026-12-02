/**
 * BlastRadiusSection.tsx — Interactive dependency & blast radius visualization
 *
 * Dynamically renders arbitrary discovered service graphs from either DeployMind cluster
 * or uploaded ZIP / GitHub repository analyses using reverse-dependency propagation.
 */
import { useMemo, useRef, useState } from 'react'
import { motion, useInView } from 'framer-motion'
import { Zap } from 'lucide-react'
import type { AnalysisReport, DependencyGraphResult } from '../lib/api'

const CORE_POSITIONS: Record<string, { label: string; sub: string; color: string; cx: number; cy: number }> = {
  gateway: { label: 'Gateway', sub: ':8000', color: '#7c3aed', cx: 50, cy: 24 },
  task_service: { label: 'Task Service', sub: ':8001', color: '#2563eb', cx: 22, cy: 70 },
  worker_service: { label: 'Worker Service', sub: ':8002', color: '#059669', cx: 78, cy: 70 },
}

const NODE_PALETTE = ['#7c3aed', '#2563eb', '#059669', '#d97706', '#ec4899', '#0891b2']

const DEFAULT_GRAPH: Record<string, string[]> = {
  gateway: ['task_service'],
  task_service: ['worker_service'],
  worker_service: [],
}

function getReverseBlast(changedId: string, graph: Record<string, string[]>) {
  const reverse: Record<string, string[]> = {}
  Object.entries(graph).forEach(([caller, targets]) => {
    if (!reverse[caller]) reverse[caller] = []
    targets.forEach((t) => {
      if (!reverse[t]) reverse[t] = []
      if (!reverse[t].includes(caller)) reverse[t].push(caller)
    })
  })

  const direct = new Set<string>(reverse[changedId] ?? [])
  const indirect = new Set<string>()
  const visited = new Set<string>([changedId])
  const queue = Array.from(direct)

  while (queue.length) {
    const curr = queue.shift()!
    if (visited.has(curr)) continue
    visited.add(curr)
    if (!direct.has(curr)) indirect.add(curr)
    for (const caller of reverse[curr] ?? []) {
      if (!visited.has(caller)) queue.push(caller)
    }
  }

  return { direct, indirect, all: new Set([changedId, ...direct, ...indirect]) }
}

interface BlastRadiusSectionProps {
  analysis: AnalysisReport | null
  architecture: DependencyGraphResult | null
}

export default function BlastRadiusSection({ analysis, architecture }: BlastRadiusSectionProps) {
  const ref = useRef<HTMLElement>(null)
  const inView = useInView(ref, { once: true, amount: 0.05 })
  const [hovered, setHovered] = useState<string | null>(null)

  const { graph, nodes } = useMemo(() => {
    const raw = analysis?.dependency_graph?.graph ?? architecture?.graph ?? DEFAULT_GRAPH
    const rawServices = Array.from(
      new Set([
        ...(analysis?.dependency_graph?.services ?? architecture?.services ?? Object.keys(raw)),
        ...Object.keys(raw),
        ...Object.values(raw).flat(),
      ])
    ).slice(0, 12)

    const serviceIds = rawServices.length > 0 ? rawServices : Object.keys(DEFAULT_GRAPH)
    const isDefaultCore =
      serviceIds.length === 3 &&
      serviceIds.every((id) => id in CORE_POSITIONS)

    const nodeList = serviceIds.map((id, idx) => {
      if (isDefaultCore) {
        const c = CORE_POSITIONS[id]
        return { id, label: c.label, sub: c.sub, color: c.color, cx: c.cx, cy: c.cy }
      }
      // Clean circular layout centered at (50, 48) inside 100x95 viewBox
      if (serviceIds.length === 1) {
        return { id, label: id, sub: 'service', color: NODE_PALETTE[0], cx: 50, cy: 48 }
      }
      const angle = (idx / serviceIds.length) * Math.PI * 2 - Math.PI / 2
      const rx = serviceIds.length <= 4 ? 30 : 34
      const ry = serviceIds.length <= 4 ? 26 : 30
      return {
        id,
        label: id.length > 16 ? id.slice(0, 14) + '…' : id,
        sub: `${(raw[id] ?? []).length} dep(s)`,
        color: NODE_PALETTE[idx % NODE_PALETTE.length],
        cx: 50 + Math.cos(angle) * rx,
        cy: 47 + Math.sin(angle) * ry,
      }
    })

    const filteredGraph: Record<string, string[]> = {}
    const idSet = new Set(serviceIds)
    serviceIds.forEach((id) => {
      filteredGraph[id] = (raw[id] ?? []).filter((t) => idSet.has(t))
    })

    return { graph: filteredGraph, nodes: nodeList }
  }, [analysis, architecture])

  const activeImpact = useMemo(() => {
    if (hovered) {
      const rev = getReverseBlast(hovered, graph)
      return {
        source: 'hover' as const,
        changed: new Set([hovered]),
        direct: rev.direct,
        indirect: rev.indirect,
        chains: [] as string[],
        directCount: rev.direct.size,
        totalCount: rev.direct.size + rev.indirect.size,
      }
    }
    if (analysis?.blast_radius) {
      const cs = analysis.blast_radius.changed_service
      const changedArr = Array.isArray(cs) ? cs : [cs]
      return {
        source: 'backend' as const,
        changed: new Set(changedArr),
        direct: new Set(analysis.blast_radius.directly_affected_services),
        indirect: new Set(analysis.blast_radius.indirectly_affected_services),
        chains: analysis.blast_radius.dependency_chains,
        directCount: analysis.blast_radius.directly_affected_services.length,
        totalCount: analysis.blast_radius.total_affected_service_count,
      }
    }
    return null
  }, [hovered, graph, analysis])

  return (
    <section
      ref={ref}
      id="blast-radius"
      style={{ padding: '128px 8%', background: 'linear-gradient(170deg, #f5f3fb 0%, var(--ivory) 100%)', position: 'relative', overflow: 'hidden' }}
    >
      <div className="blob" style={{ width: 500, height: 500, top: '10%', left: '-5%', background: 'rgba(220,38,38,0.05)', animationDelay: '-6s' }} />

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 80, alignItems: 'center' }}>
        {/* ── Left copy ── */}
        <div>
          <motion.div initial={{ opacity: 0, y: 16 }} animate={inView ? { opacity: 1, y: 0 } : {}} style={{ marginBottom: 16 }}>
            <span className="badge" style={{ background: 'var(--red-lt)', color: 'var(--red)', border: '1px solid var(--blush)' }}>
              <Zap size={9} />
              Blast Radius &amp; Dependency Graph
            </span>
          </motion.div>
          <motion.h2
            initial={{ opacity: 0, y: 24 }} animate={inView ? { opacity: 1, y: 0 } : {}} transition={{ delay: 0.1 }}
            className="text-heading" style={{ color: 'var(--ink)', marginBottom: 20 }}
          >
            Trace every
            <br />
            <span className="text-grad-warm">upstream caller impact.</span>
          </motion.h2>
          <motion.p
            initial={{ opacity: 0, y: 16 }} animate={inView ? { opacity: 1, y: 0 } : {}} transition={{ delay: 0.18 }}
            className="text-body" style={{ maxWidth: 440, marginBottom: 32 }}
          >
            {analysis
              ? `Live BlastRadiusAnalyzer topology for ${analysis.project_overview?.project_name || 'current deployment'} (${nodes.length} service node${nodes.length === 1 ? '' : 's'}). Hover any node to inspect upstream paths.`
              : 'Hover any service node to inspect upstream callers, or analyze a ZIP, GitHub PR, or diff above to map custom project dependencies.'}
          </motion.p>

          {/* Stats */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 24 }}>
            {[
              { label: 'Direct Callers Affected', val: activeImpact ? activeImpact.directCount : '—', color: 'var(--amber)' },
              { label: 'Total Services Impacted', val: activeImpact ? activeImpact.totalCount : '—', color: 'var(--red)' },
            ].map((s) => (
              <div key={s.label} className="card" style={{ padding: '18px 20px' }}>
                <div style={{ fontSize: 34, fontWeight: 900, color: s.color, letterSpacing: '-0.04em', lineHeight: 1 }}>
                  {s.val.toString()}
                </div>
                <div className="text-label" style={{ marginTop: 6 }}>{s.label}</div>
              </div>
            ))}
          </div>

          {activeImpact && (
            <motion.div
              initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
              className="card"
              style={{ padding: '16px 20px' }}
            >
              <div className="text-label" style={{ marginBottom: 10 }}>
                {activeImpact.source === 'backend' ? 'Backend Dependency Chains' : 'Simulated Caller Impact'}
              </div>
              {activeImpact.chains.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {activeImpact.chains.map((chain) => (
                    <div key={chain} style={{ fontFamily: 'monospace', fontSize: 13, color: 'var(--ink-2)' }}>
                      {chain}
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--ink-3)' }}>
                  {activeImpact.totalCount === 0
                    ? `No upstream service callers depend on ${Array.from(activeImpact.changed).join(', ')}.`
                    : `Direct: ${Array.from(activeImpact.direct).join(', ') || 'none'} · Indirect: ${Array.from(activeImpact.indirect).join(', ') || 'none'}`}
                </div>
              )}
            </motion.div>
          )}
        </div>

        {/* ── Right: Dynamic SVG dependency map ── */}
        <motion.div
          initial={{ opacity: 0, scale: 0.9, rotateY: 8 }}
          animate={inView ? { opacity: 1, scale: 1, rotateY: 0 } : {}}
          transition={{ delay: 0.2, type: 'spring', stiffness: 70, damping: 15 }}
          className="card-float"
          style={{ padding: '40px 32px', aspectRatio: '1 / 0.88', perspective: '1000px' }}
        >
          <svg viewBox="0 0 100 95" style={{ width: '100%', height: '100%', overflow: 'visible' }}>
            {Object.entries(graph).flatMap(([from, tos]) =>
              tos.map((to) => {
                const fN = nodes.find((n) => n.id === from)
                const tN = nodes.find((n) => n.id === to)
                if (!fN || !tN) return null
                const allHighlighted = activeImpact
                  ? new Set([...activeImpact.changed, ...activeImpact.direct, ...activeImpact.indirect])
                  : new Set<string>()
                const isHl = allHighlighted.has(from) && allHighlighted.has(to)
                return (
                  <g key={`${from}->${to}`}>
                    <line
                      x1={fN.cx} y1={fN.cy} x2={tN.cx} y2={tN.cy}
                      stroke={isHl ? '#dc2626' : '#d4d2de'}
                      strokeWidth={isHl ? 1.4 : 0.7}
                      style={{ transition: 'all 0.4s ease' }}
                    />
                    {isHl && (
                      <line
                        x1={fN.cx} y1={fN.cy} x2={tN.cx} y2={tN.cy}
                        stroke="#dc2626"
                        strokeWidth={1.4}
                        strokeDasharray="4 8"
                        className="flow-line"
                        opacity={0.75}
                      />
                    )}
                    <circle
                      cx={(fN.cx + tN.cx) / 2}
                      cy={(fN.cy + tN.cy) / 2}
                      r={isHl ? 1.2 : 0.8}
                      fill={isHl ? '#dc2626' : '#c4c2d0'}
                      style={{ transition: 'all 0.4s ease' }}
                    />
                  </g>
                )
              })
            )}

            {nodes.map((n) => {
              const isChanged = activeImpact?.changed.has(n.id) ?? false
              const isDirect = activeImpact?.direct.has(n.id) ?? false
              const isIndirect = activeImpact?.indirect.has(n.id) ?? false
              const isActive = isChanged || isDirect || isIndirect
              const nodeColor = isIndirect ? '#dc2626' : isDirect ? '#d97706' : n.color
              const r = isChanged ? 8.0 : isActive ? 7.0 : nodes.length > 5 ? 5.2 : 6.5

              return (
                <g
                  key={n.id}
                  transform={`translate(${n.cx}, ${n.cy})`}
                  onMouseEnter={() => setHovered(n.id)}
                  onMouseLeave={() => setHovered(null)}
                  style={{ cursor: 'pointer' }}
                >
                  <circle
                    r={isActive ? 12 : 8.5}
                    fill={nodeColor}
                    opacity={isActive ? 0.12 : 0.04}
                    style={{ transition: 'all 0.4s ease' }}
                  />
                  <circle
                    r={r}
                    fill={isActive ? nodeColor : 'white'}
                    stroke={nodeColor}
                    strokeWidth={1.4}
                    style={{
                      transition: 'all 0.35s ease',
                      filter: isActive ? `drop-shadow(0 0 5px ${nodeColor}66)` : undefined,
                    }}
                  />
                  <circle r={nodes.length > 5 ? 1.9 : 2.5} fill={isActive ? 'white' : nodeColor} style={{ transition: 'fill 0.3s' }} />

                  <text textAnchor="middle" dy={nodes.length > 5 ? 11.2 : 14.2} fontSize={nodes.length > 5 ? 2.9 : 3.4}
                    fontFamily="Inter, system-ui" fontWeight={600}
                    fill={isActive ? nodeColor : '#38364a'}
                    style={{ transition: 'fill 0.3s' }}
                  >
                    {n.label}
                  </text>
                  <text textAnchor="middle" dy={nodes.length > 5 ? 14.8 : 18.4} fontSize={2.4}
                    fontFamily="monospace" fill="#9896a8"
                  >
                    {n.sub}
                  </text>
                </g>
              )
            })}
          </svg>

          <div style={{ display: 'flex', gap: 16, justifyContent: 'center', marginTop: 20, flexWrap: 'wrap' }}>
            {[
              { color: '#7c3aed', label: 'Changed service' },
              { color: '#d97706', label: 'Direct impact' },
              { color: '#dc2626', label: 'Indirect impact' },
            ].map((l) => (
              <div key={l.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div style={{ width: 7, height: 7, borderRadius: '50%', background: l.color }} />
                <span className="text-label" style={{ fontSize: 10 }}>{l.label}</span>
              </div>
            ))}
          </div>
        </motion.div>
      </div>
    </section>
  )
}
