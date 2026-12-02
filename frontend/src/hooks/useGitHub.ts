import { useState, useCallback, useEffect } from 'react'
import {
  extractApiError,
  gatewayApi,
  type GitHubBranchItem,
  type GitHubPullItem,
  type GitHubRepoItem,
  type GitHubStatusResponse,
} from '../lib/api'

export function useGitHub() {
  const [status, setStatus] = useState<GitHubStatusResponse | null>(null)
  const [repos, setRepos] = useState<GitHubRepoItem[]>([])
  const [branches, setBranches] = useState<GitHubBranchItem[]>([])
  const [pulls, setPulls] = useState<GitHubPullItem[]>([])
  const [busy, setBusy] = useState<boolean>(false)
  const [ghError, setGhError] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search)
    const oauthErr = params.get('github_error')
    return oauthErr ? `GitHub OAuth error: ${oauthErr}` : null
  })

  const refreshStatus = useCallback(async () => {
    try {
      const res = await gatewayApi.githubStatus()
      setStatus(res.data)
      return res.data
    } catch {
      return null
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams(window.location.search)
    const oauthErr = params.get('github_error')
    const oauthOk = params.get('github_connected')
    if (oauthErr || oauthOk) {
      params.delete('github_error')
      params.delete('github_connected')
      const qs = params.toString()
      const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`
      window.history.replaceState({}, '', cleanUrl)
    }

    gatewayApi
      .githubStatus()
      .then((res) => {
        if (!cancelled) setStatus(res.data)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const connectWithToken = useCallback(async (token: string) => {
    setBusy(true)
    setGhError(null)
    try {
      const res = await gatewayApi.githubConnectToken(token)
      setStatus(res.data)
      // Automatically load authenticated user's repositories
      const reposRes = await gatewayApi.githubRepos()
      setRepos(reposRes.data.repos)
      return true
    } catch (err) {
      setGhError(extractApiError(err, 'Failed to authenticate GitHub token'))
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  const disconnect = useCallback(async () => {
    setBusy(true)
    setGhError(null)
    try {
      const res = await gatewayApi.githubDisconnect()
      setStatus(res.data)
      setRepos([])
    } catch (err) {
      setGhError(extractApiError(err, 'Failed to disconnect GitHub session'))
    } finally {
      setBusy(false)
    }
  }, [])

  const loadRepos = useCallback(async (owner?: string) => {
    setBusy(true)
    setGhError(null)
    try {
      const res = await gatewayApi.githubRepos(owner?.trim() || undefined)
      setRepos(res.data.repos)
      return res.data.repos
    } catch (err) {
      setGhError(extractApiError(err, 'Failed to load GitHub repositories'))
      return []
    } finally {
      setBusy(false)
    }
  }, [])

  const loadRepoRefs = useCallback(async (owner: string, repo: string) => {
    setBusy(true)
    setGhError(null)
    try {
      const [brRes, prRes] = await Promise.all([
        gatewayApi.githubBranches(owner.trim(), repo.trim()),
        gatewayApi.githubPulls(owner.trim(), repo.trim(), 'all'),
      ])
      setBranches(brRes.data.branches)
      setPulls(prRes.data.pulls)
      return {
        repo: brRes.data.repo,
        branches: brRes.data.branches,
        pulls: prRes.data.pulls,
      }
    } catch (err) {
      setBranches([])
      setPulls([])
      setGhError(extractApiError(err, 'Failed to load repository branches & pull requests'))
      return null
    } finally {
      setBusy(false)
    }
  }, [])

  return {
    status,
    repos,
    branches,
    pulls,
    busy,
    ghError,
    clearGhError: () => setGhError(null),
    refreshStatus,
    connectWithToken,
    disconnect,
    loadRepos,
    loadRepoRefs,
  }
}
