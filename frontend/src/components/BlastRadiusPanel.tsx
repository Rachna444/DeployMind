import { GitBranch, Shield, Info } from 'lucide-react'
import { SERVICE_NODES } from './UniverseCanvas'
import clsx from 'clsx'

interface BlastRadiusPanelProps {
  selectedId: string | null
  blastIds: string[]
  onHighlight: (ids: string[]) => void
}

// Static dependency graph derived from actual codebase analysis
// gateway → task_service (HTTP proxy)
// task_service → worker_service (POST /process)
const DEP_GRAPH: Record<string, string[]> = {
  gateway: ['task_service'],
  task_service: ['worker_service'],
  worker_service: [],
}

function getBlastRadius(serviceId: string): {
  direct: string[]
  indirect: string[]
  chains: string[]
} {
  const direct: string[] = []
  const indirect: string[] = []
  const chains: string[] = []

  // BFS
  const queue = [serviceId]
  const visited = new Set<string>()
  visited.add(serviceId)
  let depth = 0

  while (queue.length > 0 && depth < 10) {
    const level: string[] = []
    for (const _ of [...queue]) {
      const curr = queue.shift()!
      const deps = DEP_GRAPH[curr] ?? []
      for (const dep of deps) {
        if (!visited.has(dep)) {
          visited.add(dep)
          level.push(dep)
          if (depth === 0) direct.push(dep)
          else indirect.push(dep)
          chains.push(`${serviceId} → ${dep}`)
          queue.push(dep)
        }
      }
    }
    depth++
  }

  return { direct, indirect, chains }
}

export default function BlastRadiusPanel({
  selectedId,
  blastIds,
  onHighlight,
}: BlastRadiusPanelProps) {
  const blast = selectedId ? getBlastRadius(selectedId) : null
  const selectedNode = SERVICE_NODES.find((n) => n.id === selectedId)

  if (!selectedId || !blast) {
    return (
      <div className="glass rounded-2xl p-5 relative overflow-hidden">
        <div className="flex items-center gap-2 mb-3">
          <GitBranch size={14} className="text-[var(--color-text-muted)]" />
          <p className="text-xs text-[var(--color-text-tertiary)] uppercase tracking-widest">
            Blast Radius
          </p>
        </div>
        <div className="flex items-start gap-2 mt-3">
          <Info size={12} className="text-[var(--color-text-muted)] mt-0.5 flex-shrink-0" />
          <p className="text-xs text-[var(--color-text-muted)]">
            Click a node in the universe to analyze its dependency blast radius.
          </p>
        </div>
      </div>
    )
  }

  const totalAffected = blast.direct.length + blast.indirect.length

  const handleAnalyze = () => {
    const all = [selectedId, ...blast.direct, ...blast.indirect]
    onHighlight(blastIds.length > 0 ? [] : all)
  }

  return (
    <div className="glass-elevated rounded-2xl p-5 relative overflow-hidden">
      {/* Accent bar */}
      <div
        className="absolute top-0 left-0 right-0 h-0.5"
        style={{ background: `linear-gradient(90deg, #f43f5e, transparent)` }}
      />

      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <GitBranch size={14} className="text-[#f43f5e]" />
          <p className="text-xs text-[var(--color-text-tertiary)] uppercase tracking-widest">
            Blast Radius
          </p>
        </div>
        <button
          onClick={handleAnalyze}
          className={clsx(
            'text-[10px] px-2.5 py-1 rounded-full transition-all',
            blastIds.length > 0
              ? 'bg-[#f43f5e20] text-[#f43f5e] border border-[#f43f5e30]'
              : 'bg-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface)]'
          )}
        >
          {blastIds.length > 0 ? '✕ Clear' : '⚡ Analyze'}
        </button>
      </div>

      {/* Changed service */}
      <div className="mb-4">
        <p className="text-[10px] text-[var(--color-text-muted)] mb-1.5">Changed Service</p>
        <div
          className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium"
          style={{
            background: `${selectedNode?.color}18`,
            border: `1px solid ${selectedNode?.color}30`,
            color: selectedNode?.color,
          }}
        >
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: selectedNode?.color }} />
          {selectedNode?.label}
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-2 mb-4">
        <StatCard label="Direct" value={blast.direct.length} color="#f59e0b" />
        <StatCard label="Indirect" value={blast.indirect.length} color="#f43f5e" />
      </div>

      {/* Direct affected */}
      {blast.direct.length > 0 && (
        <div className="mb-3">
          <p className="text-[10px] text-[var(--color-text-muted)] mb-1.5">Direct Impact</p>
          <div className="flex flex-wrap gap-1.5">
            {blast.direct.map((id) => {
              const node = SERVICE_NODES.find((n) => n.id === id)
              return (
                <span
                  key={id}
                  className="text-[10px] px-2 py-0.5 rounded-full font-mono"
                  style={{ background: `${node?.color ?? '#f59e0b'}18`, color: node?.color ?? '#f59e0b' }}
                >
                  {node?.label ?? id}
                </span>
              )
            })}
          </div>
        </div>
      )}

      {/* Dependency chains */}
      {blast.chains.length > 0 && (
        <div>
          <p className="text-[10px] text-[var(--color-text-muted)] mb-1.5">Dependency Chains</p>
          <div className="space-y-1">
            {blast.chains.map((chain, i) => (
              <p key={i} className="text-[10px] font-mono text-[var(--color-text-tertiary)]">
                {chain}
              </p>
            ))}
          </div>
        </div>
      )}

      {totalAffected === 0 && (
        <div className="flex items-center gap-2 mt-2">
          <Shield size={12} className="text-[#10b981]" />
          <p className="text-xs text-[#10b981]">No downstream services affected.</p>
        </div>
      )}
    </div>
  )
}

function StatCard({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div
      className="rounded-lg px-3 py-2 text-center"
      style={{ background: `${color}12`, border: `1px solid ${color}25` }}
    >
      <p className="text-lg font-bold" style={{ color }}>
        {value}
      </p>
      <p className="text-[9px] text-[var(--color-text-muted)] uppercase tracking-wider">
        {label}
      </p>
    </div>
  )
}
