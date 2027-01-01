'use strict'
// Block / fluid access layer for the vanilla physics port.
// Reads mineflayer's world (prismarine-world) and caches per-stateId block traits.

const { f32 } = require('./mth')
const { blocksCurrent, sturdySide } = require('./fluid-blocks')

const CLIMBABLE = new Set([
  'ladder', 'vine', 'scaffolding', 'weeping_vines', 'weeping_vines_plant',
  'twisting_vines', 'twisting_vines_plant', 'cave_vines', 'cave_vines_plant'
])
const GLIDE_THROUGH = /^(vine|(twisting|weeping|cave)_vines(_plant)?)$/
const WATER_SOURCES = new Set(['seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column'])
const FRICTION = { ice: 0.98, packed_ice: 0.98, frosted_ice: 0.98, brittle_ice: 0.98, blue_ice: 0.989, slime_block: 0.8, slime: 0.8 }
const SPEED_FACTOR = { soul_sand: 0.4, honey_block: 0.4 }
const JUMP_FACTOR = { honey_block: 0.5 }

const FULL = [0, 0, 0, 1, 1, 1]
const NO_SHAPES = []
const SNOW_FULL = [FULL]
const SNOW_FALLING = [[0, 0, 0, 1, f32(0.9), 1]]
const ABOVE_EPSILON = f32(1.0e-5)
const SHAPE_EPSILON = 1.0e-7
const SCAFFOLD = [
  [0, 0.875, 0, 1, 1, 1], [0, 0, 0, 0.125, 0.875, 0.125], [0.875, 0, 0, 1, 0.875, 0.125],
  [0, 0, 0.875, 0.125, 0.875, 1], [0.875, 0, 0.875, 1, 0.875, 1]
]
const SCAFFOLD_BOTTOM = [[0, 0, 0, 1, 0.125, 1]]

// does the collision shape of the block at x y z overlap bb (BlockCollisions#computeNext): a full cube is
// compared exactly, any other shape has to overlap by more than 1e-7
function touches (info, shapes, x, y, z, bb) {
  const e = info.fullCube ? 0 : SHAPE_EPSILON
  for (let k = 0; k < shapes.length; k++) {
    const s = shapes[k]
    if (s[0] + x < bb.maxX - e && s[3] + x > bb.minX + e && s[1] + y < bb.maxY - e && s[4] + y > bb.minY + e &&
      s[2] + z < bb.maxZ - e && s[5] + z > bb.minZ + e) return true
  }
  return false
}

const ABS_MAX = 29999984

// WorldBorder: a square the player can't leave; while the size lerps the box is rounded out to whole blocks
class Border {
  constructor () { this.reset() }

  reset () {
    this.centerX = 0
    this.centerZ = 0
    this.from = this.to = 5.9999968e7
    this.start = 0
    this.duration = 0
    this.ticksLeft = 0
    this.byTicks = false
    this.cached = null
  }

  setCenter (x, z) { this.centerX = x; this.centerZ = z; this.cached = null }
  setSize (size) { this.from = this.to = size; this.duration = 0; this.ticksLeft = 0; this.cached = null }
  lerp (from, to, duration, byTicks) {
    if (from === to || duration <= 0) return this.setSize(to)
    this.from = from
    this.to = to
    this.byTicks = byTicks
    this.duration = duration
    this.start = Date.now()
    this.ticksLeft = byTicks ? duration : 0
    this.cached = null
  }

  // the client's moving border counts down every tick from 1.21.9, in real milliseconds before
  tick () { if (this.byTicks && this.ticksLeft > 0) this.ticksLeft-- }

  moving () { return this.duration > 0 && this.progress() < 1 }
  progress () {
    if (this.duration <= 0) return 1
    return this.byTicks ? 1 - this.ticksLeft / this.duration : (Date.now() - this.start) / this.duration
  }

  size () {
    const d = this.progress()
    return d < 1 ? this.from + (this.to - this.from) * d : this.to
  }

  bounds () {
    if (this.cached && !this.moving()) return this.cached
    const half = this.size() / 2
    const clamp = (v) => Math.max(-ABS_MAX, Math.min(ABS_MAX, v))
    const b = { minX: clamp(this.centerX - half), minZ: clamp(this.centerZ - half), maxX: clamp(this.centerX + half), maxZ: clamp(this.centerZ + half) }
    if (!this.moving()) this.cached = b
    return b
  }

  // the collision shape is the outside of the bounds rounded out to whole blocks
  shapeBounds () {
    const b = this.bounds()
    return { minX: Math.floor(b.minX), minZ: Math.floor(b.minZ), maxX: Math.ceil(b.maxX), maxZ: Math.ceil(b.maxZ) }
  }

  // WorldBorder#isInsideCloseToBorder for an entity at x/z with the (movement-expanded) box bb
  closeTo (x, z, bb) {
    // the default border sits at the edge of the world
    if (this.to >= 5.9e7 && this.from >= 5.9e7) return null
    const b = this.bounds()
    const margin = Math.max(Math.max(Math.abs(bb.maxX - bb.minX), Math.abs(bb.maxZ - bb.minZ)), 1)
    const distance = Math.min(z - b.minZ, b.maxZ - z, x - b.minX, b.maxX - x)
    if (!(distance < margin * 2)) return null
    if (!(x >= b.minX - margin && x < b.maxX + margin && z >= b.minZ - margin && z < b.maxZ + margin)) return null
    return this.shapeBounds()
  }

  contains (x, z) {
    const b = this.bounds()
    return x >= b.minX && x < b.maxX && z >= b.minZ && z < b.maxZ
  }
}

class WorldView {
  constructor (bot) {
    this.bot = bot
    this.registry = bot.registry
    this.Block = require('prismarine-block')(bot.registry)
    let states = 1
    for (const b of bot.registry.blocksArray ?? []) states = Math.max(states, (b.maxStateId ?? b.id) + 1)
    this.infos = new Array(states).fill(null)
    this.boxes = []
    this.boxPool = []
    this.pos = { x: 0, y: 0, z: 0 }
    // collision context of the entity that is moving: { bottom, fallDistance, walksOnPowderSnow, descending }
    this.entity = null
    // while an entity ticks nothing else can change the world, so column lookups are memoised
    this.ticking = false
    this.columns = new Map()
    this.bottom = 0
    this.top = 256
    this.border = new Border()
  }

  beginTick (entity = null) {
    this.entity = entity
    this.ticking = true
    this.columns.clear()
    this.bottom = this.minY
    this.top = this.maxY
  }

  endTick () {
    this.entity = null
    this.ticking = false
  }

  column (cx, cz) {
    if (!this.ticking) return this.bot.world.getColumn(cx, cz)
    const key = cx * 4194304 + cz
    let col = this.columns.get(key)
    if (col === undefined) {
      col = this.bot.world.getColumn(cx, cz) ?? null
      this.columns.set(key, col)
    }
    return col
  }

  // PowderSnowBlock#getCollisionShape
  powderSnowShapes (y) {
    const e = this.entity
    if (!e) return NO_SHAPES
    if (e.fallDistance > 2.5) return SNOW_FALLING
    if (e.walksOnPowderSnow && e.bottom > y + 1 - ABOVE_EPSILON && !e.descending) return SNOW_FULL
    return NO_SHAPES
  }

  // ScaffoldingBlock#getCollisionShape: solid only from above, and for an entity that is not sneaking down
  scaffoldShapes (info, y) {
    const e = this.entity
    if (!e || (e.bottom > y + 1 - ABOVE_EPSILON && !e.descending)) return SCAFFOLD
    const unsupported = Number(info.props.distance) !== 0 && (info.props.bottom === true || info.props.bottom === 'true')
    return unsupported && e.bottom > y - ABOVE_EPSILON ? SCAFFOLD_BOTTOM : NO_SHAPES
  }

  // collision shape of a block for the entity that is moving
  shapesFor (info, y) {
    if (info.isPowderSnow) return this.powderSnowShapes(y)
    return info.isScaffolding ? this.scaffoldShapes(info, y) : info.shapes
  }

  get minY () { return this.bot.game?.minY ?? 0 }
  get maxY () { return this.minY + (this.bot.game?.height ?? 256) }

  hasChunk (bx, bz) {
    return !!this.column(Math.floor(bx) >> 4, Math.floor(bz) >> 4)
  }

  // returns null when the column is not loaded
  stateAt (x, y, z) {
    const col = this.column(x >> 4, z >> 4)
    if (!col) return null
    if (this.ticking ? (y < this.bottom || y >= this.top) : (y < this.minY || y >= this.maxY)) return 0
    this.pos.x = x & 15; this.pos.y = y; this.pos.z = z & 15
    return col.getBlockStateId(this.pos)
  }

  info (stateId) {
    let i = this.infos[stateId]
    if (i == null) i = this.infos[stateId] = this._build(stateId)
    return i
  }

  blockAt (x, y, z) {
    const s = this.stateAt(x, y, z)
    return this.info(s ?? 0)
  }

  _build (stateId) {
    let b
    try { b = this.Block.fromStateId(stateId, 0) } catch (e) { b = null }
    const name = b?.name ?? 'air'
    const props = (b && b.getProperties) ? b.getProperties() : {}
    const shapes = (b && Array.isArray(b.shapes)) ? b.shapes.filter(s => s && s.length === 6) : []
    const info = {
      stateId,
      name,
      props,
      shapes,
      isAir: name === 'air' || name === 'cave_air' || name === 'void_air',
      friction: f32(FRICTION[name] ?? 0.6),
      speedFactor: f32(SPEED_FACTOR[name] ?? 1.0),
      jumpFactor: f32(JUMP_FACTOR[name] ?? 1.0),
      climbable: CLIMBABLE.has(name),
      glideThrough: GLIDE_THROUGH.test(name),
      isTrapdoor: name.endsWith('_trapdoor'),
      isLadder: name === 'ladder',
      isSlime: name === 'slime_block' || name === 'slime',
      isBed: name.endsWith('_bed') || name === 'bed',
      isShelfMushroom: name === 'shelf_mushroom', // bounces like a bed, 26.3+
      isHoney: name === 'honey_block',
      isCobweb: name === 'cobweb' || name === 'web',
      isBerryBush: name === 'sweet_berry_bush',
      isPowderSnow: name === 'powder_snow',
      isScaffolding: name === 'scaffolding',
      isFenceLike: name.endsWith('_fence') || name.endsWith('_wall') || name.endsWith('_fence_gate'),
      isBubbleColumn: name === 'bubble_column',
      bubbleDrag: props.drag === true || props.drag === 'true',
      fullCube: shapes.length === 1 && shapes[0].every((v, k) => v === FULL[k]),
      fluid: null
    }
    // Block#isFaceSturdy(DOWN): the bottom of the block is a full square
    info.sturdyBottom = info.isScaffolding ? false : shapes.some(v => v[0] === 0 && v[1] === 0 && v[2] === 0 && v[3] === 1 && v[5] === 1)
    info.blocksCurrent = blocksCurrent(name, shapes)
    // solid sides in the order of fluids.js SIDES: the side that faces a fluid's neighbour, ice never counts
    const ice = name === 'ice' || name === 'frosted_ice' || name === 'brittle_ice'
    info.solidSides = ice ? [false, false, false, false] : [[2, 0], [2, 1], [0, 0], [0, 1]].map(([axis, end]) => sturdySide(name, props, shapes, axis, end))
    info.suffocating = info.fullCube && !(b?.transparent ?? true)
    // fluids
    if (name === 'water' || name === 'lava' || name === 'flowing_water' || name === 'flowing_lava') {
      const level = Number(props.level ?? 0)
      const falling = level >= 8
      const amount = falling ? 8 : (level === 0 ? 8 : 8 - level)
      info.fluid = { type: name.includes('water') ? 'water' : 'lava', amount, falling, source: level === 0 }
    } else if (props.waterlogged === true || props.waterlogged === 'true' || WATER_SOURCES.has(name)) {
      info.fluid = { type: 'water', amount: 8, falling: false, source: true }
    }
    return info
  }

  fluidAt (x, y, z) {
    const s = this.stateAt(x, y, z)
    if (s == null) return null
    return this.info(s).fluid
  }

  // FluidState.getOwnHeight()
  static ownHeight (fluid) {
    return fluid ? f32(fluid.amount / 9.0) : 0
  }

  // FluidState.getHeight(level, pos)
  fluidHeight (x, y, z, fluid) {
    if (!fluid) return 0
    const above = this.fluidAt(x, y + 1, z)
    if (above && above.type === fluid.type) return 1.0
    return WorldView.ownHeight(fluid)
  }

  // Collect every collision box that could touch `bb` (BlockCollisions semantics:
  // unloaded chunks collide with nothing, outside build height is air).
  // The returned list and its boxes are reused by the next call.
  collisionBoxes (bb) {
    this.boxes.length = 0
    this.scan(bb, false)
    const b = this.borderNear(bb)
    if (b) {
      const I = Infinity
      this.boxes.push([-I, -I, -I, b.minX, I, I], [b.maxX, -I, -I, I, I, I], [b.minX, -I, -I, b.maxX, I, b.minZ], [b.minX, -I, b.maxZ, b.maxX, I, I])
    }
    return this.boxes
  }

  noCollision (bb) {
    if (this.scan(bb, true)) return false
    const b = this.borderNear(bb)
    // the outside of the border is solid
    return !b || (bb.minX >= b.minX && bb.maxX <= b.maxX && bb.minZ >= b.minZ && bb.maxZ <= b.maxZ)
  }

  // the border collides with the moving entity once it is close to it (and still inside)
  borderNear (bb) {
    const e = this.entity
    if (!e || e.x === undefined) return null
    return this.border.closeTo(e.x, e.z, bb)
  }

  // walks the blocks around bb and collects the boxes of every shape that overlaps it; with test set, stops at
  // the first one. Shapes reach at most half a block above their own (fences), hence the extra layer below.
  scan (bb, test) {
    const pool = this.boxPool
    const out = this.boxes
    const bottom = this.ticking ? this.bottom : this.minY
    const top = this.ticking ? this.top : this.maxY
    const x0 = Math.floor(bb.minX); const x1 = Math.floor(bb.maxX)
    const y0 = Math.max(bottom, Math.floor(bb.minY) - 1); const y1 = Math.min(top - 1, Math.floor(bb.maxY))
    const z0 = Math.floor(bb.minZ); const z1 = Math.floor(bb.maxZ)
    const pos = this.pos
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const col = this.column(x >> 4, z >> 4)
        if (!col) continue
        for (let y = y0; y <= y1; y++) {
          pos.x = x & 15; pos.y = y; pos.z = z & 15
          const info = this.info(col.getBlockStateId(pos))
          const shapes = this.shapesFor(info, y)
          if (shapes.length === 0 || !touches(info, shapes, x, y, z, bb)) continue
          if (test) return true
          for (let k = 0; k < shapes.length; k++) {
            const s = shapes[k]
            const b = pool[out.length] ?? (pool[out.length] = new Array(6))
            b[0] = s[0] + x; b[1] = s[1] + y; b[2] = s[2] + z; b[3] = s[3] + x; b[4] = s[4] + y; b[5] = s[5] + z
            out.push(b)
          }
        }
      }
    }
    return false
  }

  // CollisionGetter#findSupportingBlock: the block under the box closest to pos; ties go to the larger y, z, x
  supportingBlock (bb, pos) {
    let best = null
    let bestDistance = Infinity
    for (let x = Math.floor(bb.minX); x <= Math.floor(bb.maxX); x++) {
      for (let y = Math.floor(bb.minY) - 1; y <= Math.floor(bb.maxY); y++) {
        for (let z = Math.floor(bb.minZ); z <= Math.floor(bb.maxZ); z++) {
          const info = this.blockAt(x, y, z)
          const shapes = this.shapesFor(info, y)
          if (shapes.length === 0 || !touches(info, shapes, x, y, z, bb)) continue
          const dx = x + 0.5 - pos.x
          const dy = y + 0.5 - pos.y
          const dz = z + 0.5 - pos.z
          const distance = dx * dx + dy * dy + dz * dz
          const greater = best && (y !== best.y ? y > best.y : (z !== best.z ? z > best.z : x > best.x))
          if (distance < bestDistance || (distance === bestDistance && greater)) {
            bestDistance = distance
            best = { x, y, z }
          }
        }
      }
    }
    return best
  }

  containsAnyLiquid (bb) {
    const x0 = Math.floor(bb.minX); const x1 = Math.ceil(bb.maxX)
    const y0 = Math.floor(bb.minY); const y1 = Math.ceil(bb.maxY)
    const z0 = Math.floor(bb.minZ); const z1 = Math.ceil(bb.maxZ)
    for (let x = x0; x < x1; x++) {
      for (let y = y0; y < y1; y++) {
        for (let z = z0; z < z1; z++) {
          if (this.fluidAt(x, y, z)) return true
        }
      }
    }
    return false
  }
}

module.exports = WorldView
module.exports.Border = Border
