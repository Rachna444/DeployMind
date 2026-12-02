/**
 * ProjectOverviewCard.tsx — Renders real project structure, services, dependency manifests,
 * Docker/Compose config, and static code/security findings from ZIP or GitHub analysis.
 */
import {
  Boxes,
  Code2,
  Container,
  FileCode2,
  Lock,
  Package,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import type { ProjectOverview } from '../lib/api'

const SEV_STYLE: Record<string, { color: string; bg: string; border: string }> = {
  critical: { color: '#991b1b', bg: '#fee2e2', border: '#fca5a5' },
  high: { color: '#dc2626', bg: '#fef2f2', border: '#fecaca' },
  medium: { color: '#d97706', bg: '#fef3c7', border: '#fde68a' },
  low: { color: '#4b5563', bg: '#f3f4f6', border: '#e5e7eb' },
}

export default function ProjectOverviewCard({ overview }: { overview: ProjectOverview }) {
  const sourceLabel =
    overview.source_type === 'zip_upload'
      ? 'Uploaded Project Archive'
      : overview.source_type === 'github_pr'
      ? 'GitHub Pull Request'
      : overview.source_type === 'github_compare'
      ? 'GitHub Branch Comparison'
      : 'Project Inspection'

  return (
    <div
      id="project-overview-panel"
      className="card"
      style={{
        marginTop: 48,
        padding: '28px 32px',
        background: 'white',
        border: '1px solid var(--border)',
      }}
    >
      {/* Header Row */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16, marginBottom: 22 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
            <span className="badge" style={{ background: 'var(--violet-lt)', color: 'var(--violet)', border: '1px solid var(--violet-mid)' }}>
              <Boxes size={10} />
              {sourceLabel}
            </span>
            <span className="badge" style={{ background: 'var(--green-lt)', color: 'var(--green)', border: '1px solid #6ee7b7' }}>
              <Lock size={10} />
              Static Inspection Only · Code Never Executed
            </span>
          </div>
          <h3 style={{ fontSize: 22, fontWeight: 800, color: 'var(--ink)', letterSpacing: '-0.025em' }}>
            {overview.project_name}
          </h3>
          <p style={{ fontSize: 13, color: 'var(--ink-3)', marginTop: 4, maxWidth: 760, lineHeight: 1.55 }}>
            {overview.baseline_explanation}
          </p>
        </div>

        {/* Languages & Frameworks */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxWidth: 420, justifyContent: 'flex-end' }}>
          {overview.frameworks.map((fw) => (
            <span
              key={fw}
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 600,
                background: 'var(--blue-lt)',
                color: 'var(--blue)',
              }}
            >
              {fw}
            </span>
          ))}
          {overview.languages.slice(0, 5).map((lang) => (
            <span
              key={lang.name}
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 600,
                background: 'var(--ivory)',
                color: 'var(--ink-2)',
                border: '1px solid var(--border)',
              }}
            >
              {lang.name} ({lang.file_count})
            </span>
          ))}
        </div>
      </div>

      {/* Key Explainable Findings Row */}
      {overview.explanations?.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 24 }}>
          {overview.explanations.map((exp) => (
            <div
              key={exp.title}
              style={{
                padding: '14px 16px',
                borderRadius: 14,
                background: 'var(--pearl)',
                border: '1px solid var(--border-soft)',
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--violet)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>
                {exp.title}
              </div>
              <p style={{ fontSize: 12, color: 'var(--ink-2)', lineHeight: 1.55 }}>{exp.detail}</p>
            </div>
          ))}
        </div>
      )}

      {/* Three-column Structure Details: Services | Manifests & Infra | Static Security Findings */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 18 }}>
        {/* Services & Dockerfiles */}
        <div style={{ padding: '16px 18px', borderRadius: 16, background: 'var(--ivory)', border: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <Container size={15} style={{ color: 'var(--blue)' }} />
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Services & Boundaries ({overview.services.length})
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 220, overflowY: 'auto' }}>
            {overview.services.map((svc) => {
              const isHub = overview.critical_services.includes(svc.name)
              return (
                <div key={svc.name} style={{ padding: '10px 12px', borderRadius: 10, background: 'white', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>{svc.name}</span>
                    {isHub && (
                      <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--violet)', background: 'var(--violet-lt)', padding: '2px 7px', borderRadius: 999 }}>
                        CRITICAL HUB
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 3, fontFamily: 'ui-monospace, monospace' }}>
                    {svc.path} · {svc.source}
                    {svc.ports.length > 0 ? ` · ports: ${svc.ports.join(', ')}` : ''}
                  </div>
                </div>
              )
            })}
            {overview.dockerfiles.length > 0 && (
              <div style={{ fontSize: 11, color: 'var(--ink-3)', paddingTop: 4 }}>
                <FileCode2 size={12} style={{ display: 'inline', marginRight: 5 }} />
                {overview.dockerfiles.length} Dockerfile(s) · {overview.compose_config ? `Compose: ${overview.compose_config.path}` : 'No Compose file'}
              </div>
            )}
          </div>
        </div>

        {/* Manifests & Infra Dependencies */}
        <div style={{ padding: '16px 18px', borderRadius: 16, background: 'var(--ivory)', border: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <Package size={15} style={{ color: 'var(--violet)' }} />
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Manifests & Drivers ({overview.manifests.length})
            </span>
          </div>
          {overview.manifests.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--ink-3)' }}>No dependency manifest files detected.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 220, overflowY: 'auto' }}>
              {overview.manifests.map((m) => (
                <div key={m.path} style={{ padding: '10px 12px', borderRadius: 10, background: 'white', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', fontFamily: 'ui-monospace, monospace' }}>{m.path}</span>
                    <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>{m.dependency_count} deps</span>
                  </div>
                  {m.unpinned_dependencies.length > 0 && (
                    <div style={{ fontSize: 11, color: 'var(--amber)', marginTop: 4 }}>
                      Unpinned: {m.unpinned_dependencies.slice(0, 4).join(', ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {overview.infrastructure_dependencies.length > 0 && (
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {overview.infrastructure_dependencies.map((inf) => (
                <span key={inf} style={{ fontSize: 10, fontWeight: 600, padding: '3px 8px', borderRadius: 999, background: 'white', border: '1px solid var(--border)', color: 'var(--ink-2)' }}>
                  <Code2 size={10} style={{ display: 'inline', marginRight: 4 }} />
                  {inf}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Static Risky Code & Config Patterns */}
        <div style={{ padding: '16px 18px', borderRadius: 16, background: 'var(--ivory)', border: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            {overview.risky_patterns.length > 0
              ? <ShieldAlert size={15} style={{ color: 'var(--red)' }} />
              : <ShieldCheck size={15} style={{ color: 'var(--green)' }} />}
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Static Code & Config Audit ({overview.risky_patterns.length})
            </span>
          </div>
          {overview.risky_patterns.length === 0 ? (
            <div style={{ padding: '12px', borderRadius: 10, background: 'white', border: '1px solid var(--border)', fontSize: 12, color: 'var(--green)' }}>
              No critical secrets, unsafe subprocess/eval sinks, or Dockerfile violations flagged.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 220, overflowY: 'auto' }}>
              {overview.risky_patterns.map((p, idx) => {
                const st = SEV_STYLE[p.severity] ?? SEV_STYLE.low
                return (
                  <div
                    key={`${p.file}-${p.line}-${idx}`}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: 'white',
                      border: `1px solid ${st.border}`,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, marginBottom: 3 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>{p.title}</span>
                      <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: st.bg, color: st.color, textTransform: 'uppercase' }}>
                        {p.severity}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, fontFamily: 'ui-monospace, monospace', color: 'var(--ink-4)', marginBottom: 3 }}>
                      {p.file}:{p.line}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.4 }}>{p.description}</div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
