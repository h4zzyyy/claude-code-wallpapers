// Live ASCII wallpapers, played on the GPU behind the conversation.
// Every shape lives on a fixed grid of 16 point cells. A cell is empty, a tile with a character,
// or a loose character with no tile. Low resolution buffers decide each cell (scene, motion,
// pointer) and the soft glows; the picture draws the sky, light shafts, grid, tiles and characters.
// The characters are drawn once into a small distance-field font (the font buffer), then sampled.
// Written in scalar style so tools/preview.mjs can run the same file on the CPU.
// y runs up: 0 is the bottom of the window.

import {
  PI, abs, atan, box, buffer, clamp, composer, cos, exp, floor, fract, length, max, min, mix, mod,
  picture, pointers, pow, px, range, shader, sin, size, smoothstep, sqrt, table, time, values, vec2, vec4,
} from 'claude-code/shader'
import type { Box, Buffer, vec4 as Vec4 } from 'claude-code/shader'

// One value a wall, 1 for the one showing. The app eases values to a new set, so the wall whose
// value starts to rise is the one being picked, known on the first frame of the change.
const v = values({ w0: [0, 1], w1: [0, 1], w2: [0, 1], w3: [0, 1], w4: [0, 1], w5: [0, 1], w6: [0, 1], w7: [0, 1] })

const CELL = 16
const GS = 11
const REVEAL = 0.85

// Per wall, four rows: top rgb + grid alpha, bottom rgb + character shade, two light shafts (x, width, strength, slant).
const BG = table([
  [0.125, 0.094, 0.082, 0.04], [0.086, 0.07, 0.062, 0.3], [0.63, 0.07, 0.035, 0.08], [0.95, 0.04, 0.02, 0.05],
  [0.36, 0.66, 0.93, 0.09], [0.66, 0.84, 0.97, 0.6], [0.17, 0.07, 0.08, 0.04], [0.86, 0.06, 0.07, -0.03],
  [0.17, 0.72, 0.8, 0.06], [0.04, 0.46, 0.57, 0.38], [0.14, 0.07, 0.12, 0.06], [0.88, 0.06, 0.14, 0.05],
  [0.25, 0.6, 0.52, 0.06], [0.16, 0.45, 0.4, 0.38], [0.15, 0.06, 0.2, 0.05], [0.82, 0.05, 0.1, 0.04],
  [0.06, 0.22, 0.4, 0.05], [0.03, 0.1, 0.21, 0.42], [0.68, 0.11, 0.14, 0.04], [0.2, 0.06, 0.07, 0.03],
  [0.2, 0.48, 0.52, 0.06], [0.1, 0.32, 0.36, 0.42], [0.12, 0.07, 0.14, 0.05], [0.88, 0.06, 0.12, 0.04],
  [0.035, 0.085, 0.065, 0.05], [0.04, 0.11, 0.08, 0.32], [0.5, 0.2, 0.0, 0.0], [0.5, 0.2, 0.0, 0.0],
  [0.035, 0.06, 0.15, 0.05], [0.08, 0.14, 0.34, 0.36], [0.5, 0.2, 0.0, 0.0], [0.5, 0.2, 0.0, 0.0],
])

// Cloud Drift clouds: x, y (fractions of the window), size, drift speed in points a second.
const CLOUDS = table([
  [0.47, 0.78, 1.25, 9], [0.77, 0.87, 0.85, 12], [0.7, 0.51, 0.75, 8], [0.34, 0.36, 1.0, 10],
  [0.93, 0.3, 0.75, 7], [0.17, 0.43, 0.5, 11], [0.19, 0.91, 0.75, 9],
])

// Koi Pond lily pads: x, y, radius in cells, 1 with a flower.
const PADS = table([
  [0.66, 0.89, 2.3, 0], [0.885, 0.81, 3.2, 1], [0.83, 0.5, 2.6, 0], [0.95, 0.27, 3.0, 0], [0.29, 0.07, 2.5, 1], [0.22, 0.63, 1.8, 0],
])

// Paper Boats: x, y, size, heading.
const BOATS = table([
  [0.77, 0.77, 1.6, 1.15], [0.53, 0.44, 1.2, 0.95], [0.22, 0.68, 1.0, 0.55], [0.27, 0.3, 1.0, 0.85], [0.92, 0.31, 0.9, 0.5],
])

// ---------- small helpers

function hash(x: number, y: number): number {
  let a = fract(x * 0.1031)
  let b = fract(y * 0.1031)
  let c = a
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33)
  a = a + d
  b = b + d
  c = c + d
  return fract((a + b) * c)
}

function hash3(x: number, y: number, z: number): number {
  let a = fract(x * 0.1031)
  let b = fract(y * 0.1031)
  let c = fract(z * 0.1031)
  const d = a * (c + 31.32) + b * (b + 31.32) + c * (a + 31.32)
  a = a + d
  b = b + d
  c = c + d
  return fract((a + b) * c)
}

function noise1(x: number, s: number): number {
  const i = floor(x)
  const f = fract(x)
  return mix(hash(i, s), hash(i + 1, s), f * f * (3 - 2 * f))
}

function seg(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = x - ax
  const pay = y - ay
  const bax = bx - ax
  const bay = by - ay
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1)
  return length(vec2(pax - bax * h, pay - bay * h))
}

function dist(ax: number, ay: number, bx: number, by: number): number {
  return length(vec2(ax - bx, ay - by))
}

// A cell: kind 1 tile with a dark character, 2 a loose character, 3 a tile with a light character.
function enc(kind: number, glyph: number, alpha: number): number {
  return kind + 4 * glyph + 128 * floor(clamp(alpha, 0.07, 1) * 15 + 0.5)
}

function put(out: Box<Vec4>, r: number, g: number, b: number, kind: number, glyph: number, alpha: number): number {
  out.v = vec4(r, g, b, enc(kind, glyph, alpha))
  return 1
}

// Characters: 1 S, 2 t, 3 %, 4 ;, 5 :, 6 ., 7 , 8 ', 9 o, 10 X, 11 v, 12 ^, 13 ~
function tileGlyph(set: number, cx: number, cy: number, t: number, rate: number): number {
  const step = floor(t * rate + hash(cx + 3.1, cy + 7.7) * 9)
  const r = hash3(cx, cy, step)
  if (set < 0.5) {
    return r < 0.3 ? 1 : r < 0.58 ? 2 : r < 0.84 ? 3 : 4
  }
  if (set < 1.5) {
    return r < 0.3 ? 2 : r < 0.55 ? 3 : r < 0.8 ? 4 : 5
  }
  if (set < 2.5) {
    return r < 0.28 ? 1 : r < 0.55 ? 2 : r < 0.78 ? 3 : r < 0.9 ? 4 : 10
  }
  return r < 0.36 ? 1 : r < 0.62 ? 10 : r < 0.84 ? 2 : 3
}

function dust(cx: number, cy: number, t: number): number {
  const r = hash3(cx + 17.0, cy + 5.0, floor(t * 0.7 + hash(cx, cy) * 6))
  return r < 0.28 ? 6 : r < 0.48 ? 7 : r < 0.66 ? 8 : r < 0.84 ? 5 : 9
}

// ---------- scenes: each decides one cell, drawing later layers over earlier ones

// 0 Claude Code: a warm sunburst in the upper right of a dark room
function sClaude(out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  const hs = hash(cx * 1.7 + 11, cy * 1.3 + 5)
  if (hs < 0.02) {
    const tw = 0.5 + 0.5 * sin(t * (0.4 + hs * 25) + hs * 300)
    if (tw > 0.3) {
      put(out, hs < 0.007 ? 0.86 : 0.58, hs < 0.007 ? 0.46 : 0.47, hs < 0.007 ? 0.32 : 0.42, 2, dust(cx, cy, t), 0.42 * tw)
    }
  }
  const dx = X - 0.85 * W
  const dy = Y - 0.7 * H
  const r = length(vec2(dx, dy)) / k
  const a = atan(dy, dx)
  const sector = PI / 6
  const kk = floor(a / sector + 0.5)
  const jit = (hash3(cx, cy, floor(t * 1.3)) - 0.5) * 0.6 * CELL
  let fill = r < (2.9 + 0.35 * sin(t * 1.1)) * CELL + jit ? 1 : 0
  let near = 0
  for (const j of range(3)) {
    const ri = kk - 1 + j
    const ray = mod(ri, 12)
    const hi = hash(ray, 3.7)
    const flat = abs(mod(ray, 6)) < 0.5 ? 1 : 0
    const len = (flat > 0.5 ? 12.6 : 6.4 + 5.2 * hi) * CELL + 1.5 * CELL * sin(t * (0.5 + 0.5 * hi) + hi * 20)
    const hw = (flat > 0.5 ? 0.5 : 0.5 + 0.55 * hash(ray, 9.1)) * CELL * (1 - 0.3 * clamp(r / len, 0, 1))
    const ang = ri * sector + (1 - flat) * 0.24 * (hash(ray, 5.3) - 0.5) + 0.04 * sin(t * 0.3 + hi * 9)
    const ca = cos(ang)
    const sa = sin(ang)
    const along = (dx * ca + dy * sa) / k
    const across = abs(dy * ca - dx * sa) / k
    if (along > 0 && along < len + jit && across < hw + jit * 0.4) {
      fill = 1
    }
    if (along > 0 && along < len + 2.5 * CELL && across < hw + 1.2 * CELL) {
      near = 1
    }
  }
  if (fill > 0.5) {
    const q = clamp(r / (12 * CELL), 0, 1)
    const lo = q < 0.3 ? q / 0.3 : 1
    const hi2 = q < 0.3 ? 0 : (q - 0.3) / 0.7
    const br = 0.94 + 0.1 * hash(cx, cy)
    const rr = mix(mix(0.93, 0.87, lo), 0.77, hi2) * br
    const gg = mix(mix(0.8, 0.54, lo), 0.41, hi2) * br
    const bb = mix(mix(0.74, 0.43, lo), 0.31, hi2) * br
    return put(out, rr, gg, bb, 1, tileGlyph(0, cx, cy, t, 1.4), 1 - 0.35 * smoothstep(0.75, 1.0, q))
  }
  if (near > 0.5 && hash3(cx, cy, floor(t * 0.8)) < 0.3) {
    return put(out, 0.8, 0.5, 0.4, 2, dust(cx, cy, t), 0.5)
  }
  return 0
}

// 1 Cloud Drift: tiled clouds drifting right across a bright sky, birds flapping
function sCloud(out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  if (hash(cx * 2.3, cy * 1.9) < 0.006) {
    put(out, 1, 1, 1, 2, 6, 0.45 * (0.5 + 0.5 * sin(t * 0.9 + cx)))
  }
  let best = -2.0
  let bottom = 0.0
  let unit = 1.0
  for (const i of range(7)) {
    const c = CLOUDS.at(i)
    const s = c.z * k * CELL
    const span = W + 40 * s
    const xc = mod(c.x * W + c.w * t + 20 * s, span) - 20 * s
    const yc = c.y * H
    const ax = (X - xc) / (8 * s)
    const ay = (Y - yc) / (2.2 * s)
    const bx = (X - xc + 2 * s) / (4 * s)
    const by = (Y - yc - 1.2 * s) / (2.8 * s)
    const ex = (X - xc - 2.6 * s) / (3.5 * s)
    const ey = (Y - yc - 0.9 * s) / (2.4 * s)
    let f = max(1 - ax * ax - ay * ay, max(1 - bx * bx - by * by, 1 - ex * ex - ey * ey))
    if (Y < yc - 1.2 * s) {
      f = -1.0
    }
    if (f > best) {
      best = f
      bottom = yc - 1.2 * s
      unit = s
    }
  }
  const n = (hash3(cx, cy, floor(t * 0.7)) - 0.5) * 0.3
  if (best + n > 0.05) {
    const lift = smoothstep(bottom, bottom + 1.3 * unit, Y)
    return put(out, mix(0.88, 0.975, lift), mix(0.93, 0.985, lift), mix(0.97, 1.0, lift), 1, tileGlyph(1, cx, cy, t, 1.1), mix(0.55, 0.98, lift))
  }
  if (best > -0.3 && hash3(cx, cy, floor(t * 0.6)) < 0.18) {
    return put(out, 1, 1, 1, 2, dust(cx, cy, t), 0.55)
  }
  for (const j of range(4)) {
    const bx = mod(0.14 * W + 26 * t + j * 26 * k, W + 300) - 150
    const by = 0.82 * H + mod(j, 2) * 12 * k + 7 * sin(t * 1.3 + j * 1.7) - j * 5
    if (abs(X - bx) < CELL * 0.5 && abs(Y - by) < CELL * 0.5) {
      const flap = mod(floor(t * 2.5 + j * 0.7), 2)
      return put(out, 0.33, 0.46, 0.6, 2, flap < 0.5 ? 11 : 12, 0.9)
    }
  }
  return 0
}

// 2 Honu Lagoon: schools of yellow fish streaming up and to the right in lines, their shadows below,
// a round red fish drifting
function sLagoon(out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  if (hash(cx * 1.3, cy - floor(t * 0.45)) < 0.012) {
    put(out, 0.85, 1, 1, 2, 6, 0.4)
  }
  const ca = 0.78
  const sa = 0.63
  const span = W + H + 1400
  let fill = 0
  let shade = 0
  let tip = 0.0
  for (const m of range(2)) {
    const qx = X - m * 1.2 * CELL
    const qy = Y + m * 0.9 * CELL
    for (const g of range(2)) {
      const run = mod(t * 64 + g * 0.5 * span, span) - 1000
      for (const j of range(5)) {
        const ox = 0.62 * W - 0.42 * H + run * ca - j * 3.6 * CELL * sa + j * 1.4 * CELL * ca
        const oy = -0.05 * H + run * sa + j * 3.6 * CELL * ca + j * 1.4 * CELL * sa
        const s = ((qx - ox) * ca + (qy - oy) * sa) / k
        const o = ((qy - oy) * ca - (qx - ox) * sa) / k
        const L = (24 + 12 * hash(j + g * 5, 7.0)) * CELL
        if (s > 0 && s < L) {
          const sway = 0.6 * CELL * sin(s / 60 + t * 1.2 + j * 1.9)
          const hw = (0.6 + 0.45 * hash(j + 7 + g * 5, floor(s / (5 * CELL)))) * CELL + m * 0.45 * CELL
          const gap = fract(s / (5 * CELL) + hash(j + g * 5, 9.0)) < 0.2 ? 1 : 0
          if (abs(o - sway) < hw && gap < 0.5) {
            if (m < 0.5) {
              fill = 1
              tip = hash(cx, cy)
            } else {
              shade = 1
            }
          }
        }
      }
    }
  }
  if (shade > 0.5 && fill < 0.5) {
    put(out, 0.07, 0.36, 0.45, 1, 0, 0.6)
  }
  if (fill > 0.5) {
    const pale = tip > 0.82
    put(out, pale ? 0.95 : 0.89, pale ? 0.86 : 0.72, pale ? 0.5 : 0.2, 1, tileGlyph(2, cx, cy, t, 1.2), 1)
  }
  const fx = 0.6 * W + 0.05 * W * sin(t * 0.25)
  const fy = 0.5 * H + 0.04 * H * sin(t * 0.33)
  const ux = (X - fx) / k
  const uy = (Y - fy) / k
  const body = (ux / (5.2 * CELL)) * (ux / (5.2 * CELL)) + (uy / (4.4 * CELL)) * (uy / (4.4 * CELL))
  const tail = ux < -4.2 * CELL && ux > -6.8 * CELL && abs(uy) < (-4.2 * CELL - ux) * 0.8 + 0.5 * CELL
  const edge = (hash3(cx, cy, floor(t * 0.8)) - 0.5) * 0.25
  if (body + edge < 1 || tail) {
    const up = uy > 1.6 * CELL
    const front = ux > 2.4 * CELL
    return put(out, front ? 0.88 : up ? 0.9 : 0.76, front ? 0.38 : up ? 0.36 : 0.16, front ? 0.3 : up ? 0.5 : 0.3, 3, tileGlyph(0, cx, cy, t, 1.2), 1)
  }
  return fill
}

// 3 Koi Pond: long koi gliding on slow loops between lily pads, petals drifting, rings spreading
function koiBody(X: number, Y: number, i: number, t: number, W: number, H: number, k: number, along: Box<number>): number {
  const ox = (i < 0.5 ? 0.64 : i < 1.5 ? 0.3 : 0.5) * W
  const oy = (i < 0.5 ? 0.6 : i < 1.5 ? 0.4 : 0.5) * H
  const R = (i < 0.5 ? 0.3 : i < 1.5 ? 0.26 : 0.4) * H
  const dir = i < 1.5 ? 1 : -1
  const a0 = dir * 0.15 * t + i * 2.1
  let best = 99.0
  let px0 = ox + 1.3 * R * (1 + 0.08 * sin(3 * a0 + i)) * cos(a0)
  let py0 = oy + R * (1 + 0.08 * sin(3 * a0 + i)) * sin(a0)
  for (const j of range(9)) {
    const aj = a0 - dir * (j + 1) * 0.09
    const px1 = ox + 1.3 * R * (1 + 0.08 * sin(3 * aj + i)) * cos(aj)
    const py1 = oy + R * (1 + 0.08 * sin(3 * aj + i)) * sin(aj)
    const r = (j < 6 ? 1.75 - 0.12 * j : 1.0 - (j - 6) * 0.17) * CELL * k
    const d = seg(X, Y, px0, py0, px1, py1) - r
    if (d < best) {
      best = d
      along.v = j / 9
    }
    px0 = px1
    py0 = py1
  }
  return best
}

function sKoi(out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  for (const j of range(3)) {
    const rx = (0.2 + 0.6 * hash(j, 31.0)) * W
    const ry = (0.2 + 0.7 * hash(j, 32.0)) * H
    const rr = mod(t * 14 + hash(j, 33.0) * 70, 70) * k
    if (abs(dist(X, Y, rx, ry) - rr) < 0.5 * CELL && hash3(cx, cy, j) < 0.6) {
      put(out, 0.88, 0.98, 0.94, 2, 6, 0.7 * (1 - rr / (70 * k)))
    }
  }
  for (const j of range(6)) {
    const p = PADS.at(j)
    const lx = p.x * W
    const ly = p.y * H + 3 * sin(t * 0.5 + j)
    const lr = p.z * 1.4 * CELL * k
    const d = dist(X, Y, lx, ly)
    if (d < lr + (hash3(cx, cy, floor(t * 0.5)) - 0.5) * 0.5 * CELL) {
      const na = atan(Y - ly, X - lx) - hash(j, 35.0) * 6.28
      const notch = abs(mod(na + PI, 2 * PI) - PI) < 0.3 && d > 0.3 * lr
      if (!notch) {
        if (p.w > 0.5 && dist(X, Y, lx - 0.3 * lr, ly + 0.25 * lr) < 0.8 * CELL * k) {
          put(out, 0.96, 0.62, 0.72, 1, tileGlyph(2, cx, cy, t, 1.0), 1)
        } else {
          const e = d / lr
          put(out, mix(0.52, 0.36, e), mix(0.84, 0.68, e), mix(0.38, 0.3, e), 1, tileGlyph(2, cx, cy, t, 1.0), 1)
        }
      }
    }
  }
  for (const j of range(8)) {
    const qx = mod(hash(j, 41.0) * (W + 100) + 6 * t, W + 100) - 50
    const qy = hash(j, 42.0) * H + 10 * sin(t * 0.4 + j)
    if (abs(X - qx) < 0.5 * CELL && abs(Y - qy) < 0.5 * CELL) {
      put(out, 0.95, 0.66, 0.75, 1, 4, 1)
    }
  }
  const along = box(0.0)
  for (const i of range(3)) {
    const d = koiBody(X, Y, i, t, W, H, k, along)
    if (d < 0) {
      const patch = hash(i * 7 + 3, floor(along.v * 6 + (X + Y) / (CELL * 3))) > 0.5
      const head = along.v < 0.12
      if (i < 0.5) {
        put(out, patch ? 0.95 : 0.86, patch ? 0.84 : 0.56, patch ? 0.66 : 0.3, 1, tileGlyph(2, cx, cy, t, 1.3), 1)
      } else if (i < 1.5) {
        put(out, patch && !head ? 0.82 : 0.95, patch && !head ? 0.3 : 0.94, patch && !head ? 0.26 : 0.9, 1, tileGlyph(2, cx, cy, t, 1.3), 1)
      } else {
        put(out, patch ? 0.84 : 0.93, patch ? 0.47 : 0.71, patch ? 0.18 : 0.3, 1, tileGlyph(2, cx, cy, t, 1.3), 1)
      }
    }
  }
  return 0
}

// 4 Jellyfish: three bells pulsing as they rise slowly, tentacles trailing and waving
function jellyAt(i: number, t: number, W: number, H: number, k: number, pos: Box<Vec4>): number {
  const s = (i < 0.5 ? 0.9 : i < 1.5 ? 1.1 : 0.95) * k
  const jx = (i < 0.5 ? 0.41 : i < 1.5 ? 0.85 : 0.22) * W + 0.02 * W * sin(t * 0.21 + i * 2.0)
  const span = H + 32 * CELL * s
  const jy = mod((i < 0.5 ? 0.81 : i < 1.5 ? 0.56 : 0.26) * H + 11 * t + 22 * CELL * s, span) - 22 * CELL * s
  pos.v = vec4(jx, jy, s, 0)
  return s
}

function sJelly(out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  if (hash(cx * 1.9, cy - floor(t * 0.35)) < 0.014) {
    put(out, 0.7, 0.85, 1, 2, 6, 0.35)
  }
  const pos = box(vec4(0, 0, 0, 0))
  for (const i of range(3)) {
    const s = jellyAt(i, t, W, H, k, pos)
    const pulse = 1 + 0.08 * sin(t * 1.5 + i * 2.0)
    const lr = i < 0.5 ? 0.56 : i < 1.5 ? 0.9 : 0.93
    const lg = i < 0.5 ? 0.46 : i < 1.5 ? 0.62 : 0.6
    const lb = i < 0.5 ? 0.74 : i < 1.5 ? 0.5 : 0.76
    const dx = (X - pos.v.x) / s
    const dy = (Y - pos.v.y) / s
    const rx = 6.3 * CELL * pulse
    const ry = 4.4 * CELL / sqrt(pulse)
    if (dy > -0.6 * CELL && (dx / rx) * (dx / rx) + (dy / ry) * (dy / ry) < 1) {
      const lit = smoothstep(0.45 * ry, 0.9 * ry, dy)
      const rim = 1 - smoothstep(-0.6 * CELL, 0.8 * CELL, dy)
      put(out, mix(mix(lr, 0.97, lit * 0.8), lr * 0.78, rim), mix(mix(lg, 0.93, lit * 0.8), lg * 0.78, rim), mix(mix(lb, 0.9, lit * 0.8), lb * 0.82, rim), 1, tileGlyph(0, cx, cy, t, 1.2), 1)
    } else if (dy < -0.6 * CELL && dy > -19 * CELL) {
      for (const j of range(5)) {
        const ox = (j - 2) * 2.1 * CELL * pulse
        const len = (8.0 + 9.0 * hash(i * 5 + j, 51.0)) * CELL
        const q = -dy / len
        const sway = 1.3 * CELL * sin(-dy / 40 + t * 1.3 + j * 1.3 + i) * q
        const wid = (j > 0.5 && j < 3.5 && q < 0.35 ? 0.95 : 0.5) * CELL
        if (q < 1 && abs(dx - ox - sway) < wid) {
          put(out, lr * 0.88, lg * 0.88, lb * 0.92, 1, tileGlyph(0, cx, cy, t, 1.2), mix(1, 0.4, q))
        }
      }
    }
  }
  return 0
}

// 5 Paper Boats: big folded boats drifting with their shadows and wakes, leaves floating
function sBoats(out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  for (const j of range(6)) {
    const lx = mod(hash(j, 61.0) * (W + 200) + 7 * t, W + 200) - 100
    const ly = hash(j, 62.0) * H + 14 * sin(t * 0.3 + j)
    const ex = X - lx
    const ey = Y - ly
    const two = hash(j, 63.0) > 0.5
    if ((abs(ex) < 0.5 * CELL || (two && abs(ex - CELL) < 0.5 * CELL)) && abs(ey) < 0.5 * CELL) {
      put(out, j < 2.5 ? 0.8 : 0.62, j < 2.5 ? 0.46 : 0.35, j < 2.5 ? 0.22 : 0.19, 1, 2, 1)
    }
  }
  for (const i of range(5)) {
    const b = BOATS.at(i)
    const th = b.w + 0.05 * sin(t * 0.7 + i)
    const ca = cos(th)
    const sa = sin(th)
    const hl = 9 * CELL * k * b.z
    const hw = 3.6 * CELL * k * b.z
    const span = W + H + 4 * hl
    const travel = mod(8 * t + hash(i, 74.0) * span, span) - 0.5 * span
    const bx = b.x * W + travel * ca
    const by = b.y * H + travel * sa
    const ex = X - bx
    const ey = Y - by
    const u = ex * ca + ey * sa
    const w = ey * ca - ex * sa
    const grey = i < 1.5
    if (abs(u) / hl + abs(w) / hw < 1) {
      const fold = abs(w) < 0.5 * CELL || abs(u) < 0.5 * CELL
      const lr = grey ? 0.6 : 0.93
      const lg = grey ? 0.65 : 0.95
      const lb = grey ? 0.66 : 0.95
      put(out, fold ? lr * 0.86 : lr, fold ? lg * 0.86 : lg, fold ? lb * 0.87 : lb, 1, tileGlyph(1, cx, cy, t, 1.0), 1)
    } else {
      const su = (ex - 0.9 * CELL) * ca + (ey + 0.9 * CELL) * sa
      const sw = (ey + 0.9 * CELL) * ca - (ex - 0.9 * CELL) * sa
      if (abs(su) / hl + abs(sw) / hw < 1) {
        put(out, 0.06, 0.25, 0.28, 1, 0, 0.45)
      } else if (u < -hl && u > -hl - 11 * CELL && abs(w) < 1.4 * CELL && hash3(cx, cy, floor(t * 0.9)) < 0.4) {
        put(out, 0.8, 0.93, 0.94, 2, hash(cx, cy) < 0.5 ? 6 : 13, 0.5 * (1 - (-hl - u) / (11 * CELL)))
      }
    }
  }
  return 0
}

// 6 Fireflies: a dark meadow, grass of characters swaying, fireflies glowing on and off
function fly(i: number, t: number, W: number, H: number, pos: Box<Vec4>): number {
  const x = (0.04 + 0.92 * hash(i, 81.0)) * W + 46 * sin(t * 0.23 + i * 1.3) + 24 * sin(t * 0.61 + i)
  const y = (0.3 + 0.66 * hash(i, 82.0)) * H + 32 * sin(t * 0.31 + i * 2.1)
  const b = smoothstep(0.15, 0.85, 0.5 + 0.5 * sin(t * (0.6 + 0.7 * hash(i, 83.0)) + i * 2.4))
  pos.v = vec4(x, y, b, 0)
  return b
}

function sFireflies(out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  const hgt = 1.5 + 4.2 * noise1(cx * 0.33, 91.0) + 1.1 * sin(cx * 0.5 + t * 0.7) + 1.4 * noise1(cx * 1.7, 92.0)
  const row = Y / CELL - 0.5
  if (row < hgt) {
    const g = clamp(row / 6, 0, 1)
    return put(out, mix(0.14, 0.2, g), mix(0.33, 0.44, g), mix(0.24, 0.3, g), 3, tileGlyph(3, cx, cy, t, 0.8), 1)
  }
  if (row < hgt + 1.2 && hash3(cx, 7.0, floor(t * 0.5)) < 0.3) {
    return put(out, 0.45, 0.75, 0.52, 2, tileGlyph(3, cx, cy, t, 0.8), 0.45)
  }
  const pos = box(vec4(0, 0, 0, 0))
  for (const i of range(14)) {
    const b = fly(i, t, W, H, pos)
    const fx = pos.v.x
    const fy = pos.v.y
    const tall = hash(i, 84.0) > 0.6
    if (abs(X - fx) < 0.5 * CELL && (abs(Y - fy) < 0.5 * CELL || (tall && abs(Y - fy - CELL) < 0.5 * CELL))) {
      if (b > 0.18) {
        return put(out, mix(0.3, 0.88, b), mix(0.38, 0.93, b), mix(0.2, 0.5, b), 1, hash(i, 85.0) < 0.5 ? 5 : 2, mix(0.5, 1, b))
      }
    }
  }
  return 0
}

// 7 Moonlit: a crescent moon, long thin night clouds drifting, stars
function sMoon(out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  const mx = 0.78 * W
  const my = 0.77 * H
  const d1 = dist(X, Y, mx, my) / k
  const d2 = dist(X, Y, mx + 2.7 * CELL * k, my + 1.9 * CELL * k) / k
  const R = 6.4 * CELL
  if (d1 < R && d2 > 5.5 * CELL) {
    const e = smoothstep(R * 0.4, R, d1)
    put(out, mix(0.74, 0.86, e), mix(0.7, 0.82, e), mix(0.55, 0.66, e), 1, tileGlyph(0, cx, cy, t, 1.0), 1)
  } else if (d1 < R + 2.2 * CELL && d2 > 4.6 * CELL && hash3(cx, cy, floor(t * 0.7)) < 0.3) {
    put(out, 0.8, 0.77, 0.62, 2, dust(cx, cy, t), 0.45)
  }
  for (const i of range(3)) {
    const s = CELL * k
    const span = W + 40 * s
    const xc = mod((i < 0.5 ? 0.4 : i < 1.5 ? 0.84 : 0.59) * W + (5 + 2 * i) * t + 20 * s, span) - 20 * s
    const yc = (i < 0.5 ? 0.78 : i < 1.5 ? 0.58 : 0.39) * H
    const ex = (X - xc) / (13.5 * s)
    const ey = (Y - yc) / (1.9 * s)
    const bx = (X - xc - (i - 1) * 3 * s) / (7 * s)
    const by = (Y - yc - 1.1 * s) / (1.5 * s)
    const f = max(1 - ex * ex - ey * ey, 1 - bx * bx - by * by)
    const n = (hash3(cx, cy, floor(t * 0.6)) - 0.5) * 0.24
    if (f + n > 0.1 && Y > yc - 1.6 * s) {
      const lit = clamp((X - xc) / (27 * s) + 0.5, 0, 1)
      put(out, mix(0.22, 0.38, lit), mix(0.28, 0.48, lit), mix(0.54, 0.82, lit), 3, tileGlyph(3, cx, cy, t, 1.0), mix(0.75, 1, lit))
    }
  }
  return 0
}

function sceneCell(w: number, out: Box<Vec4>, X: number, Y: number, cx: number, cy: number, t: number, W: number, H: number, k: number): number {
  if (w < 0.5) {
    return sClaude(out, X, Y, cx, cy, t, W, H, k)
  }
  if (w < 1.5) {
    return sCloud(out, X, Y, cx, cy, t, W, H, k)
  }
  if (w < 2.5) {
    return sLagoon(out, X, Y, cx, cy, t, W, H, k)
  }
  if (w < 3.5) {
    return sKoi(out, X, Y, cx, cy, t, W, H, k)
  }
  if (w < 4.5) {
    return sJelly(out, X, Y, cx, cy, t, W, H, k)
  }
  if (w < 5.5) {
    return sBoats(out, X, Y, cx, cy, t, W, H, k)
  }
  if (w < 6.5) {
    return sFireflies(out, X, Y, cx, cy, t, W, H, k)
  }
  return sMoon(out, X, Y, cx, cy, t, W, H, k)
}

// ---------- the font: 13 characters as distance fields, drawn once into a strip of 24 by 36 texel boxes.
// A box spans x -0.34..0.34 and y -0.5..0.5 glyph units (one unit is GS points). Stroke centres sit on
// cap 0.316, x-height 0.096 and baseline -0.316.

function arc(x: number, y: number, r: number, a0: number, span: number): number {
  const t = mod(atan(y, x) - a0, 2 * PI)
  if (t < span) {
    return abs(length(vec2(x, y)) - r)
  }
  return min(dist(x, y, r * cos(a0), r * sin(a0)), dist(x, y, r * cos(a0 + span), r * sin(a0 + span)))
}

function glyphD(g: number, x: number, y: number): number {
  const w = 0.05
  let s = 9.0
  let d = 9.0
  if (g < 1.5) {
    const r = 0.158
    s = min(arc(x / 1.18, y - r, r, 0.35, 4.36), arc(x / 1.18, y + r, r, 0.35 + PI, 4.36)) * 1.09
  } else if (g < 2.5) {
    s = min(min(seg(x, y, -0.05, 0.28, -0.05, -0.196), arc(x - 0.07, y + 0.196, 0.12, PI, PI * 0.5)), min(seg(x, y, 0.07, -0.316, 0.19, -0.3), seg(x, y, -0.2, 0.096, 0.19, 0.096)))
  } else if (g < 3.5) {
    s = min(min(abs(dist(x, y, -0.14, 0.2) - 0.085), abs(dist(x, y, 0.14, -0.2) - 0.085)), seg(x, y, 0.2, 0.316, -0.2, -0.316))
  } else if (g < 4.5) {
    d = min(min(dist(x, y, 0, 0.06), dist(x, y, 0, -0.265)) - 0.07, seg(x, y, 0.03, -0.29, -0.045, -0.41) - 0.042)
  } else if (g < 5.5) {
    d = min(dist(x, y, 0, 0.06), dist(x, y, 0, -0.28)) - 0.07
  } else if (g < 6.5) {
    d = dist(x, y, 0, -0.27) - 0.075
  } else if (g < 7.5) {
    d = min(dist(x, y, 0, -0.255) - 0.068, seg(x, y, 0.03, -0.28, -0.045, -0.4) - 0.042)
  } else if (g < 8.5) {
    s = seg(x, y, 0, 0.34, 0, 0.15)
  } else if (g < 9.5) {
    s = abs(length(vec2(x / 0.18, (y + 0.11) / 0.206)) - 1) * 0.19
  } else if (g < 10.5) {
    s = min(seg(x, y, -0.19, 0.316, 0.19, -0.316), seg(x, y, -0.19, -0.316, 0.19, 0.316))
  } else if (g < 11.5) {
    s = min(seg(x, y, -0.19, 0.096, 0, -0.316), seg(x, y, 0, -0.316, 0.19, 0.096))
  } else if (g < 12.5) {
    s = min(seg(x, y, -0.19, -0.02, 0, 0.29), seg(x, y, 0, 0.29, 0.19, -0.02))
  } else {
    const cx = clamp(x, -0.22, 0.22)
    const kk = PI / 0.22
    const fy = -0.07 - 0.065 * sin(kk * cx)
    const slope = -0.065 * kk * cos(kk * cx)
    s = abs(x) > 0.22 ? dist(x, y, cx, fy) : abs(y - fy) / sqrt(1 + slope * slope)
  }
  return min(s - w, d)
}

const font: Buffer = buffer({ size: [312, 36], float: 16, filter: 'linear', once: true }, p => {
  const g = floor(p.cell.x / 24) + 1
  const x = (p.cell.x - (g - 1) * 24 + 0.5) / 24 * 0.68 - 0.34
  const y = (p.cell.y + 0.5) / 36 - 0.5
  return vec4(glyphD(g, x, y), 0, 0, 1)
})

function glyphAlpha(g: number, x: number, y: number): number {
  const fx = clamp((x + 0.34) / 0.68 * 24, 0.5, 23.5)
  const fy = clamp((y + 0.5) * 36, 0.5, 35.5)
  const d = font.sample(vec2(((g - 1) * 24 + fx) / 312, fy / 36)).x
  const outside = abs(x) > 0.34 || abs(y) > 0.5 ? 1 : 0
  return outside > 0.5 ? 0 : clamp(0.5 - d * GS / px, 0, 1)
}

// ---------- the reveal

function wv(i: number): number {
  return i < 0.5 ? v.w0 : i < 1.5 ? v.w1 : i < 2.5 ? v.w2 : i < 3.5 ? v.w3 : i < 4.5 ? v.w4 : i < 5.5 ? v.w5 : i < 6.5 ? v.w6 : v.w7
}

// texel 0: shown wall, previous wall, reveal start, ready. texel 1: where the reveal grows from (x, y),
// its farthest corner, ready. texels 2 and 3: the eight values last frame. texel 4: the last press (x, y, time).
const state: Buffer = buffer({ size: [5, 1], float: 32, filter: 'nearest' }, p => {
  const s0 = state.at(vec2(0, 0))
  const s1 = state.at(vec2(1, 0))
  const s4 = state.at(vec2(4, 0))
  if (p.cell.x > 3.5) {
    let press = s4.w < 0.5 ? vec4(0, 0, -100, 1) : s4
    for (const q of pointers) {
      if (q.down > 0.5 && q.age < 0.0001) {
        press = vec4(q.at.x, q.at.y, time, 1)
      }
    }
    return press
  }
  if (p.cell.x > 2.5) {
    return vec4(v.w4, v.w5, v.w6, v.w7)
  }
  if (p.cell.x > 1.5) {
    return vec4(v.w0, v.w1, v.w2, v.w3)
  }
  if (p.cell.x > 0.5) {
    // held while a reveal grows; otherwise a press in the last 2.5 s (a thumbnail), else the top of the message box
    if (s1.w > 0.5 && time - s0.z < REVEAL + 0.05) {
      return s1
    }
    const recent = s4.w > 0.5 && time - s4.z < 2.5 ? 1 : 0
    const ox = recent > 0.5 ? s4.x : (composer.x + composer.z) * 0.5 * size.x
    const oy = recent > 0.5 ? s4.y : composer.w * size.y
    const far = max(max(dist(ox, oy, 0, 0), dist(ox, oy, size.x, 0)), max(dist(ox, oy, 0, size.y), dist(ox, oy, size.x, size.y)))
    return vec4(ox, oy, far, 1)
  }
  const la = state.at(vec2(2, 0))
  const lb = state.at(vec2(3, 0))
  let top = 0.0
  let topV = -1.0
  let pick = -1.0
  let pickV = -1.0
  for (const i of range(8)) {
    const now = wv(i)
    const was = i < 0.5 ? la.x : i < 1.5 ? la.y : i < 2.5 ? la.z : i < 3.5 ? la.w : i < 4.5 ? lb.x : i < 5.5 ? lb.y : i < 6.5 ? lb.z : lb.w
    if (now > topV) {
      top = i
      topV = now
    }
    if (now - was > 0.0004 && abs(i - s0.x) > 0.5 && now > pickV) {
      pick = i
      pickV = now
    }
  }
  if (s0.w < 0.5) {
    return vec4(top, top, -100, 1)
  }
  if (pick > -0.5) {
    return vec4(pick, s0.x, time, 1)
  }
  return s0
})

function revealRadius(start: number, far: number): number {
  const prog = clamp((time - start) / REVEAL, 0, 1)
  const e = 1 - (1 - prog) * (1 - prog) * (1 - prog)
  return prog < 1 ? e * (far + 3 * CELL) : 1e6
}

// ---------- the cells and the glows

const cells: Buffer = buffer({ scale: 0.0625, float: 32, filter: 'nearest' }, p => {
  const st = state.at(vec2(0, 0))
  const org = state.at(vec2(1, 0))
  const W = size.x
  const H = size.y
  const X = p.uv.x * W
  const Y = p.uv.y * H
  const cx = p.cell.x
  const cy = p.cell.y
  const k = clamp(H / 1000, 0.62, 1.3)
  const R = revealRadius(st.z, org.z)
  const dC = dist(X, Y, org.x, org.y)
  const w = dC > R ? st.y : st.x
  const out = box(vec4(0, 0, 0, 0))
  sceneCell(w, out, X, Y, cx, cy, time, W, H, k)
  // the reveal's ring of characters
  if (abs(dC - R) < 1.5 * CELL && hash3(cx, cy, floor(time * 6)) < 0.55) {
    const r = hash3(cx + 1, cy, floor(time * 6))
    put(out, 1, 1, 1, 2, r < 0.35 ? 9 : r < 0.6 ? 13 : r < 0.82 ? 6 : 5, 0.9)
  }
  // the pointer: tiles lift under it, loose characters stir around it, a click on the backdrop rings out
  for (const q of pointers) {
    const d = dist(X, Y, q.at.x, q.at.y)
    if (q.down > 0.5 && q.over < 0.5 && q.age < 1) {
      const rr = q.age * 460
      if (abs(d - rr) < 0.75 * CELL && hash3(cx, cy, 3.0) < 0.6) {
        put(out, 1, 1, 1, 2, hash(cx, cy) < 0.5 ? 9 : 6, 0.9 * (1 - q.age))
      }
    }
    if (d < 3.2 * CELL && q.gone < 0.001) {
      const near = 1 - d / (3.2 * CELL)
      const code = out.v.w
      if (code > 0.5) {
        const kind = mod(code, 4)
        if (kind > 0.5 && kind < 1.5 || kind > 2.5) {
          out.v = vec4(min(out.v.x + 0.12 * near, 1), min(out.v.y + 0.12 * near, 1), min(out.v.z + 0.12 * near, 1), kind + 4 * tileGlyph(2, cx, cy, time, 2.4) + 128 * floor(code / 128))
        }
      } else if (hash3(cx, cy, floor(time * 1.5)) < 0.3 * near) {
        put(out, 1, 1, 1, 2, dust(cx, cy, time * 3), 0.45 * near)
      }
    }
  }
  return out.v
})

const glow: Buffer = buffer({ scale: 0.0625, float: 16, filter: 'linear' }, p => {
  const st = state.at(vec2(0, 0))
  const org = state.at(vec2(1, 0))
  const W = size.x
  const H = size.y
  const X = p.uv.x * W
  const Y = p.uv.y * H
  const k = clamp(H / 1000, 0.62, 1.3)
  const R = revealRadius(st.z, org.z)
  const dC = dist(X, Y, org.x, org.y)
  const w = dC > R ? st.y : st.x
  let r = 0.0
  let g = 0.0
  let b = 0.0
  if (w < 0.5) {
    const d = dist(X, Y, 0.85 * W, 0.7 * H) / (0.5 * H)
    const e = exp(-d * d)
    r = 0.11 * e
    g = 0.06 * e
    b = 0.04 * e
  } else if (w > 1.5 && w < 2.5) {
    const d = dist(X, Y, 0, H) / (0.6 * W)
    const e = 0.04 * exp(-d * d)
    r = 0.4 * e
    g = 0.4 * e
    b = 0.3 * e
  } else if (w > 3.5 && w < 4.5) {
    const pos = box(vec4(0, 0, 0, 0))
    for (const i of range(3)) {
      const s = jellyAt(i, time, W, H, k, pos)
      const d = dist(X, Y, pos.v.x, pos.v.y - 2 * CELL * s) / (9 * CELL * s)
      const e = 0.14 * exp(-d * d)
      r = r + e * (i < 0.5 ? 0.6 : i < 1.5 ? 0.9 : 0.95)
      g = g + e * (i < 0.5 ? 0.5 : i < 1.5 ? 0.6 : 0.6)
      b = b + e * (i < 0.5 ? 0.85 : i < 1.5 ? 0.5 : 0.8)
    }
  } else if (w > 5.5 && w < 6.5) {
    const pos = box(vec4(0, 0, 0, 0))
    for (const i of range(14)) {
      const br = fly(i, time, W, H, pos)
      const d = dist(X, Y, pos.v.x, pos.v.y) / (5 * CELL * k)
      const e = br * exp(-d * d)
      r = r + 0.12 * e
      g = g + 0.18 * e
      b = b + 0.05 * e
    }
  } else if (w > 6.5) {
    const d = dist(X, Y, 0.78 * W, 0.77 * H) / (11 * CELL * k)
    const e = 0.12 * exp(-d * d)
    const lo = dist(X, Y, 0.45 * W, -0.15 * H) / (0.75 * H)
    const e2 = exp(-lo * lo)
    r = e * 0.8 + 0.06 * e2
    g = e * 0.78 + 0.12 * e2
    b = e * 0.62 + 0.25 * e2
  }
  const ring = 0.22 * exp(-pow((dC - R) / (1.3 * CELL), 2))
  r = r + ring
  g = g + ring
  b = b + ring
  for (const q of pointers) {
    const d = dist(X, Y, q.at.x, q.at.y) / (3 * CELL)
    const e = 0.05 * exp(-d * d) * (1 - min(q.gone, 1))
    r = r + e
    g = g + e
    b = b + e
  }
  return vec4(r, g, b, 1)
})

// ---------- the picture

function shaft(X: number, Y: number, W: number, H: number, row: Vec4, drift: number): number {
  const q = (X - row.x * W - drift - row.w * (H - Y)) / (row.y * W)
  return row.z * exp(-q * q)
}

export default shader({
  fps: 30,
  passes: [
    font,
    state,
    cells,
    glow,
    picture(p => {
      const st = state.at(vec2(0, 0))
      const org = state.at(vec2(1, 0))
      const W = size.x
      const H = size.y
      const X = p.point.x
      const Y = p.point.y
      const R = revealRadius(st.z, org.z)
      const w = dist(X, Y, org.x, org.y) > R ? st.y : st.x
      const base = floor(w + 0.5) * 4
      const top = BG.at(base)
      const bot = BG.at(base + 1)
      const drift = 0.012 * W * sin(time * 0.07)
      const sh = shaft(X, Y, W, H, BG.at(base + 2), drift) + shaft(X, Y, W, H, BG.at(base + 3), -drift)
      const q = Y / H
      const gl = glow.sample(p.uv)
      let r = mix(bot.x, top.x, q) + sh * 0.9 + gl.x
      let g = mix(bot.y, top.y, q) + sh * 0.97 + gl.y
      let b = mix(bot.z, top.z, q) + sh + gl.z
      const nx = cells.size.x
      const ny = cells.size.y
      const gx = p.uv.x * nx
      const gy = p.uv.y * ny
      const pitchX = W / nx
      const pitchY = H / ny
      const fx = fract(gx)
      const fy = fract(gy)
      // the grid between cells
      const edge = min(min(fx, 1 - fx) * pitchX, min(fy, 1 - fy) * pitchY)
      const ga = top.w * (1 - smoothstep(0, px * 1.2, edge))
      r = mix(r, 1, ga)
      g = mix(g, 1, ga)
      b = mix(b, 1, ga)
      // stars on the moonlit night
      if (w > 6.5) {
        const sh2 = hash(floor(gx) * 3.1, floor(gy) * 1.7)
        if (sh2 < 0.014) {
          const sd = dist(fx * pitchX, fy * pitchY, (0.2 + 0.6 * fract(sh2 * 370)) * pitchX, (0.2 + 0.6 * fract(sh2 * 910)) * pitchY)
          const sa = clamp(1.4 - sd / max(px, 0.6), 0, 1) * (0.4 + 0.6 * (0.5 + 0.5 * sin(time * (0.8 + sh2 * 90) + sh2 * 900)))
          r = mix(r, 1, sa)
          g = mix(g, 1, sa)
          b = mix(b, 1, sa)
        }
      }
      const c = cells.at(vec2(floor(gx), floor(gy)))
      const code = c.w
      if (code > 0.5) {
        const kind = mod(code, 4)
        const glyph = mod(floor(code / 4), 32)
        const al = floor(code / 128) / 15
        const lx = (fx - 0.5) * pitchX
        const ly = (fy - 0.5) * pitchY
        let gr = c.x
        let gg = c.y
        let gb = c.z
        let gal = al
        if (kind < 1.5 || kind > 2.5) {
          const qx = max(abs(lx) - pitchX * 0.5 + 2.6, 0)
          const qy = max(abs(ly) - pitchY * 0.5 + 2.6, 0)
          const td = length(vec2(qx, qy)) - 1.6
          const ta = clamp(0.5 - td / px, 0, 1) * al
          r = mix(r, c.x, ta)
          g = mix(g, c.y, ta)
          b = mix(b, c.z, ta)
          const shade = bot.w
          gr = kind < 1.5 ? c.x * shade : mix(c.x, 1, 0.62)
          gg = kind < 1.5 ? c.y * shade : mix(c.y, 1, 0.62)
          gb = kind < 1.5 ? c.z * shade : mix(c.z, 1, 0.62)
          gal = al * 0.92
        }
        if (glyph > 0.5) {
          const ca = glyphAlpha(glyph, lx / GS, ly / GS) * gal
          r = mix(r, gr, ca)
          g = mix(g, gg, ca)
          b = mix(b, gb, ca)
        }
      }
      return vec4(r, g, b, 1)
    }),
  ],
})
