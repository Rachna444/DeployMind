/**
 * App.tsx — Single scrolling page architecture connected to live DeployMind backend & canary controller
 */
import { Suspense } from 'react'
import { motion } from 'framer-motion'
import { Loader2 } from 'lucide-react'

import Navbar from './components/Navbar'
import HeroSection from './components/HeroSection'
import PipelineSection from './components/PipelineSection'
import RiskSection from './components/RiskSection'
import BlastRadiusSection from './components/BlastRadiusSection'
import ValidationSection from './components/ValidationSection'
import DecisionSection from './components/DecisionSection'
import TasksSection from './components/TasksSection'
import { useServiceHealth } from './hooks/useServiceHealth'
import { useAnalysis } from './hooks/useAnalysis'
import { useCanary } from './hooks/useCanary'
import { useGitHub } from './hooks/useGitHub'

function PageLoader() {
  return (
    <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 z-50"
      style={{ background: 'var(--pearl)' }}>
      <div className="relative">
        <div className="w-14 h-14 rounded-2xl flex items-center justify-center"
          style={{ background: 'linear-gradient(135deg, var(--violet) 0%, var(--blue) 100%)' }}>
          <Loader2 size={24} className="animate-spin text-white" />
        </div>
        <div className="absolute inset-0 rounded-2xl animate-ping opacity-20"
          style={{ background: 'var(--violet)', animationDuration: '2s' }} />
      </div>
      <div className="text-center">
        <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>DeployMind</p>
        <p className="text-xs mt-1" style={{ color: 'var(--ink-4)' }}>Loading…</p>
      </div>
    </div>
  )
}

function Footer() {
  return (
    <footer style={{ background: 'var(--ink)', color: 'var(--ink-5)', padding: '48px 8%' }}>
      <div style={{ maxWidth: 1200, margin: '0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 28, height: 28, borderRadius: 8,
            background: 'linear-gradient(135deg, var(--violet) 0%, var(--blue) 100%)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <span style={{ fontSize: 11, fontWeight: 800, color: 'white' }}>DM</span>
          </div>
          <span style={{ fontSize: 14, fontWeight: 600, color: 'white' }}>DeployMind</span>
        </div>
        <p style={{ fontSize: 13 }}>
          Deployment Intelligence Platform · Risk-aware CI/CD · Gateway · Task Service · Worker Service
        </p>
        <p style={{ fontSize: 12 }}>© 2026 DeployMind</p>
      </div>
    </footer>
  )
}

export default function App() {
  const { services, loading: healthLoading, refresh } = useServiceHealth()
  const {
    diffText,
    setDiffText,
    executeValidations,
    setExecuteValidations,
    analysis,
    architecture,
    inspectedProject,
    inspecting,
    loading: analyzing,
    error: analysisError,
    runAnalysis,
    inspectArchive,
    analyzeArchive,
    analyzeGitHub,
  } = useAnalysis()

  const github = useGitHub()

  const {
    canaryStatus,
    canaryLoading,
    canaryError,
    faultInjected,
    operatorAuth,
    authBusy,
    authError,
    refreshAuth,
    loginOperator,
    logoutOperator,
    deployCanary,
    promoteCanary,
    rollbackCanary,
    resetCanary,
    sendProbeTraffic,
    toggleCanaryFault,
  } = useCanary()

  const gatewayHealthy = services.some((s) => s.name.toLowerCase().includes('gateway') && s.healthy)
  const backendReachable = gatewayHealthy || healthLoading || Boolean((analysis || canaryStatus) && !analysisError)

  return (
    <div style={{ background: 'var(--pearl)', minHeight: '100vh' }}>
      <Navbar services={services} loading={healthLoading} onRefresh={refresh} />

      <Suspense fallback={<PageLoader />}>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.4 }}
        >
          <HeroSection
            analysis={analysis}
            analyzing={analyzing}
            analysisError={analysisError}
            canaryStatus={canaryStatus}
            services={services}
            healthLoading={healthLoading}
          />

          <PipelineSection services={services} analysis={analysis} />

          <RiskSection
            diffText={diffText}
            onDiffChange={setDiffText}
            executeValidations={executeValidations}
            onToggleExecuteValidations={setExecuteValidations}
            analysis={analysis}
            inspectedProject={inspectedProject}
            inspecting={inspecting}
            loading={analyzing}
            error={analysisError}
            onRunAnalysis={(d) => runAnalysis(d)}
            onInspectArchive={inspectArchive}
            onAnalyzeArchive={analyzeArchive}
            githubState={{
              status: github.status,
              repos: github.repos,
              branches: github.branches,
              pulls: github.pulls,
              busy: github.busy,
              ghError: github.ghError,
              onConnectToken: async (tok) => {
                const ok = await github.connectWithToken(tok)
                if (ok) void refreshAuth()
                return ok
              },
              onDisconnect: async () => {
                await github.disconnect()
                void refreshAuth()
              },
              onLoadRepos: github.loadRepos,
              onLoadRepoRefs: github.loadRepoRefs,
              onAnalyzeGitHub: analyzeGitHub,
            }}
          />

          <BlastRadiusSection analysis={analysis} architecture={architecture} />

          <section id="validation">
            <ValidationSection
              analysis={analysis}
              loading={analyzing}
              error={analysisError}
            />
          </section>

          <section id="decision">
            <DecisionSection
              analysis={analysis}
              loading={analyzing}
              error={analysisError}
              backendOnline={backendReachable}
              canaryStatus={canaryStatus}
              canaryLoading={canaryLoading}
              canaryError={canaryError}
              faultInjected={faultInjected}
              operatorAuth={operatorAuth}
              authBusy={authBusy}
              authError={authError}
              onLoginOperator={loginOperator}
              onLogoutOperator={logoutOperator}
              onDeployCanary={(autoProg) => deployCanary(analysis, autoProg)}
              onPromoteCanary={promoteCanary}
              onRollbackCanary={() => rollbackCanary()}
              onResetCanary={resetCanary}
              onProbeCanary={() => sendProbeTraffic(10)}
              onToggleFault={toggleCanaryFault}
            />
          </section>

          <section id="tasks">
            <TasksSection services={services} />
          </section>

          <Footer />
        </motion.div>
      </Suspense>
    </div>
  )
}
