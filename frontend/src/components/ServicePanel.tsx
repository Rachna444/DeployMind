import { motion, AnimatePresence } from 'framer-motion'
import { SERVICE_NODES } from './UniverseCanvas'
import type { ServiceStatus } from '../lib/api'
import { Activity, Cpu, Server, Zap } from 'lucide-react'

const iconMap: Record<string, React.ElementType> = {
  gateway: Zap,
  task_service: Cpu,
  worker_service: Server,
}

interface ServicePanelProps {
  selectedId: string | null
  services: ServiceStatus[]
  onClose: () => void
}

export default function ServicePanel({ selectedId, services, onClose }: ServicePanelProps) {
  const node = SERVICE_NODES.find((n) => n.id === selectedId)
  const statusMap: Record<string, ServiceStatus> = {}
  services.forEach((s) => {
    const key = s.name === 'Gateway' ? 'gateway' : s.name === 'Task Service' ? 'task_service' : 'worker_service'
    statusMap[key] = s
  })
  const status = selectedId ? statusMap[selectedId] : null
  const Icon = selectedId ? iconMap[selectedId] : Activity

  return (
    <AnimatePresence>
      {selectedId && node && (
        <motion.div
          key={selectedId}
          initial={{ opacity: 0, x: 24, scale: 0.96 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 24, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 300, damping: 30 }}
          className="glass-elevated rounded-2xl p-6 w-72 relative overflow-hidden"
        >
          {/* Color accent bar */}
          <div
            className="absolute top-0 left-0 right-0 h-0.5"
            style={{ background: `linear-gradient(90deg, ${node.color}, transparent)` }}
          />

          {/* Close */}
          <button
            onClick={onClose}
            className="absolute top-4 right-4 text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)] transition-colors"
          >
            ✕
          </button>

          {/* Icon */}
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center mb-4"
            style={{ background: `${node.color}22`, border: `1px solid ${node.color}44` }}
          >
            <Icon size={18} style={{ color: node.color }} />
          </div>

          <p className="text-xs text-[var(--color-text-tertiary)] uppercase tracking-widest mb-1">
            {node.description}
          </p>
          <h3 className="text-xl font-semibold text-[var(--color-text-primary)] mb-4">
            {node.label}
          </h3>

          {/* Status */}
          <div className="space-y-2.5">
            <Row label="Port" value={`:${node.port}`} />
            <Row
              label="Health"
              value={
                status === null ? '—' : status.healthy ? 'Healthy' : 'Unreachable'
              }
              valueColor={status?.healthy ? '#10b981' : status ? '#f43f5e' : undefined}
            />
            {status?.latency !== undefined && (
              <Row label="Latency" value={`${status.latency}ms`} />
            )}
          </div>

          {/* Service role description */}
          <div className="mt-5 pt-4 border-t border-[var(--color-border-subtle)]">
            <p className="text-xs text-[var(--color-text-tertiary)] leading-relaxed">
              {selectedId === 'gateway' &&
                'Routes all incoming requests. Proxies tasks to Task Service. Central traffic hub.'}
              {selectedId === 'task_service' &&
                'Manages task lifecycle — creation, storage, and processing delegation to Worker Service.'}
              {selectedId === 'worker_service' &&
                'Executes task processing logic. Final stage in the pipeline chain.'}
            </p>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Row({
  label,
  value,
  valueColor,
}: {
  label: string
  value: string
  valueColor?: string
}) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-xs text-[var(--color-text-tertiary)]">{label}</span>
      <span
        className="text-xs font-mono font-medium"
        style={{ color: valueColor ?? 'var(--color-text-secondary)' }}
      >
        {value}
      </span>
    </div>
  )
}
