import { useState, useCallback, useEffect } from 'react'
import {
  extractApiError,
  gatewayApi,
  type AnalysisReport,
  type CanaryStatusResponse,
  type OperatorAuthStatus,
} from '../lib/api'

export function useCanary() {
  const [canaryStatus, setCanaryStatus] = useState<CanaryStatusResponse | null>(null)
  const [canaryLoading, setCanaryLoading] = useState<boolean>(false)
  const [canaryError, setCanaryError] = useState<string | null>(null)
  const [faultInjected, setFaultInjected] = useState<boolean>(false)
  const [operatorAuth, setOperatorAuth] = useState<OperatorAuthStatus | null>(null)
  const [authBusy, setAuthBusy] = useState<boolean>(false)
  const [authError, setAuthError] = useState<string | null>(null)

  const refreshAuth = useCallback(async () => {
    try {
      const res = await gatewayApi.authStatus()
      setOperatorAuth(res.data)
      return res.data
    } catch {
      return null
    }
  }, [])

  const refreshCanary = useCallback(async () => {
    try {
      const res = await gatewayApi.canaryStatus()
      setCanaryStatus(res.data)
      setCanaryError(null)
    } catch (err) {
      setCanaryStatus(null)
      setCanaryError(extractApiError(err, 'Failed to fetch canary status'))
    }
  }, [])

  useEffect(() => {
    void refreshCanary()
    void refreshAuth()
  }, [refreshCanary, refreshAuth])

  const loginOperator = useCallback(async (token: string) => {
    setAuthBusy(true)
    setAuthError(null)
    try {
      const res = await gatewayApi.authLogin(token)
      setOperatorAuth(res.data)
      setCanaryError(null)
      return true
    } catch (err) {
      setAuthError(extractApiError(err, 'Operator authentication failed'))
      return false
    } finally {
      setAuthBusy(false)
    }
  }, [])

  const logoutOperator = useCallback(async () => {
    setAuthBusy(true)
    setAuthError(null)
    try {
      const res = await gatewayApi.authLogout()
      setOperatorAuth(res.data)
    } catch (err) {
      setAuthError(extractApiError(err, 'Failed to sign out operator session'))
    } finally {
      setAuthBusy(false)
    }
  }, [])

  // Poll at 1s strictly while a live rollout is IN_PROGRESS
  useEffect(() => {
    if (canaryStatus?.state !== 'IN_PROGRESS') return
    const timer = setInterval(() => {
      void refreshCanary()
    }, 1000)
    return () => clearInterval(timer)
  }, [canaryStatus?.state, refreshCanary])

  const deployCanary = useCallback(async (analysis: AnalysisReport | null, autoProgress = true) => {
    if (!analysis) {
      setCanaryError('Run deployment analysis before starting a canary rollout.')
      return null
    }
    setCanaryLoading(true)
    setCanaryError(null)
    try {
      const policy = analysis.rollout_policy
      const initialWeight = policy?.initial_canary_weight && policy.initial_canary_weight < 100
        ? policy.initial_canary_weight
        : analysis.risk_level === 'HIGH'
        ? 5
        : 10
      const steps = policy?.steps && policy.steps.length > 1
        ? policy.steps
        : analysis.risk_level === 'HIGH'
        ? [5, 15, 50, 100]
        : [10, 25, 50, 100]

      const res = await gatewayApi.canaryDeploy({
        initial_weight: initialWeight,
        steps,
        step_interval_seconds: policy?.step_interval_seconds || 2.5,
        max_error_rate_pct: policy?.max_error_rate_pct ?? (analysis.risk_level === 'HIGH' ? 1.0 : 5.0),
        max_latency_ms: policy?.max_latency_ms ?? (analysis.risk_level === 'HIGH' ? 1000 : 1500),
        auto_progress: autoProgress,
        risk_score: analysis.risk_score,
        risk_level: analysis.risk_level,
        decision: analysis.final_decision,
        decision_reason: analysis.reason,
        analysis_id: analysis.analysis_id,
      })
      setCanaryStatus(res.data)
      return res.data
    } catch (err) {
      setCanaryError(extractApiError(err, 'Canary deployment failed'))
      return null
    } finally {
      setCanaryLoading(false)
    }
  }, [])

  const promoteCanary = useCallback(async () => {
    setCanaryLoading(true)
    setCanaryError(null)
    try {
      const res = await gatewayApi.canaryPromote()
      setCanaryStatus(res.data)
      return res.data
    } catch (err) {
      setCanaryError(extractApiError(err, 'Failed to promote canary stage'))
      return null
    } finally {
      setCanaryLoading(false)
    }
  }, [])

  const rollbackCanary = useCallback(async (reason?: string) => {
    setCanaryLoading(true)
    setCanaryError(null)
    try {
      const res = await gatewayApi.canaryRollback(reason)
      setCanaryStatus(res.data)
      return res.data
    } catch (err) {
      setCanaryError(extractApiError(err, 'Failed to roll back canary'))
      return null
    } finally {
      setCanaryLoading(false)
    }
  }, [])

  const resetCanary = useCallback(async () => {
    setCanaryLoading(true)
    setCanaryError(null)
    try {
      const res = await gatewayApi.canaryReset()
      setCanaryStatus(res.data)
      return res.data
    } catch (err) {
      setCanaryError(extractApiError(err, 'Failed to reset canary state'))
      return null
    } finally {
      setCanaryLoading(false)
    }
  }, [])

  const sendProbeTraffic = useCallback(async (count = 10) => {
    setCanaryLoading(true)
    setCanaryError(null)
    try {
      const res = await gatewayApi.canaryProbe(count)
      setCanaryStatus(res.data.status)
      return res.data
    } catch (err) {
      setCanaryError(extractApiError(err, 'Failed to send probe traffic'))
      return null
    } finally {
      setCanaryLoading(false)
    }
  }, [])

  const toggleCanaryFault = useCallback(async (unhealthy: boolean) => {
    setCanaryError(null)
    try {
      await gatewayApi.canaryFault(unhealthy)
      setFaultInjected(unhealthy)
      await refreshCanary()
    } catch (err) {
      setCanaryError(extractApiError(err, 'Failed to toggle canary fault'))
    }
  }, [refreshCanary])

  return {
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
    refreshCanary,
    deployCanary,
    promoteCanary,
    rollbackCanary,
    resetCanary,
    sendProbeTraffic,
    toggleCanaryFault,
  }
}
