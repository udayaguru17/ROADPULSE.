export type SupabaseConnectionConfig = {
  url?: string
  anonKey?: string
}

export type SupabaseConnectionStatus =
  | { state: 'not-configured'; message: string }
  | { state: 'connected'; message: string }
  | { state: 'unavailable'; message: string }

const connectionTimeoutMs = 5_000

export async function checkSupabaseConnection(
  config: SupabaseConnectionConfig,
  fetcher: typeof fetch = fetch,
): Promise<SupabaseConnectionStatus> {
  const url = config.url?.trim()
  const anonKey = config.anonKey?.trim()

  if (!url || !anonKey) {
    return {
      state: 'not-configured',
      message: 'Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to enable Supabase.',
    }
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), connectionTimeoutMs)

  try {
    const healthUrl = new URL('/auth/v1/health', url)
    const response = await fetcher(healthUrl, {
      method: 'GET',
      headers: { apikey: anonKey },
      signal: controller.signal,
    })

    if (!response.ok) {
      return {
        state: 'unavailable',
        message: `Supabase health check returned HTTP ${response.status}.`,
      }
    }

    return { state: 'connected', message: 'Supabase API is reachable.' }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Unknown connection error.'
    return {
      state: 'unavailable',
      message: `Could not reach the Supabase API: ${reason}`,
    }
  } finally {
    clearTimeout(timeoutId)
  }
}
