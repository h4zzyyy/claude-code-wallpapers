declare module 'claude-code' {
  interface PluginState {
    wallpapers: { current: string; settled: string; isOpen: boolean }
  }
}

/** A wallpaper's id, such as "koi-pond", or "off". */
export type WallpaperId = string
