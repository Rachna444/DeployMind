/**
 * Navbar.tsx — sticky frosted-glass navigation
 * Fixed: uses motion values directly (not .get() snapshots) so the
 * frosted-glass effect actually responds to scroll.
 */
import { useRef } from 'react'
import { motion, useScroll, useMotionValueEvent } from 'framer-motion'
import { RefreshCw, Zap } from 'lucide-react'
import type { ServiceStatus } from '../lib/api'

interface NavbarProps {
  services: ServiceStatus[]
  loading: boolean
  onRefresh: () => void
}

export default function Navbar({ services, loading, onRefresh }: NavbarProps) {
  const headerRef = useRef<HTMLElement>(null)
  const { scrollY } = useScroll()
  
  // Drive the glass background directly via useMotionValueEvent for performance
  useMotionValueEvent(scrollY, 'change', (y) => {
    if (!headerRef.current) return
    const bg = Math.min(y / 80, 0.92)
    const border = Math.min(y / 60, 1)
    headerRef.current.style.setProperty('--nav-bg', `rgba(248,247,244,${bg})`)
    headerRef.current.style.setProperty('--nav-border', `rgba(227,225,220,${border})`)
  })

  const healthy = services.filter((s) => s.healthy).length
  const total = services.length

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })
  }

  const healthColor = loading
    ? '#c5c3d0'
    : healthy === total && total > 0
    ? '#059669'
    : healthy > 0
    ? '#d97706'
    : '#dc2626'

  const healthGlow = !loading && healthy === total && total > 0
    ? '0 0 8px rgba(5,150,105,0.5)'
    : undefined

  return (
    <motion.header
      ref={headerRef}
      className="fixed top-0 left-0 right-0 z-50"
      initial={{ y: -80, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
      style={{
        backgroundColor: 'var(--nav-bg, rgba(248,247,244,0))',
        backdropFilter: 'blur(20px) saturate(180%)',
        WebkitBackdropFilter: 'blur(20px) saturate(180%)',
        borderBottom: '1px solid var(--nav-border, rgba(227,225,220,0))',
        transition: 'background-color 0.3s, border-color 0.3s',
      } as React.CSSProperties}
    >
      <div className="relative flex items-center justify-between px-8 h-16">
        {/* Logo */}
        <button onClick={() => scrollTo('hero')} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', background: 'none', border: 'none' }}>
          <div style={{
            width: 32, height: 32, borderRadius: 10,
            background: 'linear-gradient(135deg, #7c3aed, #2563eb)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="3.2" fill="white" fillOpacity="0.95" />
              <circle cx="8" cy="2.2" r="1.3" fill="white" fillOpacity="0.5" />
              <circle cx="13.6" cy="11" r="1.3" fill="white" fillOpacity="0.5" />
              <circle cx="2.4" cy="11" r="1.3" fill="white" fillOpacity="0.5" />
              <line x1="8" y1="5.2" x2="8" y2="3.5" stroke="white" strokeOpacity="0.5" strokeWidth="0.9"/>
              <line x1="10.5" y1="9.5" x2="12.5" y2="10.6" stroke="white" strokeOpacity="0.5" strokeWidth="0.9"/>
              <line x1="5.5" y1="9.5" x2="3.5" y2="10.6" stroke="white" strokeOpacity="0.5" strokeWidth="0.9"/>
            </svg>
          </div>
          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)', letterSpacing: '-0.02em' }}>
            DeployMind
          </span>
        </button>

        {/* Nav links */}
        <nav style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {[
            { label: 'Platform', id: 'universe' },
            { label: 'Risk Analysis', id: 'risk' },
            { label: 'Validation', id: 'validation' },
            { label: 'Decision', id: 'decision' },
            { label: 'Tasks', id: 'tasks' },
          ].map((n) => (
            <motion.button
              key={n.id}
              onClick={() => scrollTo(n.id)}
              whileHover={{ background: 'var(--fog)' }}
              style={{
                fontSize: 14, fontWeight: 500, color: 'var(--ink-3)',
                padding: '6px 12px', borderRadius: 8,
                background: 'transparent', border: 'none', cursor: 'pointer',
                transition: 'color 0.2s',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--ink)')}
              onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--ink-3)')}
            >
              {n.label}
            </motion.button>
          ))}
        </nav>

        {/* Right side */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          {/* Health indicator */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <div
              style={{
                width: 7, height: 7, borderRadius: '50%',
                background: healthColor,
                boxShadow: healthGlow,
                transition: 'all 0.3s',
              }}
            />
            <span style={{ fontSize: 12, color: 'var(--ink-4)' }}>
              {loading
                ? 'Checking…'
                : total === 0
                ? 'Services offline'
                : `${healthy}/${total} online`}
            </span>
          </div>

          {/* Refresh */}
          <motion.button
            onClick={onRefresh}
            whileHover={{ background: 'var(--fog)', scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            style={{
              width: 32, height: 32, borderRadius: 8, display: 'flex',
              alignItems: 'center', justifyContent: 'center',
              background: 'transparent', border: 'none', cursor: 'pointer',
              color: 'var(--ink-4)',
            }}
            title="Refresh service health"
          >
            <RefreshCw size={13} style={{ animation: loading ? 'spin 1s linear infinite' : undefined }} />
          </motion.button>

          {/* CTA */}
          <motion.button
            whileHover={{ scale: 1.03, boxShadow: '0 8px 24px rgba(124,58,237,0.38)' }}
            whileTap={{ scale: 0.97 }}
            onClick={() => scrollTo('tasks')}
            style={{
              display: 'flex', alignItems: 'center', gap: 6,
              padding: '8px 16px', borderRadius: 10,
              background: 'linear-gradient(135deg, #7c3aed, #2563eb)',
              color: 'white', border: 'none', cursor: 'pointer',
              fontSize: 13, fontWeight: 600,
              boxShadow: '0 4px 16px rgba(124,58,237,0.28)',
              letterSpacing: '-0.01em',
            }}
          >
            <Zap size={12} />
            Launch App
          </motion.button>
        </div>
      </div>
    </motion.header>
  )
}
