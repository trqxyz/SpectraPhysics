'use strict'
// How the pathfinder sees blocks: where a player can stand (with slabs, stairs and carpets), whether its
// body fits, water and climbables, what hurts, and what can be dug and how long that takes.

const { COST } = require('./costs')

const PLAYER_HEIGHT = 1.8
const STEP = 0.6
const MAX_FLOOR = 1 // never stand on fences and walls (1.5 high)

// entering these hurts, traps or slows the player for a long time
const DANGER = new Set([
  'lava', 'fire', 'soul_fire', 'cactus', 'sweet_berry_bush', 'wither_rose', 'campfire', 'soul_campfire',
  'magma_block', 'powder_snow', 'nether_portal', 'end_portal', 'end_gateway', 'pointed_dripstone'
])
const SLOW = new Set(['cobweb', 'soul_sand', 'honey_block', 'web'])
const NO_BREAK = new Set([
  'chest', 'trapped_chest', 'ender_chest', 'barrel', 'spawner', 'trial_spawner', 'vault', 'beacon',
  'furnace', 'blast_furnace', 'smoker', 'hopper', 'dispenser', 'dropper', 'brewing_stand', 'lectern'
])
// blocks a placed block may replace (no fluids: bridging over water is swimming)
const PLACEABLE = /^(air|cave_air|void_air|short_grass|grass|tall_grass|fern|large_fern|dead_bush|snow|vine|glow_lichen)$/
const FALLING = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|.*_concrete_powder|anvil|chipped_anvil|damaged_anvil|pointed_dripstone|scaffolding)$/

class Terrain {
  constructor (world, options = {}) {
    this.world = world
    this.registry = world.registry
    this.Block = world.Block
    this.options = options
    this.traits = []
    this.digTicks = new Map()
    this.tools = [null]
    this.effects = {}
    this.blocks = 0
    this.threats = []
    this.dangerCache = new Map()
  }

  // the inventory and effects at planning time decide which blocks are worth digging
  prepare (bot) {
    this.digTicks.clear()
    const seen = new Set()
    this.tools = [null]
    for (const item of bot.inventory?.items?.() ?? []) {
      if (seen.has(item.type)) continue
      seen.add(item.type)
      this.tools.push(item)
    }
    this.effects = bot.entity?.effects ?? {}
    this.dangerCache.clear()
    this.threats = []
    const me = bot.entity?.position
    const ignore = this.options.ignoreEntity
    if (me) {
      for (const e of Object.values(bot.entities ?? {})) {
        if (!e?.position || e === bot.entity || e === ignore || e.position.distanceTo(me) > 64) continue
        if (this.options.avoidMobs !== false && (e.type === 'hostile' || e.kind === 'Hostile mobs')) {
          this.threats.push({ x: e.position.x, y: e.position.y, z: e.position.z, radius: 6, weight: COST.nearMob })
        } else if (this.options.avoidPlayers !== false && e.type === 'player') {
          this.threats.push({ x: e.position.x, y: e.position.y, z: e.position.z, radius: 2.5, weight: COST.nearPlayer })
        }
      }
    }
    // building blocks at hand decide how many blocks a path may place
    const match = this.options.isScaffold
    this.blocks = 0
    if (this.options.allowPlace !== false && match) {
      for (const item of bot.inventory?.items?.() ?? []) if (match(item)) this.blocks += item.count
    }
  }

  trait (stateId) {
    let t = this.traits[stateId]
    if (t) return t
    const info = this.world.info(stateId)
    let top = 0
    for (const s of info.shapes) top = Math.max(top, s[4])
    const block = this.registry.blocksByStateId?.[stateId]
    // ladders and vines are thin panels against the wall: the body fits beside them
    t = {
      name: info.name,
      empty: info.shapes.length === 0 || info.climbable || info.isLadder,
      top,
      water: info.fluid?.type === 'water' && !info.shapes.length,
      waterlogged: info.fluid?.type === 'water',
      lava: info.fluid?.type === 'lava',
      climbable: info.climbable || info.isLadder,
      danger: DANGER.has(info.name) || info.fluid?.type === 'lava',
      slow: SLOW.has(info.name),
      falls: FALLING.test(info.name),
      full: !!info.fullCube,
      placeable: PLACEABLE.test(info.name),
      door: /_door$/.test(info.name) ? 'door' : /_fence_gate$/.test(info.name) ? 'gate' : null,
      props: info.props,
      breakable: !!block && block.diggable !== false && (block.hardness ?? 0) >= 0 && !NO_BREAK.has(info.name) && !info.fluid,
      stateId
    }
    this.traits[stateId] = t
    return t
  }

  // null when the chunk is not loaded
  at (x, y, z) {
    const s = this.world.stateAt(x, y, z)
    if (s == null) return null
    return this.trait(s)
  }

  // ticks to break a block with the best tool in the inventory
  digCost (t) {
    if (!t.breakable) return Infinity
    let ticks = this.digTicks.get(t.stateId)
    if (ticks !== undefined) return ticks
    ticks = Infinity
    let block
    try { block = this.Block.fromStateId(t.stateId, 0) } catch { block = null }
    if (block) {
      const effects = this.effects
      for (const tool of this.tools) {
        let enchants = []
        try { enchants = tool?.enchants ?? [] } catch { enchants = [] }
        const ms = block.digTime(tool ? tool.type : null, false, false, false, Array.isArray(enchants) ? enchants : [], effects)
        if (ms < Infinity) ticks = Math.min(ticks, Math.ceil(ms / 50))
      }
    }
    if (this.options.maxDigTicks != null && ticks > this.options.maxDigTicks) ticks = Infinity
    this.digTicks.set(t.stateId, ticks)
    return ticks
  }

  // feet height when standing with the feet in block y, or null
  floorAt (x, y, z) {
    const feet = this.at(x, y, z)
    if (!feet || feet.danger) return null
    if (!feet.empty) {
      if (feet.top <= 0.5) return y + feet.top
      return null
    }
    const below = this.at(x, y - 1, z)
    if (!below || below.danger || below.empty || below.top <= 0.5 || below.top > MAX_FLOOR) return null
    return y - 1 + below.top
  }

  // the floor the block under the feet would give once the feet and head blocks are dug out
  floorUnder (x, y, z) {
    const below = this.at(x, y - 1, z)
    if (!below || below.danger || below.empty || below.top <= 0.5 || below.top > MAX_FLOOR) return null
    return y - 1 + below.top
  }

  // the body fits between `floor` and floor + 1.8 in column x/z; blocks in the way are added to `dig`
  bodyFits (x, floor, z, dig) {
    const y0 = Math.floor(floor)
    const y1 = Math.floor(floor + PLAYER_HEIGHT - 1e-6)
    for (let y = y0; y <= y1; y++) {
      const t = this.at(x, y, z)
      if (!t) return false
      if (t.danger) return false
      if (t.empty) continue
      if (y === y0 && y + t.top <= floor + 1e-6) continue // what we stand on
      if (!dig || !this.canDigAt(x, y, z, t)) return false
      dig.push([x, y, z, t])
    }
    return true
  }

  // digging must not let liquid or a falling block into the hole
  canDigAt (x, y, z, t) {
    if (!this.options.canDig || !t.breakable) return false
    if (this.digCost(t) === Infinity) return false
    const above = this.at(x, y + 1, z)
    if (!above || above.falls || above.lava || above.water) return false
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const side = this.at(x + dx, y, z + dz)
      if (!side || side.lava || side.water) return false
    }
    return true
  }

  // a full cube to stand on and to click a face of
  isSolidFull (x, y, z) {
    const t = this.at(x, y, z)
    return !!t && t.full && !t.danger && !t.climbable
  }

  canPlaceAt (x, y, z) {
    const t = this.at(x, y, z)
    return !!t && t.placeable
  }

  // a door or gate at x/y/z that lets a body through along `axis` ('x' or 'z'): { open: true } when it has
  // to be clicked first, null when it can't be passed (iron, or no way through)
  doorway (x, y, z, axis) {
    const t = this.at(x, y, z)
    if (!t || !t.door) return null
    if (t.door === 'door' && t.props.half !== 'lower') return null
    if (this.passes(t.stateId, axis)) return { open: false }
    if (/^iron_/.test(t.name)) return null
    const toggled = this.toggled(t)
    if (toggled != null && this.passes(toggled, axis)) return { open: true }
    return null
  }

  // the state after a click on the door or gate
  toggled (t) {
    if (t.toggled !== undefined) return t.toggled
    let id = null
    try {
      const open = t.props.open === true || t.props.open === 'true'
      id = this.Block.fromProperties(t.name, { ...t.props, open: !open }, 0).stateId
    } catch (e) { id = null }
    t.toggled = id
    return id
  }

  // a 0.6 wide body in the middle of the cell moving along axis misses every box of the state
  passes (stateId, axis) {
    const shapes = this.world.info(stateId).shapes
    const lo = axis === 'x' ? 2 : 0
    for (const s of shapes) {
      if (s[lo] < 0.8 && s[lo + 3] > 0.2) return false
    }
    return true
  }

  // extra ticks for being close to things that hurt: lava next to the path, hostile mobs, other players
  dangerCost (x, y, z) {
    if (!this.threats.length && this.options.avoidLava === false) return 0
    const key = (x * 4096 + z) * 4096 + y
    let c = this.dangerCache.get(key)
    if (c !== undefined) return c
    c = 0
    if (this.options.avoidLava !== false) {
      for (let dx = -1; dx <= 1 && !c; dx++) {
        for (let dz = -1; dz <= 1 && !c; dz++) {
          if (!dx && !dz) continue
          for (let dy = -1; dy <= 1; dy++) {
            const t = this.at(x + dx, y + dy, z + dz)
            if (t && t.lava) { c += COST.nearLava; break }
          }
        }
      }
    }
    for (const e of this.threats) {
      const dx = e.x - (x + 0.5)
      const dy = e.y - y
      const dz = e.z - (z + 0.5)
      const d = Math.sqrt(dx * dx + dy * dy * 0.5 + dz * dz)
      if (d < e.radius) c += e.weight * (1 - d / e.radius) ** 2
    }
    this.dangerCache.set(key, c)
    return c
  }

  isWater (x, y, z) {
    const t = this.at(x, y, z)
    return !!t && t.water
  }

  isClimbable (x, y, z) {
    const t = this.at(x, y, z)
    return !!t && t.climbable
  }

  // extra ticks for standing somewhere slow
  floorPenalty (x, floor, z) {
    const t = this.at(x, Math.floor(floor) - (floor % 1 === 0 ? 1 : 0), z)
    return t && t.slow ? COST.avoid : 0
  }
}

module.exports = { Terrain, PLAYER_HEIGHT, STEP, PLACEABLE }
