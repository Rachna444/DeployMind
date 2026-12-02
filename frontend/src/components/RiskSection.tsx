/**
 * RiskSection.tsx — Live Application Submission Hub, Change Analyzer & Risk Intelligence
 *
 * Supports three real submission modes feeding DeployMind's backend pipeline:
 *  1. Upload Project ZIP (isolated non-executing extraction + optional baseline ZIP / file scope)
 *  2. Connect GitHub (backend-only OAuth/PAT session, PR or branch comparison diff + static repo scan)
 *  3. Paste Git Diff (unified diff directly against live pipeline)
 */
import { useRef, useState } from 'react'
import { motion, useInView } from 'framer-motion'
import {
  TrendingUp,
  Shield,
  Server,
  Zap,
  AlertTriangle,
  CheckCircle2,
  Play,
  Loader2,
  FileCode2,
  GitBranch,
  AlertCircle,
  Upload,
  FolderArchive,
  GitPullRequest,
  KeyRound,
  LogOut,
  FileDiff,
} from 'lucide-react'
import {
  DIFF_PRESETS,
  gatewayApi,
  type AnalysisReport,
  type GitHubAnalyzePayload,
  type GitHubBranchItem,
  type GitHubPullItem,
  type GitHubRepoItem,
  type GitHubStatusResponse,
  type ProjectInspectResponse,
} from '../lib/api'
import ProjectOverviewCard from './ProjectOverviewCard'

type SubmissionMode = 'zip' | 'github' | 'diff'

const LEVEL_CFG = {
  LOW: { color: '#059669', bg: 'var(--green-lt)', label: 'Low Risk', Icon: CheckCircle2 },
  MEDIUM: { color: '#d97706', bg: 'var(--amber-lt)', label: 'Medium Risk', Icon: AlertTriangle },
  HIGH: { color: '#dc2626', bg: 'var(--red-lt)', label: 'High Risk', Icon: Zap },
}

const DEC_CFG = {
  SAFE: { color: '#059669', bg: '#d1fae5', border: '#6ee7b7', label: 'SAFE' },
  CANARY: { color: '#d97706', bg: '#fef3c7', border: '#fde68a', label: 'CANARY' },
  BLOCKED: { color: '#dc2626', bg: '#fee2e2', border: '#fca5a5', label: 'BLOCKED' },
}

function getFactorStyle(name: string) {
  const lower = name.toLowerCase()
  if (lower.includes('critical') || lower.includes('service') || lower.includes('secret')) {
    return { Icon: Server, color: '#7c3aed' }
  }
  if (lower.includes('churn') || lower.includes('deletion')) return { Icon: TrendingUp, color: '#d97706' }
  if (lower.includes('depend') || lower.includes('chain') || lower.includes('unpinned')) {
    return { Icon: GitBranch, color: '#2563eb' }
  }
  if (lower.includes('file') || lower.includes('change') || lower.includes('pattern')) {
    return { Icon: FileCode2, color: '#059669' }
  }
  return { Icon: Zap, color: '#7c3aed' }
}

function ScoreDial({ score, color, active }: { score: number; color: string; active: boolean }) {
  const r = 110
  const circ = 2 * Math.PI * r
  const arcFraction = 0.78
  const filled = circ * arcFraction * (Math.min(Math.max(score, 0), 100) / 100)

  return (
    <svg width={260} height={260} style={{ transform: 'rotate(-126deg)', overflow: 'visible' }}>
      <circle
        cx={130}
        cy={130}
        r={r}
        fill="none"
        stroke="var(--fog)"
        strokeWidth={14}
        strokeDasharray={`${circ * arcFraction} ${circ}`}
        strokeLinecap="round"
      />
      <motion.circle
        cx={130}
        cy={130}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={14}
        strokeLinecap="round"
        initial={{ strokeDasharray: `0 ${circ}` }}
        animate={{ strokeDasharray: active ? `${filled} ${circ}` : `0 ${circ}` }}
        transition={{ duration: 1.1, ease: [0.22, 1, 0.36, 1] }}
        style={{ filter: active ? `drop-shadow(0 0 12px ${color}66)` : undefined }}
      />
    </svg>
  )
}

interface RiskSectionProps {
  diffText: string
  onDiffChange: (val: string) => void
  executeValidations: boolean
  onToggleExecuteValidations: (val: boolean) => void
  analysis: AnalysisReport | null
  inspectedProject: ProjectInspectResponse | null
  inspecting: boolean
  loading: boolean
  error: string | null
  onRunAnalysis: (overrideDiff?: string) => void
  onInspectArchive: (file: File) => Promise<ProjectInspectResponse | null>
  onAnalyzeArchive: (formData: FormData) => Promise<AnalysisReport | null>
  githubState: {
    status: GitHubStatusResponse | null
    repos: GitHubRepoItem[]
    branches: GitHubBranchItem[]
    pulls: GitHubPullItem[]
    busy: boolean
    ghError: string | null
    onConnectToken: (token: string) => Promise<boolean>
    onDisconnect: () => Promise<void>
    onLoadRepos: (owner?: string) => Promise<GitHubRepoItem[]>
    onLoadRepoRefs: (owner: string, repo: string) => Promise<{
      repo: GitHubRepoItem
      branches: GitHubBranchItem[]
      pulls: GitHubPullItem[]
    } | null>
    onAnalyzeGitHub: (payload: GitHubAnalyzePayload) => Promise<AnalysisReport | null>
  }
}

export default function RiskSection({
  diffText,
  onDiffChange,
  executeValidations,
  onToggleExecuteValidations,
  analysis,
  inspectedProject,
  inspecting,
  loading,
  error,
  onRunAnalysis,
  onInspectArchive,
  onAnalyzeArchive,
  githubState,
}: RiskSectionProps) {
  const ref = useRef<HTMLElement>(null)
  const inView = useInView(ref, { once: true, amount: 0.05 })

  const [mode, setMode] = useState<SubmissionMode>('zip')
  const [primaryFile, setPrimaryFile] = useState<File | null>(null)
  const [baselineFile, setBaselineFile] = useState<File | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<string[]>([])
  const [localUploadError, setLocalUploadError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  // GitHub form state (credentials never stored in localStorage)
  const [patInput, setPatInput] = useState('')
  const [repoInput, setRepoInput] = useState('Rachna444/DeployMind')
  const [ghCompareMode, setGhCompareMode] = useState<'pr' | 'branches'>('pr')
  const [selectedPr, setSelectedPr] = useState<string>('')
  const [baseBranch, setBaseBranch] = useState<string>('')
  const [headBranch, setHeadBranch] = useState<string>('')

  const handlePrimaryFileSelected = async (file: File | null) => {
    setLocalUploadError(null)
    if (!file) return
    const lower = file.name.toLowerCase()
    if (!lower.endsWith('.zip') && !lower.endsWith('.tar.gz') && !lower.endsWith('.tgz')) {
      setLocalUploadError(`Unsupported file '${file.name}'. Please upload a .zip, .tar.gz, or .tgz project archive.`)
      return
    }
    if (file.size > 25 * 1024 * 1024) {
      setLocalUploadError(`Archive exceeds 25 MB limit (${(file.size / (1024 * 1024)).toFixed(2)} MB).`)
      return
    }
    setPrimaryFile(file)
    setSelectedPaths([])
    await onInspectArchive(file)
  }

  const handleBaselineFileSelected = (file: File | null) => {
    setLocalUploadError(null)
    if (!file) {
      setBaselineFile(null)
      return
    }
    const lower = file.name.toLowerCase()
    if (!lower.endsWith('.zip') && !lower.endsWith('.tar.gz') && !lower.endsWith('.tgz')) {
      setLocalUploadError(`Unsupported baseline file '${file.name}'. Upload a .zip, .tar.gz, or .tgz archive.`)
      return
    }
    setBaselineFile(file)
  }

  const toggleSelectedPath = (rel: string) => {
    setSelectedPaths((prev) =>
      prev.includes(rel) ? prev.filter((p) => p !== rel) : [...prev, rel].slice(0, 15)
    )
  }

  const submitArchiveAnalysis = async () => {
    if (!primaryFile) {
      setLocalUploadError('Choose a supported project archive (.zip / .tar.gz) first.')
      return
    }
    const fd = new FormData()
    fd.append('archive', primaryFile)
    if (baselineFile) {
      fd.append('baseline_archive', baselineFile)
    } else if (selectedPaths.length > 0) {
      fd.append('selected_files', JSON.stringify(selectedPaths))
    }
    await onAnalyzeArchive(fd)
  }

  const parseOwnerRepo = (raw: string): { owner: string; repo: string } | null => {
    const cleaned = raw
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '')
    const parts = cleaned.split('/').filter(Boolean)
    if (parts.length !== 2) return null
    return { owner: parts[0], repo: parts[1] }
  }

  const handleLoadGitHubRepo = async (overrideSlug?: string) => {
    const targetSlug = overrideSlug ?? repoInput
    const parsed = parseOwnerRepo(targetSlug)
    if (!parsed) {
      setLocalUploadError('Enter a valid GitHub repository as owner/repo (e.g. octocat/Hello-World).')
      return
    }
    setLocalUploadError(null)
    if (overrideSlug) setRepoInput(overrideSlug)
    const info = await githubState.onLoadRepoRefs(parsed.owner, parsed.repo)
    if (info) {
      if (info.pulls.length > 0) {
        setSelectedPr(String(info.pulls[0].number))
        setGhCompareMode('pr')
      } else {
        setSelectedPr('')
        setGhCompareMode('branches')
      }
      if (info.branches.length > 0) {
        const def = info.repo.default_branch || info.branches[0].name
        setBaseBranch(def)
        const alt = info.branches.find((b) => b.name !== def)?.name || def
        setHeadBranch(alt)
      }
    }
  }

  const submitGitHubAnalysis = async () => {
    const parsed = parseOwnerRepo(repoInput)
    if (!parsed) {
      setLocalUploadError('Enter a valid repository as owner/repo before analyzing.')
      return
    }
    setLocalUploadError(null)
    if (ghCompareMode === 'pr') {
      const prNum = Number(selectedPr || githubState.pulls[0]?.number || 0)
      if (!prNum) {
        setLocalUploadError('Select a Pull Request (or switch to Compare Branches).')
        return
      }
      await githubState.onAnalyzeGitHub({ owner: parsed.owner, repo: parsed.repo, pr_number: prNum })
    } else {
      const resolvedBase = baseBranch || githubState.branches[0]?.name || ''
      const resolvedHead = headBranch || githubState.branches[1]?.name || githubState.branches[0]?.name || ''
      if (!resolvedBase || !resolvedHead) {
        setLocalUploadError('Select both Base Branch and Head Branch to compare.')
        return
      }
      await githubState.onAnalyzeGitHub({
        owner: parsed.owner,
        repo: parsed.repo,
        base_branch: resolvedBase,
        head_branch: resolvedHead,
      })
    }
  }

  const cfg = analysis ? LEVEL_CFG[analysis.risk_level] : null
  const dec = analysis ? DEC_CFG[analysis.final_decision] : null
  const LevelIcon = cfg?.Icon
  const combinedError = localUploadError || error || githubState.ghError

  return (
    <section
      ref={ref}
      id="risk"
      style={{
        padding: '128px 8%',
        background: 'white',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div className="blob" style={{ width: 600, height: 600, top: '-10%', right: '-10%', background: 'rgba(124,58,237,0.06)', animationDelay: '-2s' }} />

      {/* Section label */}
      <motion.div
        initial={{ opacity: 0, y: 16 }} animate={inView ? { opacity: 1, y: 0 } : {}}
        style={{ marginBottom: 16 }}
      >
        <span className="badge" style={{ background: 'var(--violet-lt)', color: 'var(--violet)', border: '1px solid var(--violet-mid)' }}>
          <Shield size={9} />
          Application Submission &amp; Risk Intelligence
        </span>
      </motion.div>

      {/* Multi-Mode Submission Console */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={inView ? { opacity: 1, y: 0 } : {}}
        transition={{ delay: 0.1 }}
        className="card"
        style={{ padding: '26px 28px', marginBottom: 56, background: 'var(--pearl)' }}
      >
        {/* Top Row: Tabs + Mode Hint */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14, marginBottom: 18 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {[
              { id: 'zip' as const, label: 'Upload Project ZIP', Icon: FolderArchive },
              { id: 'github' as const, label: 'GitHub Repository', Icon: GitPullRequest },
              { id: 'diff' as const, label: 'Paste Git Diff', Icon: FileDiff },
            ].map(({ id, label, Icon }) => {
              const active = mode === id
              return (
                <button
                  key={id}
                  id={`tab-${id}`}
                  type="button"
                  onClick={() => {
                    setMode(id)
                    setLocalUploadError(null)
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '9px 16px',
                    borderRadius: 999,
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: active ? 'var(--violet)' : 'white',
                    color: active ? 'white' : 'var(--ink-2)',
                    border: `1px solid ${active ? 'var(--violet)' : 'var(--border)'}`,
                    boxShadow: active ? '0 4px 14px rgba(124,58,237,0.22)' : 'none',
                    transition: 'all 0.2s',
                  }}
                >
                  <Icon size={14} />
                  {label}
                </button>
              )
            })}
          </div>

          <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
            {mode === 'zip' && 'Max 25 MB archive (.zip / .tar.gz) · Isolated static inspection · Zero code execution'}
            {mode === 'github' && 'Real repository, branch & Pull Request diff · Backend-only credentials'}
            {mode === 'diff' && 'Direct unified diff pipeline against running DeployMind services'}
          </div>
        </div>

        {/* ─── TAB 1: UPLOAD PROJECT ZIP ─── */}
        {mode === 'zip' && (
          <div>
            <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 16, alignItems: 'stretch' }}>
              {/* Primary Archive Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragging(false)
                  const f = e.dataTransfer.files?.[0] ?? null
                  void handlePrimaryFileSelected(f)
                }}
                style={{
                  border: `2px dashed ${dragging ? 'var(--violet)' : 'var(--border)'}`,
                  borderRadius: 16,
                  padding: '22px',
                  background: dragging ? 'var(--violet-lt)' : 'white',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  gap: 10,
                  transition: 'all 0.2s',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={{ width: 42, height: 42, borderRadius: 12, background: 'var(--violet-lt)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {inspecting ? <Loader2 size={18} className="animate-spin" style={{ color: 'var(--violet)' }} /> : <Upload size={18} style={{ color: 'var(--violet)' }} />}
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>
                        {primaryFile ? primaryFile.name : 'Drop your application .zip or .tar.gz here'}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>
                        {primaryFile
                          ? `${(primaryFile.size / 1024).toFixed(1)} KB · ${inspecting ? 'Inspecting safely…' : inspectedProject ? `${inspectedProject.total_files} indexed file(s)` : 'Ready'}`
                          : 'Python, Node.js, TypeScript, Go, Docker Compose · Safely extracted in temp workspace'}
                      </div>
                    </div>
                  </div>

                  <label
                    htmlFor="zip-file-input"
                    style={{
                      padding: '8px 14px',
                      borderRadius: 10,
                      background: 'var(--ivory)',
                      border: '1px solid var(--border)',
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--ink)',
                      cursor: 'pointer',
                    }}
                  >
                    Browse Archive
                    <input
                      id="zip-file-input"
                      type="file"
                      accept=".zip,.tar.gz,.tgz"
                      style={{ display: 'none' }}
                      onChange={(e) => void handlePrimaryFileSelected(e.target.files?.[0] ?? null)}
                    />
                  </label>
                </div>

                {/* Live Inspection Summary Pill Bar */}
                {inspectedProject && (
                  <div style={{ marginTop: 6, padding: '10px 12px', borderRadius: 10, background: 'var(--pearl)', border: '1px solid var(--border-soft)' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: inspectedProject.files.length > 0 ? 8 : 0 }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-2)' }}>Detected:</span>
                      {inspectedProject.summary.languages.slice(0, 4).map((l) => (
                        <span key={l.name} style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: 'white', border: '1px solid var(--border)' }}>
                          {l.name}
                        </span>
                      ))}
                      {inspectedProject.summary.frameworks.map((fw) => (
                        <span key={fw} style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: 'var(--blue-lt)', color: 'var(--blue)' }}>
                          {fw}
                        </span>
                      ))}
                      <span style={{ fontSize: 11, color: 'var(--ink-4)' }}>
                        · {inspectedProject.summary.services.length} service(s) · {inspectedProject.summary.manifests.length} manifest(s)
                      </span>
                    </div>

                    {/* Optional Changed File Picker when no baseline ZIP uploaded */}
                    {!baselineFile && inspectedProject.files.length > 0 && (
                      <div>
                        <div style={{ fontSize: 11, color: 'var(--ink-3)', marginBottom: 6 }}>
                          Optional: select modified files below (or upload a Baseline ZIP on the right):
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, maxHeight: 74, overflowY: 'auto' }}>
                          {inspectedProject.files.slice(0, 20).map((f) => {
                            const sel = selectedPaths.includes(f.path)
                            return (
                              <button
                                key={f.path}
                                type="button"
                                onClick={() => toggleSelectedPath(f.path)}
                                style={{
                                  fontSize: 11,
                                  fontFamily: 'ui-monospace, monospace',
                                  padding: '3px 8px',
                                  borderRadius: 6,
                                  cursor: 'pointer',
                                  background: sel ? 'var(--violet)' : 'white',
                                  color: sel ? 'white' : 'var(--ink-3)',
                                  border: `1px solid ${sel ? 'var(--violet)' : 'var(--border)'}`,
                                }}
                              >
                                {f.path}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Right Column: Optional Baseline ZIP + Submit CTA */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, justifyContent: 'space-between' }}>
                <div style={{ padding: '14px 16px', borderRadius: 14, background: 'white', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>Baseline Archive (Optional)</span>
                    {baselineFile && (
                      <button
                        type="button"
                        onClick={() => setBaselineFile(null)}
                        style={{ fontSize: 11, color: 'var(--red)', background: 'none', border: 'none', cursor: 'pointer' }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <p style={{ fontSize: 11, color: 'var(--ink-3)', marginBottom: 10, lineHeight: 1.45 }}>
                    Provide the previous production `.zip` to compute exact added/modified/deleted file diffs automatically.
                  </p>
                  <label
                    htmlFor="baseline-zip-input"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '7px 12px',
                      borderRadius: 8,
                      background: 'var(--ivory)',
                      border: '1px solid var(--border)',
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--ink)',
                      cursor: 'pointer',
                    }}
                  >
                    <Upload size={12} />
                    {baselineFile ? baselineFile.name : 'Select Baseline ZIP'}
                    <input
                      id="baseline-zip-input"
                      type="file"
                      accept=".zip,.tar.gz,.tgz"
                      style={{ display: 'none' }}
                      onChange={(e) => handleBaselineFileSelected(e.target.files?.[0] ?? null)}
                    />
                  </label>
                </div>

                <button
                  id="analyze-zip-btn"
                  type="button"
                  disabled={loading || inspecting}
                  onClick={() => void submitArchiveAnalysis()}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    padding: '15px 22px',
                    borderRadius: 14,
                    background: 'linear-gradient(135deg, #7c3aed, #2563eb)',
                    color: 'white',
                    border: 'none',
                    fontSize: 14,
                    fontWeight: 700,
                    cursor: loading || inspecting ? 'not-allowed' : 'pointer',
                    opacity: loading || inspecting ? 0.7 : 1,
                    boxShadow: '0 4px 18px rgba(124,58,237,0.28)',
                  }}
                >
                  {loading ? <Loader2 size={16} className="animate-spin" /> : <Play size={15} />}
                  {loading ? 'Analyzing Archive…' : 'Analyze Project Archive'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ─── TAB 2: GITHUB REPOSITORY & PR ─── */}
        {mode === 'github' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Auth / Session Bar */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, padding: '14px 16px', borderRadius: 14, background: 'white', border: '1px solid var(--border)' }}>
              {githubState.status?.authenticated ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span className="badge" style={{ background: 'var(--green-lt)', color: 'var(--green)' }}>
                    Connected @{githubState.status.user?.login ?? 'user'} ({githubState.status.auth_method?.toUpperCase()})
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>
                    Credentials stored server-side only (HttpOnly session cookie)
                  </span>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <KeyRound size={14} style={{ color: 'var(--violet)' }} />
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-2)' }}>
                    Public repos work directly; sign in via backend for private repos or higher rate limits:
                  </span>
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {githubState.status?.authenticated ? (
                  <button
                    type="button"
                    onClick={() => void githubState.onDisconnect()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 12px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--ivory)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    <LogOut size={12} /> Disconnect
                  </button>
                ) : (
                  <>
                    {githubState.status?.oauth_configured && (
                      <a
                        href={gatewayApi.githubOAuthLoginUrl()}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '7px 12px',
                          borderRadius: 8,
                          background: 'var(--ink)',
                          color: 'white',
                          fontSize: 12,
                          fontWeight: 600,
                          textDecoration: 'none',
                        }}
                      >
                        <GitPullRequest size={13} /> Sign in with GitHub OAuth
                      </a>
                    )}
                    <input
                      type="password"
                      placeholder="GitHub PAT (kept backend-only)"
                      value={patInput}
                      onChange={(e) => setPatInput(e.target.value)}
                      style={{
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        fontSize: 12,
                        width: 210,
                      }}
                    />
                    <button
                      id="connect-github-pat-btn"
                      type="button"
                      disabled={githubState.busy || patInput.trim().length < 8}
                      onClick={async () => {
                        const ok = await githubState.onConnectToken(patInput.trim())
                        if (ok) setPatInput('')
                      }}
                      style={{
                        padding: '7px 12px',
                        borderRadius: 8,
                        background: 'var(--violet-lt)',
                        color: 'var(--violet)',
                        border: '1px solid var(--violet-mid)',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Connect Token
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Repository Selection Row */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'center' }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  id="github-repo-input"
                  type="text"
                  value={repoInput}
                  onChange={(e) => setRepoInput(e.target.value)}
                  placeholder="owner/repository (e.g. Rachna444/DeployMind)"
                  style={{
                    flex: 1,
                    minWidth: 260,
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'white',
                    fontFamily: 'ui-monospace, monospace',
                    fontSize: 13,
                  }}
                />
                {githubState.repos.length > 0 && (
                  <select
                    aria-label="Select repository"
                    value={repoInput}
                    onChange={(e) => void handleLoadGitHubRepo(e.target.value)}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: '1px solid var(--border)',
                      background: 'white',
                      fontSize: 13,
                    }}
                  >
                    <option value="">Choose from loaded repos…</option>
                    {githubState.repos.map((r) => (
                      <option key={r.full_name} value={r.full_name}>
                        {r.full_name} {r.private ? '(private)' : ''}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <button
                id="load-github-repo-btn"
                type="button"
                disabled={githubState.busy}
                onClick={() => void handleLoadGitHubRepo()}
                style={{
                  padding: '10px 18px',
                  borderRadius: 10,
                  background: 'white',
                  border: '1px solid var(--border)',
                  fontSize: 13,
                  fontWeight: 700,
                  color: 'var(--ink)',
                  cursor: 'pointer',
                }}
              >
                {githubState.busy ? 'Loading…' : 'Load Branches & PRs'}
              </button>
            </div>

            {/* PR or Branch Comparison Selectors */}
            {(githubState.pulls.length > 0 || githubState.branches.length > 0) && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 14, alignItems: 'center', padding: '16px', borderRadius: 14, background: 'white', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      onClick={() => setGhCompareMode('pr')}
                      style={{
                        padding: '5px 12px',
                        borderRadius: 999,
                        fontSize: 12,
                        fontWeight: 600,
                        border: '1px solid var(--border)',
                        background: ghCompareMode === 'pr' ? 'var(--violet-lt)' : 'var(--ivory)',
                        color: ghCompareMode === 'pr' ? 'var(--violet)' : 'var(--ink-3)',
                        cursor: 'pointer',
                      }}
                    >
                      Pull Requests ({githubState.pulls.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setGhCompareMode('branches')}
                      style={{
                        padding: '5px 12px',
                        borderRadius: 999,
                        fontSize: 12,
                        fontWeight: 600,
                        border: '1px solid var(--border)',
                        background: ghCompareMode === 'branches' ? 'var(--violet-lt)' : 'var(--ivory)',
                        color: ghCompareMode === 'branches' ? 'var(--violet)' : 'var(--ink-3)',
                        cursor: 'pointer',
                      }}
                    >
                      Compare Branches ({githubState.branches.length})
                    </button>
                  </div>

                  {ghCompareMode === 'pr' ? (
                    <select
                      id="github-pr-select"
                      value={selectedPr}
                      onChange={(e) => setSelectedPr(e.target.value)}
                      style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border)', fontSize: 13 }}
                    >
                      {githubState.pulls.length === 0 ? (
                        <option value="">No pull requests found — switch to Compare Branches</option>
                      ) : (
                        githubState.pulls.map((pr) => (
                          <option key={pr.number} value={pr.number}>
                            #{pr.number} [{pr.state}] {pr.title} ({pr.head_ref} -&gt; {pr.base_ref})
                          </option>
                        ))
                      )}
                    </select>
                  ) : (
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <select
                        id="github-base-select"
                        value={baseBranch}
                        onChange={(e) => setBaseBranch(e.target.value)}
                        style={{ flex: 1, minWidth: 180, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border)', fontSize: 13 }}
                      >
                        {githubState.branches.map((b) => (
                          <option key={`base-${b.name}`} value={b.name}>Base: {b.name}</option>
                        ))}
                      </select>
                      <select
                        id="github-head-select"
                        value={headBranch}
                        onChange={(e) => setHeadBranch(e.target.value)}
                        style={{ flex: 1, minWidth: 180, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border)', fontSize: 13 }}
                      >
                        {githubState.branches.map((b) => (
                          <option key={`head-${b.name}`} value={b.name}>Head: {b.name}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <button
                  id="analyze-github-btn"
                  type="button"
                  disabled={loading || githubState.busy}
                  onClick={() => void submitGitHubAnalysis()}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '14px 22px',
                    borderRadius: 12,
                    background: 'linear-gradient(135deg, #7c3aed, #2563eb)',
                    color: 'white',
                    border: 'none',
                    fontSize: 14,
                    fontWeight: 700,
                    cursor: loading || githubState.busy ? 'not-allowed' : 'pointer',
                    opacity: loading || githubState.busy ? 0.7 : 1,
                  }}
                >
                  {loading ? <Loader2 size={16} className="animate-spin" /> : <Play size={15} />}
                  {loading ? 'Analyzing…' : 'Analyze GitHub Change'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* ─── TAB 3: PASTE GIT DIFF (PRESERVED WORKFLOW) ─── */}
        {mode === 'diff' && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {DIFF_PRESETS.map((preset) => {
                  const active = diffText === preset.diff
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onDiffChange(preset.diff)}
                      title={preset.hint}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 999,
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: active ? 'var(--violet)' : 'white',
                        color: active ? 'white' : 'var(--ink-2)',
                        border: `1px solid ${active ? 'var(--violet)' : 'var(--border)'}`,
                        transition: 'all 0.2s',
                      }}
                    >
                      {preset.label}
                    </button>
                  )
                })}
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--ink-2)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={executeValidations}
                  onChange={(e) => onToggleExecuteValidations(e.target.checked)}
                  style={{ accentColor: 'var(--violet)', width: 15, height: 15 }}
                />
                Execute live service validations
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 14, alignItems: 'stretch' }}>
              <textarea
                aria-label="Git diff input"
                value={diffText}
                onChange={(e) => onDiffChange(e.target.value)}
                rows={5}
                placeholder="Paste git diff here (e.g. diff --git a/app/worker_service/main.py b/app/worker_service/main.py)..."
                style={{
                  width: '100%',
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: '1px solid var(--border)',
                  background: 'white',
                  fontFamily: 'ui-monospace, monospace',
                  fontSize: 12,
                  color: 'var(--ink)',
                  lineHeight: 1.5,
                  resize: 'vertical',
                  outline: 'none',
                }}
              />

              <button
                id="run-analysis-btn"
                type="button"
                disabled={loading}
                onClick={() => onRunAnalysis()}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  padding: '14px 24px',
                  borderRadius: 14,
                  background: 'linear-gradient(135deg, #7c3aed, #2563eb)',
                  color: 'white',
                  border: 'none',
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: loading ? 'not-allowed' : 'pointer',
                  opacity: loading ? 0.7 : 1,
                  boxShadow: '0 4px 18px rgba(124,58,237,0.28)',
                  minWidth: 190,
                }}
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : <Play size={15} />}
                {loading ? 'Analyzing…' : 'Run Analysis'}
              </button>
            </div>
          </div>
        )}

        {/* Unified Error Banner */}
        {combinedError && (
          <div
            role="alert"
            style={{
              marginTop: 14,
              padding: '12px 16px',
              borderRadius: 12,
              background: 'var(--red-lt)',
              border: '1px solid #fca5a5',
              color: 'var(--red)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              fontSize: 13,
              lineHeight: 1.5,
            }}
          >
            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>Analysis / Submission Notice:</strong> {combinedError}
            </div>
          </div>
        )}
      </motion.div>

      {/* Two-column layout: Score Dial + Factor Breakdown */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 80, alignItems: 'center' }}>

        {/* ── Left: Score dial ── */}
        <div>
          <motion.h2
            initial={{ opacity: 0, y: 24 }} animate={inView ? { opacity: 1, y: 0 } : {}} transition={{ delay: 0.1 }}
            className="text-heading" style={{ color: 'var(--ink)', marginBottom: 20 }}
          >
            Understand risk
            <br />
            <span className="text-grad-risk">before it ships.</span>
          </motion.h2>
          <motion.p
            initial={{ opacity: 0, y: 16 }} animate={inView ? { opacity: 1, y: 0 } : {}} transition={{ delay: 0.18 }}
            className="text-body" style={{ maxWidth: 440, marginBottom: 40 }}
          >
            Every archive, GitHub PR, or diff is scored 0–100 across code churn, file volume, critical configurations, static security findings, and blast radius depth.
          </motion.p>

          <div style={{ display: 'inline-block', position: 'relative' }}>
            <ScoreDial
              score={analysis?.risk_score ?? 0}
              color={cfg?.color ?? '#c5c3d0'}
              active={Boolean(analysis)}
            />
            <div style={{
              position: 'absolute', inset: 0,
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            }}>
              <div style={{
                fontSize: loading ? 26 : 60,
                fontWeight: 900,
                color: combinedError ? 'var(--red)' : analysis ? 'var(--ink)' : 'var(--ink-4)',
                letterSpacing: '-0.05em',
                lineHeight: 1,
              }}>
                {loading ? '…' : analysis ? analysis.risk_score : '—'}
              </div>
              <div className="text-label" style={{ marginTop: 4 }}>
                {loading ? 'Analyzing' : analysis ? '/ 100' : 'Not run yet'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, marginTop: -8, flexWrap: 'wrap' }}>
            {cfg && dec && LevelIcon ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 999, background: cfg.bg, border: `1px solid ${cfg.color}30` }}>
                  <LevelIcon size={12} style={{ color: cfg.color }} />
                  <span style={{ fontSize: 12, fontWeight: 700, color: cfg.color, letterSpacing: '0.04em' }}>{cfg.label}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 999, background: dec.bg, border: `1px solid ${dec.border}` }}>
                  <div style={{ width: 7, height: 7, borderRadius: '50%', background: dec.color }} />
                  <span style={{ fontSize: 12, fontWeight: 700, color: dec.color, letterSpacing: '0.04em' }}>{dec.label}</span>
                </div>
              </>
            ) : (
              <div style={{
                padding: '7px 14px', borderRadius: 999,
                background: combinedError ? 'var(--red-lt)' : 'var(--ivory)',
                border: `1px solid ${combinedError ? '#fca5a5' : 'var(--border)'}`,
                fontSize: 12, fontWeight: 600,
                color: combinedError ? 'var(--red)' : 'var(--ink-4)',
              }}>
                {combinedError ? 'Submission Error — No Score' : 'Submit archive, PR, or diff above'}
              </div>
            )}
          </div>
        </div>

        {/* ── Right: Factor breakdown ── */}
        <div>
          <div className="text-label" style={{ marginBottom: 20 }}>Contributing Risk Factors</div>

          {!analysis && !loading && (
            <div className="card" style={{ padding: '28px', background: 'var(--pearl)', color: 'var(--ink-3)', fontSize: 14, lineHeight: 1.65 }}>
              Upload your application ZIP, connect a GitHub repository/PR, or paste a git diff above to run the full analysis pipeline and review explainable risk factors.
            </div>
          )}

          {loading && (
            <div className="card" style={{ padding: '32px', display: 'flex', alignItems: 'center', gap: 12, color: 'var(--ink-3)' }}>
              <Loader2 size={18} className="animate-spin" style={{ color: 'var(--violet)' }} />
              <span style={{ fontSize: 14 }}>Computing architecture topology, risk factors, and static/validation checks…</span>
            </div>
          )}

          {analysis && !loading && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {analysis.risk_factors.length === 0 ? (
                  <div className="card" style={{ padding: '18px 20px', color: 'var(--green)', fontSize: 13 }}>
                    Zero significant risk multipliers triggered (+0 pts).
                  </div>
                ) : (
                  analysis.risk_factors.map((f, i) => {
                    const { Icon, color } = getFactorStyle(f.name)
                    const pct = Math.min((f.points / 45) * 100, 100)
                    return (
                      <motion.div
                        key={`${f.name}-${i}`}
                        initial={{ opacity: 0, x: 20 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: i * 0.08 }}
                        className="card"
                        style={{ padding: '18px 20px' }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div style={{ width: 32, height: 32, borderRadius: 9, background: `${color}14`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <Icon size={14} style={{ color }} />
                            </div>
                            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)' }}>{f.name}</span>
                          </div>
                          <span style={{ fontSize: 20, fontWeight: 800, color, letterSpacing: '-0.03em' }}>+{f.points}</span>
                        </div>
                        <p style={{ fontSize: 12, color: 'var(--ink-3)', marginBottom: 10 }}>{f.description}</p>
                        <div style={{ height: 4, background: 'var(--fog)', borderRadius: 2, overflow: 'hidden' }}>
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${pct}%` }}
                            transition={{ delay: 0.2 + i * 0.08, duration: 0.7 }}
                            style={{ height: '100%', background: `linear-gradient(90deg, ${color}, ${color}bb)`, borderRadius: 2 }}
                          />
                        </div>
                      </motion.div>
                    )
                  })
                )}
              </div>

              {/* Changed files & decision explanation */}
              <div style={{ marginTop: 18, padding: '18px 20px', background: 'var(--ivory)', borderRadius: 16, border: '1px solid var(--border)' }}>
                <p style={{ fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.65 }}>
                  <strong style={{ color: 'var(--ink)' }}>Decision Engine Output: </strong>{analysis.reason}
                </p>
                {analysis.changed_files.length > 0 && (
                  <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {analysis.changed_files.slice(0, 20).map((cf) => (
                      <span
                        key={`${cf.file_path}-${cf.change_type}`}
                        style={{
                          fontFamily: 'ui-monospace, monospace',
                          fontSize: 11,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: 'white',
                          border: '1px solid var(--border)',
                          color: 'var(--ink-3)',
                        }}
                      >
                        {cf.file_path} ({cf.change_type}: +{cf.added_lines}/-{cf.deleted_lines})
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Project & Service Overview for External Archives / GitHub Repos */}
      {analysis?.project_overview && !loading && (
        <ProjectOverviewCard overview={analysis.project_overview} />
      )}
    </section>
  )
}
