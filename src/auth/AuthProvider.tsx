import {
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import { AuthContext, type AuthContextValue } from './authContext'
import { isSupabaseConfigured, supabase } from '../lib/supabase'

export type { AuthActionResult } from './authContext'

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected authentication error occurred.'
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthContextValue['user']>(null)
  const [isLoading, setIsLoading] = useState(isSupabaseConfigured)
  const [initializationError, setInitializationError] = useState<string | null>(null)

  useEffect(() => {
    if (!supabase) return

    let active = true
    let sessionResolved = false
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return
      sessionResolved = true
      setUser(session?.user ?? null)
      setInitializationError(null)
      setIsLoading(false)
    })

    void supabase.auth.getSession()
      .then(({ data, error }) => {
        if (!active || sessionResolved) return
        sessionResolved = true
        setUser(data.session?.user ?? null)
        setInitializationError(error?.message ?? null)
        setIsLoading(false)
      })
      .catch((error: unknown) => {
        if (!active || sessionResolved) return
        sessionResolved = true
        setUser(null)
        setInitializationError(getErrorMessage(error))
        setIsLoading(false)
      })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  const signIn: AuthContextValue['signIn'] = async (email, password) => {
    if (!supabase) {
      return { error: 'Supabase is not configured. Set the required Vite environment variables.' }
    }

    try {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
      return { error: error?.message ?? null }
    } catch (error) {
      return { error: getErrorMessage(error) }
    }
  }

  const signUp: AuthContextValue['signUp'] = async (email, password) => {
    if (!supabase) {
      return { error: 'Supabase is not configured. Set the required Vite environment variables.' }
    }

    try {
      const { data, error } = await supabase.auth.signUp({ email: email.trim(), password })
      if (error) return { error: error.message }

      return {
        error: null,
        message: data.session ? undefined : 'Check your email to confirm your account, then sign in.',
      }
    } catch (error) {
      return { error: getErrorMessage(error) }
    }
  }

  const signOut: AuthContextValue['signOut'] = async () => {
    if (!supabase) return { error: 'Supabase is not configured.' }

    try {
      const { error } = await supabase.auth.signOut()
      return { error: error?.message ?? null }
    } catch (error) {
      return { error: getErrorMessage(error) }
    }
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isConfigured: isSupabaseConfigured,
        initializationError,
        signIn,
        signUp,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}
