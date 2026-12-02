import { useEffect, useState, useCallback } from 'react'
import { checkAllServices, type ServiceStatus } from '../lib/api'

export function useServiceHealth() {
  const [services, setServices] = useState<ServiceStatus[]>([])
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    setLoading(true)
    const data = await checkAllServices()
    setServices(data)
    setLoading(false)
  }, [])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 15000)
    return () => clearInterval(id)
  }, [refresh])

  return { services, loading, refresh }
}
