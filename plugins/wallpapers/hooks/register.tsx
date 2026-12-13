import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ThemeSetArgs, Timer } from 'claude-code'

import { makeColors } from './make-colors.js'
import { STILLS, THUMBS } from './stills'

// Eight live ASCII tile wallpapers, drawn by the shader in ascii.ts behind the chat.
// Every session starts on Claude Code; /wallpaper opens the picker above the message box.

type Wall = { id: string; label: string; words: string[]; mode: 'light' | 'dark'; accent: string; s: string[]; t: [string, string, string] }

// In the order of the picker and of the shader's values w0 to w7.
const WALLS: Wall[] = [
  { id: 'claude-code', label: 'Claude Code', words: ['claude', 'code', 'default'], mode: 'dark', accent: '#d97757', s: ['#16120f', '#1d1814', '#241e19', '#2a231d'], t: ['#f4ede6', '#cdbfb3', '#a3958a'] },
  { id: 'cloud-drift', label: 'Cloud Drift', words: ['cloud', 'clouds', 'sky', 'drift'], mode: 'light', accent: '#1f7ae0', s: ['#dcecfa', '#e8f3fc', '#f4f9fe'], t: ['#10243a', '#34506b', '#4c6782'] },
  { id: 'honu-lagoon', label: 'Honu Lagoon', words: ['honu', 'lagoon', 'fish', 'turtle'], mode: 'dark', accent: '#3fd0c9', s: ['#062a33', '#0a333d', '#0d3b47', '#104250'], t: ['#e6fbf8', '#b9e3de', '#8fc2bc'] },
  { id: 'koi-pond', label: 'Koi Pond', words: ['koi', 'pond'], mode: 'dark', accent: '#ff8a3d', s: ['#0c241e', '#112d26', '#15352d', '#193c33'], t: ['#eaf7f1', '#bfdccf', '#96bcab'] },
  { id: 'jellyfish', label: 'Jellyfish', words: ['jelly', 'jellyfish', 'jellies'], mode: 'dark', accent: '#ff8fd0', s: ['#070f24', '#0c162e', '#101c37', '#14223f'], t: ['#eef1ff', '#c3cbe6', '#9aa5c8'] },
  { id: 'paper-boats', label: 'Paper Boats', words: ['paper', 'boats', 'boat'], mode: 'dark', accent: '#e8833a', s: ['#0b2427', '#102c30', '#143439', '#183c41'], t: ['#e8f6f6', '#bcdcdc', '#93bcbc'] },
  { id: 'fireflies', label: 'Fireflies', words: ['fireflies', 'firefly', 'fire', 'flies'], mode: 'dark', accent: '#f2d64b', s: ['#06110b', '#0b1a11', '#0f2116', '#13281b'], t: ['#eef6e8', '#c5d8bd', '#9db594'] },
  { id: 'moonlit', label: 'Moonlit', words: ['moon', 'moonlit', 'night'], mode: 'dark', accent: '#8fa8ff', s: ['#0a1230', '#0f1838', '#131e41', '#172449'], t: ['#eef0fb', '#c6cae6', '#9ea4c8'] },
]

const DEFAULT = 'claude-code'
const OFF = 'off'
const SCENE = 'ascii'
// The colours and the still picture follow once the circle has opened, so the reveal plays undisturbed.
const SETTLE_MS = 1100

const current = atom({ plugin: 'wallpapers', key: 'current' } as const, DEFAULT)
const settled = atom({ plugin: 'wallpapers', key: 'settled' } as const, DEFAULT)
const isOpen = atom({ plugin: 'wallpapers', key: 'isOpen' } as const, false)

const ROLES = { danger: '#e5484d', success: '#3fb950', warning: '#f0a020', pro: '#a98bff' }

const LOOKS: Record<string, ThemeSetArgs> = {}
for (const w of WALLS) {
  const anchors: { 'surface-0': string; 'text-primary': string } & Record<string, string> = {
    'surface-0': w.s[0] ?? '#000000',
    'text-primary': w.t[0],
    'text-secondary': w.t[1],
    'text-muted': w.t[2],
  }
  w.s.forEach((hex, i) => {
    anchors[`surface-${i}`] = hex
  })
  const half = { gray: { anchors } }
  const { theme } = makeColors({
    label: w.label,
    only: w.mode,
    roles: { ...ROLES, accent: w.accent },
    ...(w.mode === 'light' ? { light: half } : { dark: half }),
  })
  LOOKS[w.id] = {
    colors: theme,
    backdrop: { scene: SCENE, glass: { blur: 0, tint: w.s[0] ?? '#000000', opacity: w.mode === 'light' ? 0.2 : 0.3 } },
  }
}

function indexOf(id: string): number {
  const i = WALLS.findIndex(w => w.id === id)
  return i < 0 ? 0 : i
}

function oneHot(id: string): Record<string, number> {
  const k = indexOf(id)
  const out: Record<string, number> = {}
  for (let i = 0; i < 8; i++) {
    out[`w${i}`] = i === k ? 1 : 0
  }
  return out
}

// A pick stored by an earlier version of the mod (0.2.0 named these two differently and had Pixel Reef).
const OLD_IDS: Record<string, string> = { claude: 'claude-code', lagoon: 'honu-lagoon' }

function known(id: string): string {
  if (id === OFF || WALLS.some(w => w.id === id)) return id
  return OLD_IDS[id] ?? DEFAULT
}

function find(text: string): string | undefined {
  const q = text.trim().toLowerCase()
  if (q === '') return undefined
  if (q === OFF || q === 'none' || q === 'clear') return OFF
  const n = Number(q)
  if (Number.isInteger(n) && n >= 1 && n <= WALLS.length) return WALLS[n - 1]?.id
  const flat = q.replace(/[\s_-]+/g, '')
  const byId = WALLS.find(w => w.id.replace(/-/g, '') === flat)
  if (byId !== undefined) return byId.id
  const words = q.split(/[\s_-]+/)
  return WALLS.find(w => words.some(word => w.words.some(x => x.startsWith(word))))?.id
}

let settleTimer: Timer | undefined

async function settle($: EngineInterface, id: string): Promise<void> {
  await update($, settled, () => id)
  const look = LOOKS[id]
  if (look === undefined) return
  const set = await $.theme.set(look)
  if (!set.isDrawn) {
    $.ui.toast(set.reason)
  }
}

async function pick($: EngineInterface, id: string): Promise<void> {
  const was = await read($, current)
  await update($, current, () => id)
  settleTimer?.cancel()
  settleTimer = undefined
  if (id === OFF) {
    await $.theme.clear()
    return
  }
  if (was === OFF) {
    // Nothing is drawn yet, so there is no circle to wait for.
    await settle($, id)
    return
  }
  settleTimer = $.clock.after(SETTLE_MS, () => {
    void settle($, id)
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'wallpaper',
      description: 'Pick a live ASCII wallpaper: /wallpaper opens the picker, /wallpaper koi sets one, /wallpaper off',
    })
    // A reload keeps the pick; a new session starts on Claude Code.
    const stored = await read($, current)
    const id = known(stored)
    if (id !== stored) {
      await update($, current, () => id)
    }
    if (id !== OFF) {
      await settle($, id)
    }
    return next(e)
  })

  on('command.run', { command: 'wallpaper' }, async ($, e) => {
    const args = e.args.trim()
    if (args === '') {
      const open = await update($, isOpen, value => !value)
      return { text: open ? 'Pick a wallpaper above the message box.' : 'Picker closed.' }
    }
    const id = find(args)
    if (id === undefined) {
      return { text: `No wallpaper called "${args}". Try: ${WALLS.map(w => w.words[0]).join(', ')}, or off.` }
    }
    await pick($, id)
    return { text: id === OFF ? 'Wallpaper off.' : `Wallpaper: ${WALLS[indexOf(id)]?.label ?? id}` }
  })

  on('ui.render', { component: 'Backdrop' }, async ($, e, next) => {
    if (e.surface !== 'desktop' && e.surface !== 'mobile') {
      return next(e)
    }
    if (e.props.plugin !== 'wallpapers' || e.props.scene !== SCENE) {
      return next(e)
    }
    const id = known(await read($, current))
    const still = e.surface === 'mobile' ? id : known(await read($, settled))
    const label = WALLS[indexOf(id)]?.label ?? 'Wallpaper'
    const { Shader, Svg } = $.ui.resolve(e)
    return (
      <Shader module="./ascii.ts" values={oneHot(id)}>
        <Svg source={STILLS[still] ?? STILLS[DEFAULT] ?? ''} alt={`${label}: a live wallpaper drawn in character tiles`} />
      </Shader>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!(await read($, isOpen))) {
      return next(e)
    }
    const picked = known(await read($, current))
    const { Box, Button, Text } = $.ui.resolve(e)
    const Svg = e.surface === 'desktop' || e.surface === 'mobile' ? $.ui.resolve(e).Svg : undefined

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={2} alignItems="center">
          <Text bold>/wallpaper</Text>
          <Text dimColor>Click one or press 1 to 8</Text>
          <Button key="close" role="dismiss" label="Close" onPress={() => update($, isOpen, () => false)} />
        </Box>
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {WALLS.map((w, i) => (
            <Box key={w.id} flexDirection="column" gap={0} alignItems="center">
              {Svg !== undefined && <Svg source={THUMBS[w.id] ?? ''} alt={w.label} width={128} height={72} />}
              <Button
                key={`pick-${w.id}`}
                hotkey={String(i + 1)}
                label={w.id === picked ? `${w.label} ✓` : w.label}
                variant={w.id === picked ? 'primary' : 'secondary'}
                onPress={() => pick($, w.id)}
              />
            </Box>
          ))}
        </Box>
      </Box>
    )
  })
}
