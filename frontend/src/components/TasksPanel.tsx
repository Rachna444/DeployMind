import { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Plus, Loader2, CheckCircle2, XCircle, Clock, ChevronRight } from 'lucide-react'
import { useTasks } from '../hooks/useTasks'
import type { Task } from '../lib/api'
import clsx from 'clsx'

export default function TasksPanel() {
  const { tasks, loading, error, createTask, processTask } = useTasks()
  const [creating, setCreating] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [processing, setProcessing] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)

  const handleCreate = async () => {
    if (!newTitle.trim()) return
    setCreating(true)
    try {
      await createTask(newTitle.trim(), { created_at: new Date().toISOString() })
      setNewTitle('')
    } catch {
      // silent
    } finally {
      setCreating(false)
    }
  }

  const handleProcess = async (taskId: string) => {
    setProcessing(taskId)
    try {
      await processTask(taskId)
    } finally {
      setProcessing(null)
    }
  }

  return (
    <div className="glass-elevated rounded-2xl overflow-hidden relative">
      {/* Header */}
      <div className="px-5 py-4 flex items-center justify-between border-b border-[var(--color-border-subtle)]">
        <div>
          <p className="text-[10px] text-[var(--color-text-tertiary)] uppercase tracking-widest">
            Task Queue
          </p>
          <h3 className="text-base font-semibold text-[var(--color-text-primary)] mt-0.5">
            {tasks.length} Task{tasks.length !== 1 ? 's' : ''}
          </h3>
        </div>
        {error && (
          <span className="text-[10px] text-[#f43f5e] bg-[#f43f5e15] px-2 py-1 rounded-full">
            Backend offline
          </span>
        )}
      </div>

      {/* Create task input */}
      <div className="px-5 py-3 border-b border-[var(--color-border-subtle)]">
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="New task title…"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
            className="flex-1 bg-[var(--color-border-subtle)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-xs text-[var(--color-text-primary)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[#8b5cf6] transition-colors"
          />
          <button
            onClick={handleCreate}
            disabled={creating || !newTitle.trim()}
            className="px-3 py-2 rounded-lg text-xs font-medium transition-all disabled:opacity-40 flex items-center gap-1.5"
            style={{ background: '#8b5cf620', color: '#a78bfa', border: '1px solid #8b5cf640' }}
          >
            {creating ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
            Create
          </button>
        </div>
      </div>

      {/* Task list */}
      <div className="max-h-72 overflow-y-auto">
        {loading && tasks.length === 0 ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 size={18} className="animate-spin text-[var(--color-text-tertiary)]" />
          </div>
        ) : tasks.length === 0 ? (
          <div className="text-center py-8 text-[var(--color-text-muted)] text-xs">
            {error ? 'Connect the backend to manage tasks.' : 'No tasks yet.'}
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                processing={processing === task.id}
                expanded={expanded === task.id}
                onExpand={() => setExpanded(expanded === task.id ? null : task.id)}
                onProcess={() => handleProcess(task.id)}
              />
            ))}
          </AnimatePresence>
        )}
      </div>
    </div>
  )
}

function TaskRow({
  task,
  processing,
  expanded,
  onExpand,
  onProcess,
}: {
  task: Task
  processing: boolean
  expanded: boolean
  onExpand: () => void
  onProcess: () => void
}) {
  const StatusIcon =
    task.status === 'completed' ? CheckCircle2 : task.status === 'pending' ? Clock : XCircle
  const statusColor =
    task.status === 'completed' ? '#10b981' : task.status === 'pending' ? '#f59e0b' : '#f43f5e'

  return (
    <motion.div
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      className="border-b border-[var(--color-border-subtle)] last:border-b-0"
    >
      <div
        className="flex items-center gap-3 px-5 py-3 hover:bg-[var(--color-border-subtle)] transition-colors cursor-pointer"
        onClick={onExpand}
      >
        <StatusIcon size={13} style={{ color: statusColor, flexShrink: 0 }} />
        <div className="flex-1 min-w-0">
          <p className="text-xs text-[var(--color-text-primary)] truncate">{task.title}</p>
          <p className="text-[10px] text-[var(--color-text-muted)] font-mono mt-0.5 truncate">
            {task.id.slice(0, 8)}…
          </p>
        </div>
        <ChevronRight
          size={12}
          className={clsx(
            'text-[var(--color-text-muted)] transition-transform',
            expanded && 'rotate-90'
          )}
        />
      </div>

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="px-5 pb-3 pt-1 space-y-2 bg-[var(--color-border-subtle)]">
              <div className="font-mono text-[10px] text-[var(--color-text-tertiary)] bg-[var(--color-obsidian)] rounded p-2 overflow-auto max-h-16">
                {JSON.stringify(task.payload, null, 2)}
              </div>
              {task.status === 'pending' && (
                <button
                  onClick={(e) => { e.stopPropagation(); onProcess() }}
                  disabled={processing}
                  className="flex items-center gap-1.5 text-[10px] px-3 py-1.5 rounded-lg transition-all disabled:opacity-50"
                  style={{ background: '#06b6d415', color: '#22d3ee', border: '1px solid #06b6d430' }}
                >
                  {processing
                    ? <><Loader2 size={10} className="animate-spin" /> Processing…</>
                    : '▶ Process Task'}
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}
