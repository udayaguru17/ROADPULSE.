import { createContext } from 'react'
import type { User } from '@supabase/supabase-js'

export type AuthActionResult = {
  error: string | null
  message?: string
}

export type AuthContextValue = {
  user: User | null
  isLoading: boolean
  isConfigured: boolean
  initializationError: string | null
  signIn: (email: string, password: string) => Promise<AuthActionResult>
  signUp: (email: string, password: string) => Promise<AuthActionResult>
  signOut: () => Promise<AuthActionResult>
}

export const AuthContext = createContext<AuthContextValue | null>(null)
