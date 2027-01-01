'use strict'
// The crosshair: Entity#pick for blocks. Walks the voxels along the look ray and hits the first block shape.
// Blocks without collision (grass, torches, flowers) still have an outline the crosshair stops at: the common
// ones have theirs here, any other counts as a full cube; fluids are looked through, as with
// ClipContext.Fluid.NONE.

const { f32, TRIG } = require('./mth')

const DEG = f32(Math.PI / 180)
const FACE = { x: [4, 5], y: [0, 1], z: [2, 3] } // [negative side, positive side]: down up north south west east
const FULL = [[0, 0, 0, 1, 1, 1]]
const px = (v) => v / 16
const box = (x0, y0, z0, x1, y1, z1) => [[px(x0), px(y0), px(z0), px(x1), px(y1), px(z1)]]
// outline shapes of common blocks without collision: the crosshair stops on them, and so does an attack
const GRASS = box(2, 0, 2, 14, 13, 14)
const TALL = box(2, 0, 2, 14, 16, 14)
const FLOWER = box(5, 0, 5, 11, 10, 11)
const SAPLING = box(2, 0, 2, 14, 12, 14)
const TORCH = box(6, 0, 6, 10, 10, 10)
const NO_OUTLINE = new Set(['light', 'structure_void', 'moving_piston'])
const outlines = new Map()
function outlineOf (name) {
  let o = outlines.get(name)
  if (o !== undefined) return o
  if (NO_OUTLINE.has(name)) o = null
  else if (/^(short_grass|grass|fern|dead_bush|nether_sprouts|warped_roots|crimson_roots)$/.test(name)) o = GRASS
  else if (/^(tall_grass|large_fern|sunflower|lilac|rose_bush|peony|tall_seagrass)$/.test(name)) o = TALL
  else if (/^(dandelion|poppy|blue_orchid|allium|azure_bluet|.*_tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|torchflower|pink_petals|.*_mushroom)$/.test(name)) o = FLOWER
  else if (/_sapling$|^(mangrove_propagule|cherry_sapling|bamboo_sapling)$/.test(name)) o = SAPLING
  else if (/^(torch|soul_torch|redstone_torch)$/.test(name)) o = TORCH
  else o = FULL
  outlines.set(name, o)
  return o
}

// Entity#calculateViewVector; trig is the sine table of the client version (versionFlags().trig)
function lookVector (yRot, xRot, { sin, cos } = TRIG.float) {
  const f = f32(xRot * DEG)
  const g = f32(-yRot * DEG)
  const h = cos(g)
  const i = sin(g)
  const j = cos(f)
  const k = sin(f)
  return { x: i * j, y: -k, z: h * j }
}

// slab test of a ray against one box; returns { t, axis, side } of the entry point or null
function hitBox (o, d, b, maxT) {
  let near = -Infinity
  let far = Infinity
  let axis = null
  let side = 0
  const keys = ['x', 'y', 'z']
  for (let i = 0; i < 3; i++) {
    const k = keys[i]
    const lo = b[i]
    const hi = b[i + 3]
    if (Math.abs(d[k]) < 1e-12) {
      if (o[k] < lo || o[k] > hi) return null
      continue
    }
    let t1 = (lo - o[k]) / d[k]
    let t2 = (hi - o[k]) / d[k]
    let s = -1
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; s = 1 }
    if (t1 > near) { near = t1; axis = k; side = s }
    if (t2 < far) far = t2
    if (near > far) return null
  }
  if (far < 0 || near > maxT || axis === null) return null
  return { t: Math.max(near, 0), axis, side }
}

function shapesFor (info) {
  if (info.shapes.length) return info.shapes
  if (info.isAir || (info.fluid && !info.props?.waterlogged)) return null
  return outlineOf(info.name)
}

// first block hit by the ray from `from` along the unit vector `dir`, within `range`
// -> { x, y, z, face, point, distance, stateId } or null (nothing, or an unloaded chunk in the way)
function raycast (world, from, dir, range) {
  let x = Math.floor(from.x)
  let y = Math.floor(from.y)
  let z = Math.floor(from.z)
  const stepX = Math.sign(dir.x)
  const stepY = Math.sign(dir.y)
  const stepZ = Math.sign(dir.z)
  const tDeltaX = stepX !== 0 ? Math.abs(1 / dir.x) : Infinity
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dir.y) : Infinity
  const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dir.z) : Infinity
  let tMaxX = stepX > 0 ? (x + 1 - from.x) * tDeltaX : stepX < 0 ? (from.x - x) * tDeltaX : Infinity
  let tMaxY = stepY > 0 ? (y + 1 - from.y) * tDeltaY : stepY < 0 ? (from.y - y) * tDeltaY : Infinity
  let tMaxZ = stepZ > 0 ? (z + 1 - from.z) * tDeltaZ : stepZ < 0 ? (from.z - z) * tDeltaZ : Infinity
  let t = 0
  while (t <= range) {
    const s = world.stateAt(x, y, z)
    if (s == null) return null
    const shapes = shapesFor(world.info(s))
    if (shapes) {
      let best = null
      for (const sh of shapes) {
        const box = [sh[0] + x, sh[1] + y, sh[2] + z, sh[3] + x, sh[4] + y, sh[5] + z]
        const h = hitBox(from, dir, box, range)
        if (h && (!best || h.t < best.t)) best = h
      }
      if (best) {
        const point = { x: from.x + dir.x * best.t, y: from.y + dir.y * best.t, z: from.z + dir.z * best.t }
        // the face is on the side the ray came from
        const face = FACE[best.axis][best.side > 0 ? 1 : 0]
        return { x, y, z, face, point, distance: best.t, stateId: s }
      }
    }
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      x += stepX; t = tMaxX; tMaxX += tDeltaX
    } else if (tMaxY < tMaxZ) {
      y += stepY; t = tMaxY; tMaxY += tDeltaY
    } else {
      z += stepZ; t = tMaxZ; tMaxZ += tDeltaZ
    }
  }
  return null
}

const FACE_NORMALS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
function faceIndex (nx, ny, nz) {
  return FACE_NORMALS.findIndex(n => n[0] === nx && n[1] === ny && n[2] === nz)
}

module.exports = { raycast, lookVector, FACE_NORMALS, faceIndex }
