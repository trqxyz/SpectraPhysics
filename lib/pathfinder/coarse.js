'use strict'
// The upper level of a long search: a route over chunk columns. Each chunk is sampled at 16 points around
// the height the route arrives at (a floor to walk on, water, lava, or a drop into nothing) and gets a cost
// per block from that; unloaded chunks are taken as plain ground. The block-level A* then only has to get
// from one waypoint on this route to the next.

const { COST } = require('./costs')

const SAMPLES = [2, 6, 10, 14]
const SCAN_UP = 8
const SCAN_DOWN = 24

class CoarseMap {
  constructor (terrain) {
    this.terrain = terrain
    this.cache = new Map()
  }

  clear () { this.cache.clear() }

  // { multiplier, y } for a chunk reached at height refY: how many times slower than flat ground it is
  chunk (cx, cz, refY) {
    const key = cx + ',' + cz + ',' + Math.floor(refY / 8)
    let c = this.cache.get(key)
    if (c) return c
    const t = this.terrain
    if (t.at(cx * 16, refY, cz * 16) == null) {
      c = { multiplier: 1.2, y: refY, loaded: false }
      this.cache.set(key, c)
      return c
    }
    let floors = 0
    let water = 0
    let bad = 0
    let sumY = 0
    const heights = []
    for (const sx of SAMPLES) {
      for (const sz of SAMPLES) {
        const x = cx * 16 + sx
        const z = cz * 16 + sz
        const kind = this.sample(x, z, refY)
        if (kind.type === 'floor') { floors++; sumY += kind.y; heights.push(kind.y) } else if (kind.type === 'water') water++
        else bad++
      }
    }
    const n = SAMPLES.length * SAMPLES.length
    const y = floors ? sumY / floors : refY
    let spread = 0
    for (const h of heights) spread += Math.abs(h - y)
    spread = heights.length ? spread / heights.length : 0
    // swimming is about 2.5 times slower than running; cliffs, caves and lava cost detours or digging
    const multiplier = 1 + (water / n) * 1.5 + (bad / n) * 3 + Math.min(3, spread / 4)
    c = { multiplier, y, loaded: true }
    this.cache.set(key, c)
    return c
  }

  // the nearest place to stand at x/z around refY, scanning a little up and further down
  sample (x, z, refY) {
    const t = this.terrain
    for (let d = 0; d <= SCAN_DOWN; d++) {
      for (const y of d <= SCAN_UP && d > 0 ? [refY + d, refY - d] : [refY - d]) {
        const b = t.at(x, y, z)
        if (!b) continue
        if (b.lava) return { type: 'lava' }
        if (b.water) {
          const above = t.at(x, y + 1, z)
          if (above && !above.water) return { type: 'water', y }
          continue
        }
        if (t.floorAt(x, y, z) != null && t.bodyFits(x, t.floorAt(x, y, z), z, null)) return { type: 'floor', y }
      }
    }
    return { type: 'none' }
  }

  // chunk-level A* from the chunk at (x, y, z) toward (gx, gz); returns waypoints (block coordinates)
  route (x, y, z, gx, gz, maxExpand = 6000) {
    const start = { cx: x >> 4, cz: z >> 4 }
    const goal = { cx: gx >> 4, cz: gz >> 4 }
    const key = (cx, cz) => cx + ',' + cz
    const h = (cx, cz) => {
      const dx = Math.abs(cx - goal.cx)
      const dz = Math.abs(cz - goal.cz)
      return 16 * COST.walk * (Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz))
    }
    const open = [{ cx: start.cx, cz: start.cz, g: 0, f: h(start.cx, start.cz), y, parent: null }]
    const best = new Map([[key(start.cx, start.cz), open[0]]])
    let expanded = 0
    let closest = open[0]
    while (open.length && expanded++ < maxExpand) {
      let bi = 0
      for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i
      const cur = open[bi]
      open[bi] = open[open.length - 1]
      open.pop()
      if (cur.closed) continue
      cur.closed = true
      if (h(cur.cx, cur.cz) < h(closest.cx, closest.cz)) closest = cur
      if (cur.cx === goal.cx && cur.cz === goal.cz) { closest = cur; break }
      const here = this.chunk(cur.cx, cur.cz, Math.round(cur.y))
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (!dx && !dz) continue
          const nx = cur.cx + dx
          const nz = cur.cz + dz
          const next = this.chunk(nx, nz, Math.round(here.y))
          const step = (dx && dz ? Math.SQRT2 : 1) * 16 * COST.walk * (here.multiplier + next.multiplier) / 2
          const g = cur.g + step
          const k = key(nx, nz)
          const old = best.get(k)
          if (old && (old.closed || old.g <= g)) continue
          const node = { cx: nx, cz: nz, g, f: g + h(nx, nz), y: next.y, parent: cur }
          best.set(k, node)
          open.push(node)
        }
      }
    }
    const chain = []
    for (let n = closest; n; n = n.parent) chain.push({ x: n.cx * 16 + 8, y: Math.round(n.y), z: n.cz * 16 + 8 })
    return chain.reverse()
  }
}

module.exports = { CoarseMap }
