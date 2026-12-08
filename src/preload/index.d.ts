import type { ToolboxAPI } from '@shared/types'

declare global {
  interface Window {
    toolbox: ToolboxAPI
  }
}

export {}
