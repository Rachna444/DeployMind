/**
 * TasksSection.tsx — Section F: Live microservice health & task queue
 * Fixes service name matching (case-insensitive) and exposes real API errors.
 */
import { useRef, useState } from 'react'
import { motion, useInView } from 'framer-motion'
import { Layers, ChevronRight, Wifi, WifiOff, Plus, Loader2, CheckCircle2, Clock, AlertCircle } from 'lucide-react'
import { extractApiError, type ServiceStatus, type Task } from '../lib/api'
import { useTasks } from '../hooks/useTasks'

interface TasksSectionProps {
  services: ServiceStatus[]
}

const SERVICES_CFG = [
  {
    id: 'gateway',
    label: 'Gateway',
    port: ':8000',
    description: 'Entry point. Proxies task operations and serves /analyze pipeline.',
    color: 'var(--violet)',
    bg: 'var(--violet-lt)',
  },
  {
    id: 'task_service',
    label: 'Task Service',
    port: ':8001',
    description: 'Manages task lifecycle and forwards processing jobs to Worker Service.',
    color: 'var(--blue)',
    bg: 'var(--blue-lt)',
  },
  {
    id: 'worker_service',
    label: 'Worker Service',
    port: ':8002',
    description: 'Executes tasks via POST /process and sets status to completed.',
    color: 'var(--green)',
    bg: 'var(--green-lt)',
  },
]

function ServiceBadge({ svc, status }: { svc: typeof SERVICES_CFG[0]; status?: ServiceStatus }) {
  const isHealthy = status?.healthy ?? false
  return (
    <div style={{
      flex: 1,
      background: 'white',
      border: '1px solid var(--border)',
      borderRadius: 16,
      padding: '20px',
      boxShadow: '0 2px 12px rgba(0,0,0,0.04)',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <div style={{
          width: 36, height: 36, borderRadius: 10,
          background: svc.bg, display: 'flex',
          alignItems: 'center', justifyContent: 'center',
        }}>
          <Layers size={16} style={{ color: svc.color }} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {isHealthy
            ? <Wifi size={12} style={{ color: 'var(--green)' }} />
            : <WifiOff size={12} style={{ color: 'var(--ink-4)' }} />}
          <span style={{ fontSize: 11, fontWeight: 600, color: isHealthy ? 'var(--green)' : 'var(--ink-4)' }}>
            {isHealthy ? `Online${status?.latency ? ` (${status.latency}ms)` : ''}` : 'Offline'}
          </span>
        </div>
      </div>
      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)', marginBottom: 4 }}>
        {svc.label}
      </div>
      <div style={{ fontSize: 12, fontFamily: 'ui-monospace, monospace', color: svc.color, marginBottom: 8 }}>
        {svc.port}
      </div>
      <p style={{ fontSize: 12, color: 'var(--ink-3)', lineHeight: 1.5 }}>
        {svc.description}
      </p>
    </div>
  )
}

function TaskStatusIcon({ status }: { status: Task['status'] }) {
  if (status === 'completed') return <CheckCircle2 size={14} style={{ color: 'var(--green)' }} />
  return <Clock size={14} style={{ color: 'var(--amber)' }} />
}

function TaskRow({ task, onProcess, processing }: {
  task: Task
  onProcess: (id: string) => void
  processing: boolean
}) {
  const statusColor = task.status === 'completed' ? 'var(--green)' : 'var(--amber)'
  const statusBg = task.status === 'completed' ? 'var(--green-lt)' : 'var(--amber-lt)'

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      style={{
        display: 'flex', alignItems: 'center', gap: 14,
        padding: '14px 20px',
        borderBottom: '1px solid var(--border-soft)',
      }}
    >
      <TaskStatusIcon status={task.status} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)', marginBottom: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {task.title}
        </div>
        <div style={{ fontSize: 11, fontFamily: 'ui-monospace, monospace', color: 'var(--ink-4)' }}>
          {task.id.slice(0, 8)}…
        </div>
      </div>
      <div style={{
        padding: '4px 10px', borderRadius: 999,
        background: statusBg, fontSize: 11, fontWeight: 700,
        color: statusColor, letterSpacing: '0.03em',
        textTransform: 'uppercase',
      }}>
        {task.status}
      </div>
      {task.status === 'pending' && (
        <button
          onClick={() => onProcess(task.id)}
          disabled={processing}
          style={{
            display: 'flex', alignItems: 'center', gap: 5,
            padding: '6px 12px', borderRadius: 8, cursor: 'pointer',
            background: 'var(--violet)', color: 'white',
            border: 'none', fontSize: 12, fontWeight: 600,
            opacity: processing ? 0.5 : 1, transition: 'opacity 0.2s',
          }}
        >
          {processing ? <Loader2 size={12} className="animate-spin" /> : <ChevronRight size={12} />}
          Run
        </button>
      )}
    </motion.div>
  )
}

function TasksPanel() {
  const { tasks, loading, error, createTask, processTask } = useTasks()
  const [creating, setCreating] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [processingId, setProcessingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const handleCreate = async () => {
    if (!newTitle.trim()) return
    setCreating(true)
    setActionError(null)
    try {
      await createTask(newTitle.trim(), { created_at: new Date().toISOString() })
      setNewTitle('')
    } catch (err) {
      setActionError(extractApiError(err, 'Failed to create task'))
    } finally {
      setCreating(false)
    }
  }

  const handleProcess = async (id: string) => {
    setProcessingId(id)
    setActionError(null)
    try {
      await processTask(id)
    } catch (err) {
      setActionError(extractApiError(err, 'Failed to process task'))
    } finally {
      setProcessingId(null)
    }
  }

  const visibleError = actionError || error

  return (
    <div style={{
      background: 'white',
      border: '1px solid var(--border)',
      borderRadius: 24,
      overflow: 'hidden',
      boxShadow: '0 4px 32px rgba(0,0,0,0.06)',
    }}>
      <div style={{
        padding: '20px 24px',
        borderBottom: '1px solid var(--border)',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      }}>
        <div>
          <div style={{ fontSize: 11, color: 'var(--ink-4)', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 2 }}>
            Task Queue
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--ink)' }}>
            {loading ? 'Loading…' : `${tasks.length} Task${tasks.length !== 1 ? 's' : ''}`}
          </div>
        </div>
        {visibleError && (
          <span style={{
            fontSize: 11, color: 'var(--red)', background: 'var(--red-lt)',
            padding: '5px 10px', borderRadius: 999, fontWeight: 600,
          }}>
            Connection Error
          </span>
        )}
      </div>

      {visibleError && (
        <div
          role="alert"
          style={{
            padding: '12px 24px',
            background: 'var(--red-lt)',
            borderBottom: '1px solid #fca5a5',
            color: 'var(--red)',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <AlertCircle size={14} style={{ flexShrink: 0 }} />
          <span>{visibleError}</span>
        </div>
      )}

      <div style={{ padding: '16px 24px', borderBottom: '1px solid var(--border-soft)', display: 'flex', gap: 10 }}>
        <input
          type="text"
          value={newTitle}
          onChange={e => setNewTitle(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleCreate()}
          placeholder="New task title…"
          style={{
            flex: 1, padding: '10px 14px', borderRadius: 10,
            border: '1px solid var(--border)', fontSize: 14,
            color: 'var(--ink)', background: 'var(--pearl)',
            outline: 'none', fontFamily: 'inherit',
          }}
        />
        <button
          onClick={handleCreate}
          disabled={creating || !newTitle.trim()}
          style={{
            padding: '10px 16px', borderRadius: 10,
            background: 'var(--violet)', color: 'white',
            border: 'none', cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: 6,
            fontSize: 13, fontWeight: 600,
            opacity: creating || !newTitle.trim() ? 0.5 : 1,
            transition: 'opacity 0.2s',
          }}
        >
          {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
          Add
        </button>
      </div>

      <div style={{ maxHeight: 420, overflowY: 'auto' }}>
        {loading && (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--ink-4)' }}>
            <Loader2 size={20} className="animate-spin" style={{ margin: '0 auto 8px' }} />
            <p style={{ fontSize: 13 }}>Loading tasks…</p>
          </div>
        )}
        {!loading && tasks.length === 0 && (
          <div style={{ padding: 40, textAlign: 'center' }}>
            <p style={{ fontSize: 14, color: 'var(--ink-4)' }}>
              {visibleError ? 'Unable to load tasks while backend is unreachable.' : 'No tasks yet. Create one above.'}
            </p>
          </div>
        )}
        {!loading && tasks.map(task => (
          <TaskRow
            key={task.id}
            task={task}
            onProcess={handleProcess}
            processing={processingId === task.id}
          />
        ))}
      </div>
    </div>
  )
}

export default function TasksSection({ services }: TasksSectionProps) {
  const ref = useRef<HTMLElement>(null)
  const inView = useInView(ref, { once: true, amount: 0.05 })

  return (
    <section ref={ref} style={{ padding: '120px 8%', background: 'var(--pearl)' }}>
      <div style={{ maxWidth: 1200, margin: '0 auto' }}>

        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 40, marginBottom: 64, flexWrap: 'wrap' }}>
          <div style={{ maxWidth: 500 }}>
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={inView ? { opacity: 1, y: 0 } : {}}
              style={{ marginBottom: 18 }}
            >
              <span className="badge" style={{ background: 'var(--violet-lt)', color: 'var(--violet)', border: '1px solid var(--violet-mid)' }}>
                <Layers size={9} />
                Live Backend
              </span>
            </motion.div>

            <motion.h2
              className="text-heading"
              initial={{ opacity: 0, y: 22 }}
              animate={inView ? { opacity: 1, y: 0 } : {}}
              transition={{ delay: 0.1 }}
              style={{ color: 'var(--ink)', marginBottom: 18 }}
            >
              Real task management,<br />
              <span style={{ background: 'linear-gradient(135deg, var(--violet) 0%, var(--blue) 100%)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                live microservices.
              </span>
            </motion.h2>

            <motion.p
              initial={{ opacity: 0, y: 16 }}
              animate={inView ? { opacity: 1, y: 0 } : {}}
              transition={{ delay: 0.18 }}
              style={{ fontSize: 16, color: 'var(--ink-3)', lineHeight: 1.75 }}
            >
              Tasks flow through the full Gateway → Task Service → Worker Service pipeline. Create a task, trigger processing and watch it move from pending to completed.
            </motion.p>
          </div>

          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={inView ? { opacity: 1, x: 0 } : {}}
            transition={{ delay: 0.24 }}
            style={{
              display: 'flex', alignItems: 'center', gap: 8,
              background: 'white', border: '1px solid var(--border)',
              borderRadius: 16, padding: '14px 20px',
              boxShadow: '0 2px 12px rgba(0,0,0,0.04)',
            }}
          >
            {SERVICES_CFG.map((s, i) => (
              <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {i > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <div style={{ width: 16, height: 1, background: 'var(--border)' }} />
                    <ChevronRight size={12} style={{ color: 'var(--ink-4)' }} />
                    <div style={{ width: 16, height: 1, background: 'var(--border)' }} />
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div style={{
                    width: 8, height: 8, borderRadius: '50%', background: s.color,
                    boxShadow: `0 0 6px ${s.color}60`,
                  }} />
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)' }}>{s.label}</span>
                  <span style={{ fontSize: 11, fontFamily: 'ui-monospace, monospace', color: s.color }}>{s.port}</span>
                </div>
              </div>
            ))}
          </motion.div>
        </div>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={inView ? { opacity: 1, y: 0 } : {}}
          transition={{ delay: 0.28 }}
          style={{ display: 'flex', gap: 16, marginBottom: 40, flexWrap: 'wrap' }}
        >
          {SERVICES_CFG.map((svc, i) => {
            const status = services.find(
              s => s.name.toLowerCase() === svc.label.toLowerCase() || s.name.toLowerCase().includes(svc.id.split('_')[0])
            )
            return (
              <motion.div
                key={svc.id}
                initial={{ opacity: 0, y: 16 }}
                animate={inView ? { opacity: 1, y: 0 } : {}}
                transition={{ delay: 0.3 + i * 0.1 }}
                style={{ flex: 1, minWidth: 200 }}
              >
                <ServiceBadge svc={svc} status={status} />
              </motion.div>
            )
          })}
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={inView ? { opacity: 1, y: 0 } : {}}
          transition={{ delay: 0.42 }}
        >
          <TasksPanel />
        </motion.div>

      </div>
    </section>
  )
}
