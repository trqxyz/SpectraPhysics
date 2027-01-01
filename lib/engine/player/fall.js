'use strict'

// What a falling player passes on the way down: climbable blocks, cobwebs, berry bushes and water forget the
// height fallen so far, even when a fast fall skips over them between two ticks.

const resets = (block) => block.climbable || block.isCobweb || block.isBerryBush

// VoxelShape#clip for a box of full width standing on the floor of the block at x y z
function crosses (from, to, x, y, z, height) {
  const o = [from.x - x, from.y - y, from.z - z]
  const d = [to.x - from.x, to.y - from.y, to.z - from.z]
  if (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] < 1.0e-7) return false
  const size = [1, height, 1]
  let inside = true
  let near = -Infinity
  let far = Infinity
  for (let i = 0; i < 3; i++) {
    const p = o[i] + d[i] * 0.001
    if (p < 0 || p >= size[i]) inside = false
    if (Math.abs(d[i]) < 1.0e-7) {
      if (o[i] < 0 || o[i] > size[i]) near = Infinity
      continue
    }
    const a = -o[i] / d[i]
    const b = (size[i] - o[i]) / d[i]
    near = Math.max(near, Math.min(a, b))
    far = Math.min(far, Math.max(a, b))
  }
  return inside || (near <= far && near > 0 && near < 1)
}

// the ray of Entity#move, 1.18.2 - 26.3: looked for only when one move is at least a block long
function passesSoftBlock (player, r, lengthSq) {
  let k = 1
  if (player.V.fallRayLimit) {
    const length = Math.sqrt(lengthSq)
    k = Math.min(length, player.V.fallRayLimit) / length
  }
  const from = player.pos
  const to = { x: from.x + r.x * k, y: from.y + r.y * k, z: from.z + r.z * k }
  const world = player.world
  const x0 = Math.floor(Math.min(from.x, to.x)); const x1 = Math.floor(Math.max(from.x, to.x))
  const y0 = Math.floor(Math.min(from.y, to.y)); const y1 = Math.floor(Math.max(from.y, to.y))
  const z0 = Math.floor(Math.min(from.z, to.z)); const z1 = Math.floor(Math.max(from.z, to.z))
  for (let y = y1; y >= y0; y--) {
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const block = world.blockAt(x, y, z)
        if (resets(block) && crosses(from, to, x, y, z, 1)) return true
        if (block.fluid && block.fluid.type === 'water' && crosses(from, to, x, y, z, world.fluidHeight(x, y, z, block.fluid))) return true
      }
    }
  }
  return false
}

module.exports = { resets, crosses, passesSoftBlock }
