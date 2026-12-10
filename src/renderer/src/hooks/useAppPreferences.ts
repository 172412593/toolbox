import { useCallback, useEffect, useState } from 'react'

const FAVORITES_KEY = 'toolbox.favorites.v1'
const THEME_KEY = 'toolbox.theme.v1'
const SIDEBAR_COLLAPSED_KEY = 'toolbox.sidebar.collapsed.v1'
const SIDEBAR_GROUPS_KEY = 'toolbox.sidebar.groups.v1'

export function useAppPreferences() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY)
      return saved === 'light' ? 'light' : 'dark'
    } catch {
      return 'dark'
    }
  })

  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(FAVORITES_KEY)
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })

  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(SIDEBAR_GROUPS_KEY)
      const parsed = raw ? (JSON.parse(raw) as Record<string, boolean>) : {}
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  })

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'dark') {
      root.classList.add('dark')
    } else {
      root.classList.remove('dark')
    }
    try {
      localStorage.setItem(THEME_KEY, theme)
    } catch {
      // Ignore storage quota errors
    }
    window.toolbox?.app.setThemeOverlay(theme).catch(() => undefined)
  }, [theme])

  useEffect(() => {
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites))
    } catch {
      // Ignore storage quota errors
    }
  }, [favorites])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? '1' : '0')
    } catch {
      // Ignore storage quota errors
    }
  }, [sidebarCollapsed])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_GROUPS_KEY, JSON.stringify(collapsedGroups))
    } catch {
      // Ignore storage quota errors
    }
  }, [collapsedGroups])

  const toggleFavorite = useCallback((pluginId: string) => {
    setFavorites((prev) =>
      prev.includes(pluginId) ? prev.filter((id) => id !== pluginId) : [...prev, pluginId]
    )
  }, [])

  const toggleSidebarGroup = useCallback((groupKey: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))
  }, [])

  return {
    theme,
    setTheme,
    favorites,
    toggleFavorite,
    sidebarCollapsed,
    setSidebarCollapsed,
    collapsedGroups,
    toggleSidebarGroup
  }
}
