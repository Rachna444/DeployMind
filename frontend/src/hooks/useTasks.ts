import { useEffect, useState, useCallback } from 'react'
import { extractApiError, gatewayApi, type Task } from '../lib/api'

export function useTasks() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const res = await gatewayApi.listTasks()
      setTasks(Array.isArray(res.data) ? res.data : [])
      setError(null)
    } catch (err: unknown) {
      setError(extractApiError(err, 'Failed to fetch tasks'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 10000)
    return () => clearInterval(id)
  }, [refresh])

  const createTask = async (title: string, payload?: Record<string, unknown>) => {
    const res = await gatewayApi.createTask({ title, payload: payload ?? {} })
    setTasks((prev) => [...prev, res.data])
    setError(null)
    return res.data
  }

  const processTask = async (taskId: string) => {
    const res = await gatewayApi.processTask(taskId)
    await refresh()
    if (res.data && typeof res.data === 'object' && 'error' in res.data && res.data.error) {
      throw new Error(String(res.data.message || res.data.error))
    }
    return res.data
  }

  return { tasks, loading, error, refresh, createTask, processTask }
}
