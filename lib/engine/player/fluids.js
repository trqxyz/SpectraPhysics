'use strict'

const WorldView = require('../world')
const { f32 } = require('../mth')

const EYE_OFFSET = f32(0.11111111)
const WATER_PUSH = 0.014
const MIN_PUSH = 0.0045000000000000005
const EPSILON = f32(1.0e-5)
const MIN_CURRENT_SQ = EPSILON
const SIDES = [[0, -1], [0, 1], [-1, 0], [1, 0]]

// FlowingFluid#isSolidFace: the far side of the neighbour, as vanilla asks for the face in the same direction
function solidFace (world, x, y, z, side, type) {
  const block = world.blockAt(x, y, z)
  return block.solidSides[side] && !(block.fluid && block.fluid.type === type)
}

// FlowingFluid#getFlow
function flowAt (world, x, y, z, fluid) {
  const own = WorldView.ownHeight(fluid)
  let dx = 0
  let dz = 0
  for (const [sx, sz] of SIDES) {
    const nx = x + sx
    const nz = z + sz
    const other = world.fluidAt(nx, y, nz)
    if (other && other.type !== fluid.type) continue
    let height = other ? WorldView.ownHeight(other) : 0
    let diff = 0
    if (height === 0) {
      const block = world.blockAt(nx, y, nz)
      if (!block.blocksCurrent) {
        const below = world.fluidAt(nx, y - 1, nz)
        if (!below || below.type === fluid.type) {
          height = below ? WorldView.ownHeight(below) : 0
          if (height > 0) diff = f32(own - f32(height - f32(0.8888889)))
        }
      }
    } else {
      diff = f32(own - height)
    }
    dx += sx * diff
    dz += sz * diff
  }
  let vx = dx; let vy = 0; let vz = dz
  if (fluid.falling) {
    for (let i = 0; i < 4; i++) {
      const [sx, sz] = SIDES[i]
      if (solidFace(world, x + sx, y, z + sz, i, fluid.type) || solidFace(world, x + sx, y + 1, z + sz, i, fluid.type)) {
        const l = Math.sqrt(vx * vx + vz * vz)
        if (l < 1.0e-4) { vx = 0; vz = 0 } else { vx /= l; vz /= l }
        vy = -6
        break
      }
    }
  }
  const length = Math.sqrt(vx * vx + vy * vy + vz * vz)
  return length < 1.0e-4 ? { x: 0, y: 0, z: 0 } : { x: vx / length, y: vy / length, z: vz / length }
}

// Entity#updateFluidHeightAndDoFluidPushing
function touchFluid (player, type, scale) {
  const bb = player.bb().deflate(0.001)
  const x0 = Math.floor(bb.minX); const x1 = Math.ceil(bb.maxX)
  const y0 = Math.floor(bb.minY); const y1 = Math.ceil(bb.maxY)
  const z0 = Math.floor(bb.minZ); const z1 = Math.ceil(bb.maxZ)
  const pushed = !player.abilities.flying
  let height = 0
  let touching = false
  let px = 0; let py = 0; let pz = 0; let count = 0
  for (let x = x0; x < x1; x++) {
    for (let y = y0; y < y1; y++) {
      for (let z = z0; z < z1; z++) {
        const fluid = player.world.fluidAt(x, y, z)
        if (!fluid || fluid.type !== type) continue
        const top = f32(y + player.world.fluidHeight(x, y, z, fluid)) // added as floats before 26.1
        if (top < bb.minY) continue
        touching = true
        height = Math.max(top - bb.minY, height)
        if (!pushed) continue
        const flow = flowAt(player.world, x, y, z, fluid)
        const k = height < 0.4 ? height : 1
        px += flow.x * k; py += flow.y * k; pz += flow.z * k
        count++
      }
    }
  }
  if (px * px + py * py + pz * pz > 0) {
    const mean = 1 / count
    px *= mean; py *= mean; pz *= mean
    px *= scale; py *= scale; pz *= scale
    const length = Math.sqrt(px * px + py * py + pz * pz)
    if (Math.abs(player.vel.x) < 0.003 && Math.abs(player.vel.z) < 0.003 && length < MIN_PUSH) {
      const k = length < player.V.normalizeEpsilon ? 0 : 1 // Vec3#normalize gives up on tiny vectors
      px = px / length * MIN_PUSH * k; py = py / length * MIN_PUSH * k; pz = pz / length * MIN_PUSH * k
    }
    player.vel.x += px; player.vel.y += py; player.vel.z += pz
  }
  player.fluidHeight[type] = height
  return touching
}

// Entity#updateInWaterStateAndDoWaterCurrentPushing
function updateWater (player) {
  player.wasTouchingWater = touchFluid(player, 'water', WATER_PUSH)
  if (player.wasTouchingWater) player.fallDistance = 0
}

function updateEyes (player) {
  player.wasEyeInWater = player.eyeInWater
  const eyeY = player.pos.y + player.eyeHeight() - (player.V.eyeInWaterOffset ? EYE_OFFSET : 0)
  const bx = Math.floor(player.pos.x)
  const by = Math.floor(eyeY)
  const bz = Math.floor(player.pos.z)
  const fluid = player.world.fluidAt(bx, by, bz)
  const top = fluid && fluid.type === 'water' ? f32(by + player.world.fluidHeight(bx, by, bz, fluid)) : -Infinity
  player.eyeInWater = top > eyeY
}

const lavaPush = (player) => player.env.ultraWarm() ? 0.007 : 0.0023333333333333335

// flow collected from one kind of fluid during EntityFluidInteraction#update
const makeTracker = () => ({ height: 0, eyes: false, x: 0, y: 0, z: 0, count: 0 })
const trackers = { water: makeTracker(), lava: makeTracker() }
const NO_CURRENT = { x: 0, y: 0, z: 0 }

function resetTracker (t) {
  t.height = 0
  t.eyes = false
  t.x = t.y = t.z = t.count = 0
}

// EntityFluidInteraction.Tracker#applyCurrentTo up to the scaling, for a player
function currentOf (t, scale) {
  if (t.count === 0 || t.x * t.x + t.y * t.y + t.z * t.z < MIN_CURRENT_SQ) return NO_CURRENT
  const k = 1 / t.count
  return { x: t.x * k * scale, y: t.y * k * scale, z: t.z * k * scale }
}

function pushAtLeast (c) {
  const length = Math.sqrt(c.x * c.x + c.y * c.y + c.z * c.z)
  if (length < MIN_PUSH) {
    if (length < EPSILON) return NO_CURRENT
    return { x: c.x / length * MIN_PUSH, y: c.y / length * MIN_PUSH, z: c.z / length * MIN_PUSH }
  }
  return c
}

function addPush (player, c) {
  player.vel.x += c.x
  player.vel.y += c.y
  player.vel.z += c.z
}

// EntityFluidInteraction#update, 26.1+: one pass over the box for both fluids, the eyes and the currents
function scanFluids (player) {
  const { world, V } = player
  const { water, lava } = trackers
  resetTracker(water)
  resetTracker(lava)
  const own = player.bb()
  const bb = own.deflate(0.001)
  const x0 = Math.floor(bb.minX); const x1 = Math.ceil(bb.maxX) - 1
  const y0 = Math.floor(bb.minY); const y1 = Math.ceil(bb.maxY) - 1
  const z0 = Math.floor(bb.minZ); const z1 = Math.ceil(bb.maxZ) - 1
  // currents look at the neighbours, so nothing counts until the chunks around are loaded
  for (let cx = (x0 - 1) >> 4; cx <= (x1 + 1) >> 4; cx++) {
    for (let cz = (z0 - 1) >> 4; cz <= (z1 + 1) >> 4; cz++) if (!world.column(cx, cz)) return
  }
  const pushed = !player.abilities.flying
  const eyeX = Math.floor(player.pos.x)
  const eyeY = player.pos.y + player.eyeHeight()
  const eyeZ = Math.floor(player.pos.z)
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        const fluid = world.fluidAt(x, y, z)
        if (!fluid) continue
        const top = y + world.fluidHeight(x, y, z, fluid)
        if (top < bb.minY) continue
        const t = trackers[fluid.type]
        if (x === eyeX && z === eyeZ && eyeY >= y) {
          const full = V.fluidCameraHeight && fluid.source && world.blockAt(x, y + 1, z).sturdyBottom
          if (eyeY <= (full ? y + 1 : top)) t.eyes = true
        }
        t.height = Math.max(top - own.minY, t.height)
        if (!pushed) continue
        const flow = flowAt(world, x, y, z, fluid)
        const k = t.height < 0.4 ? t.height : 1
        t.x += flow.x * k; t.y += flow.y * k; t.z += flow.z * k
        t.count++
      }
    }
  }
}

// Entity#updateFluidInteraction, 26.1+
function interactWithFluids (player) {
  scanFluids(player)
  const { water, lava } = trackers
  player.fluidHeight.water = water.height
  player.fluidHeight.lava = lava.height
  player.eyeInWater = water.eyes
  player.wasTouchingWater = water.height > 0
  if (!player.V.fluidTrackers) {
    if (player.wasTouchingWater) player.fallDistance = 0
    if (player.abilities.flying) return
    for (const c of [currentOf(water, WATER_PUSH), currentOf(lava, lavaPush(player))]) {
      if (c === NO_CURRENT) continue
      addPush(player, Math.abs(player.vel.x) < 0.003 && Math.abs(player.vel.z) < 0.003 ? pushAtLeast(c) : c)
    }
    return
  }
  // 26.4: one push for all fluids together
  if (player.abilities.flying) return
  const a = currentOf(water, WATER_PUSH)
  const b = currentOf(lava, lavaPush(player))
  const c = { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }
  const nx = player.vel.x + c.x
  const nz = player.vel.z + c.z
  const noticeable = Math.sqrt(c.x * c.x + c.y * c.y + c.z * c.z) > EPSILON
  addPush(player, nx * nx + nz * nz < 9.0e-6 && noticeable ? pushAtLeast(c) : c)
}

// water and lava as the client version touches them
function updateFluidInteraction (player) {
  if (player.V.fluidInteraction) {
    interactWithFluids(player)
    return
  }
  player.fluidHeight.water = 0
  player.fluidHeight.lava = 0
  updateWater(player)
  touchFluid(player, 'lava', lavaPush(player))
}

// Player#updateSwimming
function updateSwimming (player) {
  if (player.abilities.flying || player.riding) {
    player.swimming = false
  } else if (player.swimming) {
    player.swimming = player.sprinting && player.isInWater()
  } else {
    const fluid = player.world.fluidAt(Math.floor(player.pos.x), Math.floor(player.pos.y), Math.floor(player.pos.z))
    const feet = !player.V.swimmingNeedsFeetInWater || (fluid && fluid.type === 'water')
    player.swimming = player.sprinting && player.canSwimWithEyes() && !!feet
  }
}

function updateFluids (player) {
  if (player.V.fluidInteraction) {
    player.wasEyeInWater = player.eyeInWater
    updateFluidInteraction(player)
  } else {
    updateFluidInteraction(player)
    updateEyes(player)
  }
  updateSwimming(player)
}

// LivingEntity#getEffectiveGravity
function effectiveGravity (player) {
  const gravity = player.V.attributes2005 ? player.env.attribute('gravity', 0.08) : 0.08
  if (player.vel.y > 0 || player.env.effect('slow_falling') == null) return gravity
  return player.V.attributes2005 ? Math.min(gravity, 0.01) : 0.01
}

// LivingEntity#computeModifiedFriction, 26.2+
function modifiedFriction (friction, modifier) {
  const v = f32(1 - f32(f32(1 - friction) * f32(modifier)))
  return v < 0 ? 0 : (v > 1 ? 1 : v)
}

// LivingEntity#getFluidFallingAdjustedMovement
function fluidFallingAdjusted (player, gravity, falling) {
  if (player.sprinting || gravity === 0) return
  const vy = player.vel.y
  if (falling && Math.abs(vy - 0.005) >= 0.003 && Math.abs(vy - gravity / 16) < 0.003) player.vel.y = -0.003
  else player.vel.y = vy - gravity / 16
}

module.exports = { updateFluids, updateWater, updateFluidInteraction, fluidFallingAdjusted, effectiveGravity, modifiedFriction }
