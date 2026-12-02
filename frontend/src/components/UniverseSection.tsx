/**
 * UniverseSection.tsx
 * Section A — The DeployMind 3D Microservices Universe (light mode).
 * Full-width immersive 3D canvas with interactive nodes.
 */
import { Suspense, useState } from 'react'
import { motion } from 'framer-motion'
import { GitBranch, Loader2 } from 'lucide-react'
import UniverseCanvas from './UniverseCanvas'
import type { ServiceStatus } from '../lib/api'

function LoadingPlaceholder() {
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--ivory)' }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
        <Loader2 size={24} className="animate-spin" style={{ color: 'var(--ink-4)' }} />
        <span style={{ fontSize: 13, color: 'var(--ink-4)' }}>Loading 3D scene…</span>
      </div>
    </div>
  )
}

interface UniverseSectionProps {
  services: ServiceStatus[]
}

export default function UniverseSection({ services }: UniverseSectionProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [blastIds, setBlastIds] = useState<string[]>([])

  return (
    <section style={{ padding: '120px 8% 80px', background: 'var(--ivory)' }}>
      {/* Header */}
      <div style={{ maxWidth: 640, marginBottom: 56 }}>
        <span
          className="badge"
          style={{ background: 'white', color: 'var(--ink-3)', border: '1px solid var(--border)', marginBottom: 16 }}
        >
          <GitBranch size={9} />
          Service Architecture
        </span>
        <h2 className="text-heading" style={{ color: 'var(--ink)', marginBottom: 16 }}>
          Your microservices,{' '}
          <span className="text-grad-violet">beautifully mapped.</span>
        </h2>
        <p style={{ fontSize: 16, color: 'var(--ink-3)', lineHeight: 1.7 }}>
          Gateway routes all traffic to Task Service, which delegates processing to Worker Service.
          Interact with any node to explore its dependencies and health.
        </p>
      </div>

      {/* 3D canvas container */}
      <div
        style={{
          height: 540,
          borderRadius: 28,
          overflow: 'hidden',
          border: '1px solid var(--border)',
          background: 'white',
          boxShadow: '0 8px 48px rgba(0,0,0,0.06)',
          position: 'relative',
        }}
      >
        <Suspense fallback={<LoadingPlaceholder />}>
          <UniverseCanvas
            services={services}
            selectedId={selectedId}
            onSelect={(id) => {
              setSelectedId(id)
              if (!id) setBlastIds([])
            }}
            blastIds={blastIds}
          />
        </Suspense>

        {/* Interaction hint */}
        <div
          style={{
            position: 'absolute', bottom: 20, left: '50%', transform: 'translateX(-50%)',
            pointerEvents: 'none',
            padding: '7px 16px', borderRadius: 999,
            background: 'rgba(255,255,255,0.8)', backdropFilter: 'blur(10px)',
            border: '1px solid var(--border)',
            fontSize: 12, color: 'var(--ink-3)', whiteSpace: 'nowrap',
          }}
        >
          Click a node to inspect · Drag to orbit · Scroll to zoom
        </div>

        {/* Selected info overlay */}
        {selectedId && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            style={{
              position: 'absolute', top: 20, left: 20,
              background: 'white', borderRadius: 16,
              border: '1px solid var(--border)',
              padding: '14px 18px',
              boxShadow: '0 4px 20px rgba(0,0,0,0.08)',
              minWidth: 200,
            }}
          >
            <div style={{ fontSize: 11, color: 'var(--ink-4)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 6 }}>
              Selected Service
            </div>
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)' }}>
              {selectedId === 'gateway' ? 'Gateway' : selectedId === 'task_service' ? 'Task Service' : 'Worker Service'}
            </div>
            <div style={{ fontSize: 11, color: 'var(--ink-4)', marginTop: 4, fontFamily: 'monospace' }}>
              :{selectedId === 'gateway' ? 8000 : selectedId === 'task_service' ? 8001 : 8002}
            </div>

            <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
              <button
                onClick={() => {
                  const deps: Record<string, string[]> = {
                    gateway: ['gateway', 'task_service', 'worker_service'],
                    task_service: ['task_service', 'worker_service'],
                    worker_service: ['worker_service'],
                  }
                  setBlastIds(blastIds.length > 0 ? [] : (deps[selectedId] ?? []))
                }}
                style={{
                  fontSize: 11, padding: '5px 12px', borderRadius: 999,
                  background: blastIds.length > 0 ? '#fee2e2' : 'var(--violet-lt)',
                  color: blastIds.length > 0 ? '#dc2626' : 'var(--violet)',
                  border: `1px solid ${blastIds.length > 0 ? '#fca5a5' : 'var(--violet-mid)'}`,
                  cursor: 'pointer', fontWeight: 600,
                }}
              >
                {blastIds.length > 0 ? '✕ Clear blast' : '⚡ Blast radius'}
              </button>
              <button
                onClick={() => setSelectedId(null)}
                style={{
                  fontSize: 11, padding: '5px 12px', borderRadius: 999,
                  background: 'var(--ivory)', color: 'var(--ink-3)',
                  border: '1px solid var(--border)', cursor: 'pointer',
                }}
              >
                Close
              </button>
            </div>
          </motion.div>
        )}
      </div>

      {/* Service legend */}
      <div
        style={{
          display: 'flex', gap: 16, marginTop: 24, flexWrap: 'wrap',
          justifyContent: 'center',
        }}
      >
        {[
          { label: 'Gateway', color: '#7c3aed', port: 8000, desc: 'API entry point' },
          { label: 'Task Service', color: '#2563eb', port: 8001, desc: 'Task lifecycle' },
          { label: 'Worker Service', color: '#059669', port: 8002, desc: 'Task execution' },
        ].map((s) => {
          const svc = services.find((sv) =>
            sv.name.toLowerCase().includes(s.label.toLowerCase().split(' ')[0])
          )
          return (
            <div
              key={s.label}
              style={{
                display: 'flex', alignItems: 'center', gap: 10,
                padding: '10px 18px', borderRadius: 12,
                background: 'white', border: '1px solid var(--border)',
              }}
            >
              <div style={{ width: 10, height: 10, borderRadius: '50%', background: s.color }} />
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>{s.label}</div>
                <div style={{ fontSize: 11, color: 'var(--ink-4)' }}>:{s.port} · {s.desc}</div>
              </div>
              {svc && (
                <span
                  style={{
                    fontSize: 10, padding: '2px 8px', borderRadius: 999,
                    background: svc.healthy ? '#d1fae5' : '#fee2e2',
                    color: svc.healthy ? '#059669' : '#dc2626',
                    fontWeight: 600, letterSpacing: '0.06em',
                  }}
                >
                  {svc.healthy ? 'UP' : 'DOWN'}
                </span>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
