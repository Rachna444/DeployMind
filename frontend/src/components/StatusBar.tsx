import { Zap, Cpu, Server } from 'lucide-react'
import type { ServiceStatus } from '../lib/api'
import clsx from 'clsx'

const SERVICE_META = [
  { key: 'gateway', label: 'Gateway', Icon: Zap, color: '#8b5cf6' },
  { key: 'task_service', label: 'Task Service', Icon: Cpu, color: '#06b6d4' },
  { key: 'worker_service', label: 'Worker Service', Icon: Server, color: '#10b981' },
]

interface StatusBarProps {
  services: ServiceStatus[]
  loading: boolean
}

export default function StatusBar({ services, loading }: StatusBarProps) {
  const statusMap: Record<string, ServiceStatus> = {}
  services.forEach((s) => {
    const key = s.name === 'Gateway' ? 'gateway' : s.name === 'Task Service' ? 'task_service' : 'worker_service'
    statusMap[key] = s
  })

  const allHealthy = services.length > 0 && services.every((s) => s.healthy)
  const anyHealthy = services.some((s) => s.healthy)

  return (
    <div className="flex items-center gap-6 flex-wrap">
      {/* System status */}
      <div className="flex items-center gap-2">
        <div className={clsx(
          'w-2 h-2 rounded-full',
          loading ? 'bg-[var(--color-text-muted)] animate-pulse' :
          allHealthy ? 'bg-[#10b981]' :
          anyHealthy ? 'bg-[#f59e0b]' : 'bg-[#f43f5e]'
        )} />
        <span className="text-[11px] text-[var(--color-text-tertiary)] font-medium">
          {loading ? 'Checking…' : allHealthy ? 'All Systems Nominal' : anyHealthy ? 'Partial Degradation' : 'Services Offline'}
        </span>
      </div>

      {/* Divider */}
      <div className="h-3 w-px bg-[var(--color-border)]" />

      {/* Per-service dots */}
      {SERVICE_META.map(({ key, label, color }) => {
        const s = statusMap[key]
        const healthy = s?.healthy
        return (
          <div key={key} className="flex items-center gap-2 group">
            <div className="relative">
              <div
                className={clsx('w-1.5 h-1.5 rounded-full transition-all', !loading && healthy && 'animate-pulse')}
                style={{
                  background: loading ? '#334155' : healthy ? color : '#f43f5e',
                  boxShadow: !loading && healthy ? `0 0 6px ${color}` : undefined,
                }}
              />
            </div>
            <span className="text-[11px] text-[var(--color-text-muted)] group-hover:text-[var(--color-text-secondary)] transition-colors">
              {label}
            </span>
            {s?.latency !== undefined && (
              <span className="text-[10px] text-[var(--color-text-muted)] font-mono">
                {s.latency}ms
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}
