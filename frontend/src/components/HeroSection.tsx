/**
 * HeroSection.tsx — Cinematic landing hero
 *
 * Preserves full 3D HeroCanvas, parallax, and float animations while
 * binding floating status cards strictly to live backend health & analysis state.
 */
import { type CSSProperties, Suspense, useRef } from 'react'
import { motion, useScroll, useTransform } from 'framer-motion'
import { ArrowRight, Shield, GitBranch, CheckCircle2, Zap, AlertTriangle } from 'lucide-react'
import HeroCanvas from './HeroCanvas'
import type { AnalysisReport, CanaryStatusResponse, ServiceStatus } from '../lib/api'

const SPRING = { type: 'spring' as const, stiffness: 80, damping: 20 }

const FADE_UP = {
  hidden: { opacity: 0, y: 28 },
  show: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: { ...SPRING, delay: i * 0.11 },
  }),
}

interface FloatCardProps {
  icon: React.ElementType
  label: string
  value: string
  sub: string
  accentColor: string
  bg: string
  delay: number
  floatClass: string
  style?: CSSProperties
}

function FloatCard({ icon: Icon, label, value, sub, accentColor, bg, delay, floatClass, style }: FloatCardProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ ...SPRING, delay }}
      className={`absolute card-glass ${floatClass}`}
      style={{ padding: '14px 18px', minWidth: 200, maxWidth: 240, ...style }}
    >
      <div style={{
        position: 'absolute', top: 0, left: 16, right: 16, height: 2,
        background: `linear-gradient(90deg, ${accentColor}, transparent)`,
        borderRadius: 2,
      }} />

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <div style={{
          width: 28, height: 28, borderRadius: 8, background: bg,
          display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
        }}>
          <Icon size={13} style={{ color: accentColor }} />
        </div>
        <span className="text-label" style={{ color: 'var(--ink-4)' }}>{label}</span>
      </div>

      <div style={{ fontSize: 21, fontWeight: 800, color: 'var(--ink)', letterSpacing: '-0.03em', lineHeight: 1.05 }}>
        {value}
      </div>
      <div style={{ fontSize: 11, color: 'var(--ink-4)', marginTop: 4, lineHeight: 1.4 }}>{sub}</div>
    </motion.div>
  )
}

interface HeroSectionProps {
  analysis: AnalysisReport | null
  analyzing: boolean
  analysisError: string | null
  canaryStatus: CanaryStatusResponse | null
  services: ServiceStatus[]
  healthLoading: boolean
}

export default function HeroSection({
  analysis,
  analyzing,
  analysisError,
  canaryStatus,
  services,
  healthLoading,
}: HeroSectionProps) {
  const ref = useRef<HTMLElement>(null)
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end start'] })

  const leftY = useTransform(scrollYProgress, [0, 1], [0, -60])
  const opacity = useTransform(scrollYProgress, [0, 0.6], [1, 0.4])

  const gatewaySvc = services.find((s) => s.name.toLowerCase().includes('gateway'))
  const healthyCount = services.filter((s) => s.healthy).length
  const totalCount = services.length || 3
  const backendOffline = !healthLoading && !(gatewaySvc?.healthy ?? false)

  // Card 1: Risk Score (from RiskEngine response — never hardcoded)
  const riskCard = analysis
    ? {
        value: `${analysis.risk_score} / 100`,
        sub: `${analysis.risk_level} — ${analysis.summary.primary_changed_service}`,
        accentColor: analysis.risk_level === 'HIGH' ? '#dc2626' : analysis.risk_level === 'MEDIUM' ? '#d97706' : '#059669',
        bg: analysis.risk_level === 'HIGH' ? 'var(--red-lt)' : analysis.risk_level === 'MEDIUM' ? 'var(--amber-lt)' : 'var(--green-lt)',
      }
    : analyzing
    ? {
        value: 'Scoring…',
        sub: 'Executing RiskEngine on backend',
        accentColor: '#7c3aed',
        bg: 'var(--violet-lt)',
      }
    : analysisError || backendOffline
    ? {
        value: 'Unavailable',
        sub: 'Backend Gateway unreachable',
        accentColor: '#dc2626',
        bg: 'var(--red-lt)',
      }
    : {
        value: 'Ready',
        sub: 'Submit a diff below to score',
        accentColor: '#7c3aed',
        bg: 'var(--violet-lt)',
      }

  // Card 2: Blast Radius / Live Health
  const blastCard = analysis
    ? {
        value: `${analysis.blast_radius.total_affected_service_count} Impacted`,
        sub: analysis.blast_radius.dependency_chains[0] || `Target: ${String(analysis.blast_radius.changed_service)}`,
        accentColor: '#2563eb',
        bg: 'var(--blue-lt)',
      }
    : {
        value: healthLoading ? 'Checking…' : `${healthyCount} / ${totalCount} Online`,
        sub: healthLoading ? 'Probing Gateway · Task · Worker' : 'Live service health status',
        accentColor: healthyCount === totalCount ? '#059669' : healthyCount > 0 ? '#d97706' : '#dc2626',
        bg: healthyCount === totalCount ? 'var(--green-lt)' : healthyCount > 0 ? 'var(--amber-lt)' : 'var(--red-lt)',
      }

  // Card 3: Decision / Active Canary State (strictly live backend state)
  const decisionCard = canaryStatus?.state === 'IN_PROGRESS'
    ? {
        icon: GitBranch,
        value: `CANARY ${canaryStatus.canary_weight}%`,
        sub: `Rollout in progress (${canaryStatus.canary_version ?? 'canary'})`,
        accentColor: '#d97706',
        bg: 'var(--amber-lt)',
      }
    : canaryStatus?.state === 'PROMOTED'
    ? {
        icon: CheckCircle2,
        value: 'PROMOTED',
        sub: `100% traffic on ${canaryStatus.canary_version ?? 'canary'}`,
        accentColor: '#059669',
        bg: 'var(--green-lt)',
      }
    : canaryStatus?.state === 'ROLLED_BACK'
    ? {
        icon: AlertTriangle,
        value: 'ROLLED BACK',
        sub: 'Reverted to 100% stable',
        accentColor: '#dc2626',
        bg: 'var(--red-lt)',
      }
    : analysis
    ? {
        icon: analysis.final_decision === 'BLOCKED' ? AlertTriangle : CheckCircle2,
        value: analysis.final_decision === 'CANARY' ? 'CANARY REC.' : analysis.final_decision,
        sub: `${analysis.recommended_validations.length} validation(s) evaluated`,
        accentColor: analysis.final_decision === 'SAFE' ? '#059669' : analysis.final_decision === 'CANARY' ? '#d97706' : '#dc2626',
        bg: analysis.final_decision === 'SAFE' ? 'var(--green-lt)' : analysis.final_decision === 'CANARY' ? 'var(--amber-lt)' : 'var(--red-lt)',
      }
    : analyzing
    ? {
        icon: CheckCircle2,
        value: 'Evaluating…',
        sub: 'Running pipeline validations',
        accentColor: '#7c3aed',
        bg: 'var(--violet-lt)',
      }
    : analysisError || backendOffline
    ? {
        icon: AlertTriangle,
        value: 'Offline',
        sub: 'Start backend to run DecisionEngine',
        accentColor: '#dc2626',
        bg: 'var(--red-lt)',
      }
    : {
        icon: CheckCircle2,
        value: 'Awaiting Run',
        sub: 'SAFE · CANARY · BLOCKED',
        accentColor: '#2563eb',
        bg: 'var(--blue-lt)',
      }

  return (
    <section
      ref={ref}
      id="hero"
      style={{
        minHeight: '100vh',
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        alignItems: 'center',
        paddingTop: 64,
        overflow: 'hidden',
        position: 'relative',
        background: 'linear-gradient(170deg, #f8f7f4 0%, #f3f1f9 50%, #f0f4ff 100%)',
      }}
    >
      {/* Background blobs */}
      <div className="blob" style={{ width: 600, height: 600, top: '-15%', right: '15%', background: 'rgba(167,139,250,0.1)', animationDelay: '0s' }} />
      <div className="blob" style={{ width: 400, height: 400, top: '40%', right: '0%', background: 'rgba(147,197,253,0.08)', animationDelay: '-4s' }} />
      <div className="blob" style={{ width: 300, height: 300, bottom: '5%', left: '8%', background: 'rgba(249,168,212,0.06)', animationDelay: '-8s' }} />

      {/* ── Left: Editorial copy ─────────────────────────── */}
      <motion.div style={{ padding: '0 4% 0 8%', position: 'relative', zIndex: 2, y: leftY }}>
        <motion.div custom={0} variants={FADE_UP} initial="hidden" animate="show" style={{ marginBottom: 24 }}>
          <span className="badge" style={{ background: 'var(--violet-lt)', color: 'var(--violet)', border: '1px solid var(--violet-mid)' }}>
            <Zap size={9} />
            Deployment Intelligence Platform
          </span>
        </motion.div>

        <motion.div custom={1} variants={FADE_UP} initial="hidden" animate="show">
          <h1 className="text-display" style={{ color: 'var(--ink)', marginBottom: 24 }}>
            Deploy with
            <br />
            <span className="text-grad">Confidence.</span>
          </h1>
        </motion.div>

        <motion.p
          custom={2} variants={FADE_UP} initial="hidden" animate="show"
          className="text-body"
          style={{ maxWidth: 480, marginBottom: 40 }}
        >
          DeployMind analyses every change — mapping service dependencies, scoring risk across multiple dimensions,
          running live validations, and recommending SAFE, CANARY, or BLOCKED before code reaches production.
        </motion.p>

        {/* CTAs */}
        <motion.div custom={3} variants={FADE_UP} initial="hidden" animate="show"
          style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 56 }}>
          <motion.button
            whileHover={{ scale: 1.03, boxShadow: '0 12px 32px rgba(124,58,237,0.38)' }}
            whileTap={{ scale: 0.97 }}
            style={{
              display: 'flex', alignItems: 'center', gap: 8,
              padding: '14px 28px',
              background: 'linear-gradient(135deg, #7c3aed, #2563eb)',
              color: 'white', borderRadius: 14, fontSize: 15, fontWeight: 600,
              border: 'none', cursor: 'pointer',
              boxShadow: '0 6px 24px rgba(124,58,237,0.32)',
              letterSpacing: '-0.01em',
            }}
            onClick={() => document.getElementById('risk')?.scrollIntoView({ behavior: 'smooth' })}
          >
            Analyze Deployment
            <ArrowRight size={16} />
          </motion.button>

          <motion.button
            whileHover={{ scale: 1.02, background: 'var(--fog)' }}
            whileTap={{ scale: 0.98 }}
            style={{
              padding: '14px 28px',
              background: 'white',
              color: 'var(--ink-2)', borderRadius: 14, fontSize: 15, fontWeight: 500,
              border: '1px solid var(--border)', cursor: 'pointer',
              letterSpacing: '-0.01em',
            }}
            onClick={() => document.getElementById('tasks')?.scrollIntoView({ behavior: 'smooth' })}
          >
            Live Tasks
          </motion.button>
        </motion.div>

        {/* Stats strip */}
        <motion.div custom={4} variants={FADE_UP} initial="hidden" animate="show">
          <div style={{ display: 'flex', gap: 32, alignItems: 'center', flexWrap: 'wrap' }}>
            {[
              { val: '8+', label: 'Risk Factors' },
              { val: '6', label: 'Pipeline Stages' },
              { val: '3', label: 'Decision Types' },
              { val: `${healthyCount}/${totalCount}`, label: 'Services Online' },
            ].map((s, i) => (
              <div key={i}>
                <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--ink)', letterSpacing: '-0.04em', lineHeight: 1 }}>
                  {s.val}
                </div>
                <div className="text-label" style={{ marginTop: 4 }}>{s.label}</div>
              </div>
            ))}
          </div>
        </motion.div>
      </motion.div>

      {/* ── Right: 3D canvas + floating cards ──────────── */}
      <motion.div style={{ position: 'relative', height: '100vh', opacity }}>
        <Suspense fallback={null}>
          <HeroCanvas />
        </Suspense>

        <FloatCard
          icon={Shield}
          label="Risk Score"
          value={riskCard.value}
          sub={riskCard.sub}
          accentColor={riskCard.accentColor}
          bg={riskCard.bg}
          delay={0.8}
          floatClass="float-a"
          style={{ top: '18%', right: '4%' }}
        />
        <FloatCard
          icon={GitBranch}
          label={analysis ? 'Blast Radius' : 'Microservices'}
          value={blastCard.value}
          sub={blastCard.sub}
          accentColor={blastCard.accentColor}
          bg={blastCard.bg}
          delay={1.0}
          floatClass="float-b"
          style={{ top: '46%', right: '2%' }}
        />
        <FloatCard
          icon={decisionCard.icon}
          label="Decision"
          value={decisionCard.value}
          sub={decisionCard.sub}
          accentColor={decisionCard.accentColor}
          bg={decisionCard.bg}
          delay={1.2}
          floatClass="float-c"
          style={{ bottom: '18%', right: '6%' }}
        />
      </motion.div>

      {/* Scroll indicator */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 2.0 }}
        style={{
          position: 'absolute', bottom: 32, left: '50%', transform: 'translateX(-50%)',
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
          pointerEvents: 'none',
        }}
      >
        <span style={{ fontSize: 11, color: 'var(--ink-4)', fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
          Scroll
        </span>
        <motion.div
          animate={{ y: [0, 6, 0] }}
          transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
          style={{ width: 1, height: 32, background: 'linear-gradient(to bottom, var(--ink-3), transparent)' }}
        />
      </motion.div>
    </section>
  )
}
