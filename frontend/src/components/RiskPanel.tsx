import { useMemo } from 'react'
import { motion } from 'framer-motion'
import { AlertTriangle, Shield, Zap } from 'lucide-react'

// Static risk model derived from actual backend logic
// (backend is a local Python pipeline module, not a live HTTP endpoint)
export interface RiskData {
  score: number
  level: 'LOW' | 'MEDIUM' | 'HIGH'
  factors: Array<{ name: string; points: number; description: string }>
  affectedServices: string[]
  decision: 'SAFE' | 'CANARY' | 'BLOCKED'
  reason: string
}

interface RiskPanelProps {
  risk: RiskData
}

const LEVEL_CONFIG = {
  LOW: { color: '#10b981', label: 'LOW RISK', Icon: Shield, ring: '#10b98133' },
  MEDIUM: { color: '#f59e0b', label: 'MEDIUM RISK', Icon: AlertTriangle, ring: '#f59e0b33' },
  HIGH: { color: '#f43f5e', label: 'HIGH RISK', Icon: Zap, ring: '#f43f5e33' },
}

const DECISION_CONFIG = {
  SAFE: { color: '#10b981', bg: '#10b98115', label: 'DEPLOY SAFE' },
  CANARY: { color: '#f59e0b', bg: '#f59e0b15', label: 'CANARY DEPLOY' },
  BLOCKED: { color: '#f43f5e', bg: '#f43f5e15', label: 'BLOCKED' },
}

export default function RiskPanel({ risk }: RiskPanelProps) {
  const cfg = LEVEL_CONFIG[risk.level]
  const dec = DECISION_CONFIG[risk.decision]
  const Icon = cfg.Icon

  // Arc SVG for risk dial
  const { strokeDasharray, strokeDashoffset } = useMemo(() => {
    const r = 60
    const circumference = 2 * Math.PI * r
    const fraction = risk.score / 100
    return {
      strokeDasharray: circumference,
      strokeDashoffset: circumference * (1 - fraction * 0.75),
    }
  }, [risk.score])

  return (
    <div className="glass-elevated rounded-2xl p-6 relative overflow-hidden">
      {/* Top accent */}
      <div
        className="absolute top-0 left-0 right-0 h-0.5"
        style={{ background: `linear-gradient(90deg, ${cfg.color}, transparent)` }}
      />

      <div className="flex items-start justify-between mb-6">
        <div>
          <p className="text-xs text-[var(--color-text-tertiary)] uppercase tracking-widest mb-1">
            Deployment Risk
          </p>
          <h3 className="text-lg font-semibold text-[var(--color-text-primary)]">
            Analysis
          </h3>
        </div>
        <div
          className="w-8 h-8 rounded-lg flex items-center justify-center"
          style={{ background: `${cfg.color}22` }}
        >
          <Icon size={15} style={{ color: cfg.color }} />
        </div>
      </div>

      {/* Risk dial */}
      <div className="flex flex-col items-center mb-6">
        <div className="relative">
          <svg width={152} height={152} className="-rotate-90">
            {/* Track */}
            <circle cx={76} cy={76} r={60} fill="none" stroke="#1e2a3d" strokeWidth={8} />
            {/* Arc fill */}
            <motion.circle
              cx={76}
              cy={76}
              r={60}
              fill="none"
              stroke={cfg.color}
              strokeWidth={8}
              strokeLinecap="round"
              strokeDasharray={strokeDasharray}
              initial={{ strokeDashoffset: strokeDasharray }}
              animate={{ strokeDashoffset }}
              transition={{ duration: 1.4, ease: 'easeOut' }}
              style={{ filter: `drop-shadow(0 0 8px ${cfg.color}88)` }}
            />
          </svg>
          {/* Center score */}
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <motion.span
              className="text-4xl font-bold"
              style={{ color: cfg.color }}
              initial={{ opacity: 0, scale: 0.5 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.6, delay: 0.4 }}
            >
              {risk.score}
            </motion.span>
            <span className="text-[10px] text-[var(--color-text-tertiary)] uppercase tracking-widest">
              /100
            </span>
          </div>
        </div>

        <span
          className="mt-2 text-xs font-semibold tracking-widest px-3 py-1 rounded-full"
          style={{ background: cfg.ring, color: cfg.color }}
        >
          {cfg.label}
        </span>
      </div>

      {/* Decision badge */}
      <div
        className="rounded-xl px-4 py-3 mb-5 flex items-center gap-3"
        style={{ background: dec.bg, border: `1px solid ${dec.color}30` }}
      >
        <div className="w-2 h-2 rounded-full" style={{ background: dec.color }} />
        <div>
          <p className="text-[10px] text-[var(--color-text-tertiary)] uppercase tracking-wider">
            Decision
          </p>
          <p className="text-sm font-semibold" style={{ color: dec.color }}>
            {dec.label}
          </p>
        </div>
      </div>

      {/* Reason */}
      {risk.reason && (
        <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed mb-5">
          {risk.reason}
        </p>
      )}

      {/* Contributing factors */}
      {risk.factors.length > 0 && (
        <div>
          <p className="text-[10px] text-[var(--color-text-tertiary)] uppercase tracking-widest mb-3">
            Contributing Factors
          </p>
          <div className="space-y-2">
            {risk.factors.map((f, i) => (
              <FactorBar key={i} factor={f} color={cfg.color} />
            ))}
          </div>
        </div>
      )}

      {/* Affected services */}
      {risk.affectedServices.length > 0 && (
        <div className="mt-5 pt-4 border-t border-[var(--color-border-subtle)]">
          <p className="text-[10px] text-[var(--color-text-tertiary)] uppercase tracking-widest mb-2">
            Affected Services
          </p>
          <div className="flex flex-wrap gap-1.5">
            {risk.affectedServices.map((s) => (
              <span
                key={s}
                className="text-[10px] px-2 py-0.5 rounded-full font-mono"
                style={{ background: `${cfg.color}18`, color: cfg.color }}
              >
                {s}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function FactorBar({
  factor,
  color,
}: {
  factor: { name: string; points: number; description: string }
  color: string
}) {
  const pct = Math.min((factor.points / 35) * 100, 100)
  return (
    <div>
      <div className="flex justify-between mb-1">
        <span className="text-[10px] text-[var(--color-text-secondary)]">{factor.name}</span>
        <span className="text-[10px] font-mono text-[var(--color-text-tertiary)]">
          +{factor.points}
        </span>
      </div>
      <div className="h-1 rounded-full bg-[var(--color-border)]">
        <motion.div
          className="h-full rounded-full"
          style={{ background: color }}
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.8, delay: 0.2 }}
        />
      </div>
    </div>
  )
}
