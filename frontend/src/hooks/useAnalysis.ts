import { useState, useCallback, useEffect, useRef } from 'react'
import {
  gatewayApi,
  DIFF_PRESETS,
  extractApiError,
  type AnalysisReport,
  type DependencyGraphResult,
  type GitHubAnalyzePayload,
  type ProjectInspectResponse,
} from '../lib/api'

export function useAnalysis() {
  const [diffText, setDiffTextState] = useState<string>(DIFF_PRESETS[0].diff)
  const [executeValidations, setExecuteValidationsState] = useState<boolean>(true)
  const diffRef = useRef<string>(DIFF_PRESETS[0].diff)
  const execRef = useRef<boolean>(true)

  const [analysis, setAnalysis] = useState<AnalysisReport | null>(null)
  const [architecture, setArchitecture] = useState<DependencyGraphResult | null>(null)
  const [inspectedProject, setInspectedProject] = useState<ProjectInspectResponse | null>(null)
  const [inspecting, setInspecting] = useState<boolean>(false)
  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)

  const setDiffText = useCallback((val: string) => {
    diffRef.current = val
    setDiffTextState(val)
  }, [])

  const setExecuteValidations = useCallback((val: boolean) => {
    execRef.current = val
    setExecuteValidationsState(val)
  }, [])

  const fetchArchitecture = useCallback(async () => {
    try {
      const res = await gatewayApi.architecture()
      setArchitecture(res.data)
    } catch {
      setArchitecture(null)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    gatewayApi
      .architecture()
      .then((res) => {
        if (!cancelled) setArchitecture(res.data)
      })
      .catch(() => {
        if (!cancelled) setArchitecture(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const applyReport = useCallback((report: AnalysisReport) => {
    setAnalysis(report)
    if (report.dependency_graph) {
      setArchitecture(report.dependency_graph)
    }
    return report
  }, [])

  const runAnalysis = useCallback(
    async (overrideDiff?: string, overrideExecute?: boolean) => {
      const payloadDiff = overrideDiff !== undefined ? overrideDiff : diffRef.current
      const payloadExec = overrideExecute !== undefined ? overrideExecute : execRef.current

      setLoading(true)
      setError(null)
      try {
        const res = await gatewayApi.analyze({
          diff_text: payloadDiff,
          execute_validations: payloadExec,
        })
        return applyReport(res.data)
      } catch (err) {
        setAnalysis(null)
        setError(extractApiError(err, 'Failed to execute deployment analysis'))
        return null
      } finally {
        setLoading(false)
      }
    },
    [applyReport]
  )

  const inspectArchive = useCallback(async (file: File) => {
    setInspecting(true)
    setError(null)
    try {
      const res = await gatewayApi.inspectProjectArchive(file)
      setInspectedProject(res.data)
      if (res.data.summary?.dependency_graph) {
        setArchitecture(res.data.summary.dependency_graph as unknown as DependencyGraphResult)
      }
      return res.data
    } catch (err) {
      setInspectedProject(null)
      setError(extractApiError(err, 'Failed to inspect project archive'))
      return null
    } finally {
      setInspecting(false)
    }
  }, [])

  const analyzeArchive = useCallback(
    async (formData: FormData) => {
      setLoading(true)
      setError(null)
      try {
        const res = await gatewayApi.analyzeProjectArchive(formData)
        return applyReport(res.data)
      } catch (err) {
        setAnalysis(null)
        setError(extractApiError(err, 'Archive analysis failed'))
        return null
      } finally {
        setLoading(false)
      }
    },
    [applyReport]
  )

  const analyzeGitHub = useCallback(
    async (payload: GitHubAnalyzePayload) => {
      setLoading(true)
      setError(null)
      try {
        const res = await gatewayApi.githubAnalyze(payload)
        return applyReport(res.data)
      } catch (err) {
        setAnalysis(null)
        setError(extractApiError(err, 'GitHub PR/branch analysis failed'))
        return null
      } finally {
        setLoading(false)
      }
    },
    [applyReport]
  )

  return {
    diffText,
    setDiffText,
    executeValidations,
    setExecuteValidations,
    analysis,
    architecture,
    inspectedProject,
    setInspectedProject,
    inspecting,
    loading,
    error,
    runAnalysis,
    inspectArchive,
    analyzeArchive,
    analyzeGitHub,
    fetchArchitecture,
    clearError: () => setError(null),
  }
}
