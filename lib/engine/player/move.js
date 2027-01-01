'use strict'

const AABB = require('../aabb')
const { passesSoftBlock } = require('./fall')
const { f32, degToRadF, equal } = require('../mth')
const { collideLegacy, collideModern } = require('../collision')
const { onPos, speedFactor, updateSupportingBlock } = require('./blocks')
const { checkInsideBlocksLegacy, stepOn } = require('./effects')
const { updateWater, updateFluidInteraction, effectiveGravity, modifiedFriction } = require('./fluids')

const F_066 = f32(0.66)
const F_075 = f32(0.75)
const F_098 = f32(0.98)
const F_1EM5 = f32(1.0e-5)
const MINOR_ANGLE = f32(0.13962634)

// Player#canFallAtLeast: nothing to stand on within the next minHeight blocks
function canFall (player, bb, dx, dz, minHeight) {
  const e = player.V.edgeCheck === 'modern' ? 1.0e-7 : 0
  const down = player.V.edgeCheck === 'modern' ? 1.0e-7 : F_1EM5
  return player.world.noCollision(new AABB(bb.minX + e + dx, bb.minY - minHeight - down, bb.minZ + e + dz, bb.maxX - e + dx, bb.minY, bb.maxZ - e + dz))
}

// Player#maybeBackOffFromEdge, 1.21+
function backOffFromEdgeModern (player, vx, vz, step, bb) {
  if (!player.onGround && !(player.fallDistance < step && !canFall(player, bb, 0, 0, step - player.fallDistance))) return [vx, vz]
  const stepX = Math.sign(vx) * 0.05
  const stepZ = Math.sign(vz) * 0.05
  let x = vx
  let z = vz
  while (x !== 0 && canFall(player, bb, x, 0, step)) x = Math.abs(x) <= 0.05 ? 0 : x - stepX
  while (z !== 0 && canFall(player, bb, 0, z, step)) z = Math.abs(z) <= 0.05 ? 0 : z - stepZ
  while (x !== 0 && z !== 0 && canFall(player, bb, x, z, step)) {
    x = Math.abs(x) <= 0.05 ? 0 : x - stepX
    z = Math.abs(z) <= 0.05 ? 0 : z - stepZ
  }
  return [x, z]
}

// Player#maybeBackOffFromEdge
function backOffFromEdge (player, vx, vy, vz) {
  if (player.abilities.flying || !player.input.shift || vy > 0) return [vx, vz]
  const step = player.maxUpStep()
  const bb = player.bb()
  if (player.V.edgeCheck !== 'legacy') return backOffFromEdgeModern(player, vx, vz, step, bb)
  const aboveGround = player.onGround ||
    (player.fallDistance < step && !player.world.noCollision(bb.move(0, player.fallDistance - step, 0)))
  if (!aboveGround) return [vx, vz]
  const free = (x, z) => player.world.noCollision(bb.move(x, -step, z))
  const shrink = (d) => (d < 0.05 && d >= -0.05) ? 0 : (d > 0 ? d - 0.05 : d + 0.05)
  let x = vx
  let z = vz
  while (x !== 0 && free(x, 0)) x = shrink(x)
  while (z !== 0 && free(0, z)) z = shrink(z)
  while (x !== 0 && z !== 0 && free(x, z)) { x = shrink(x); z = shrink(z) }
  return [x, z]
}

// LocalPlayer#isHorizontalCollisionMinor
function isMinorCollision (player, mx, mz) {
  const r = degToRadF(player.yRot)
  const s = player.V.trig.sin(r)
  const c = player.V.trig.cos(r)
  const ix = player.xxa * c - player.zza * s
  const iz = player.zza * c + player.xxa * s
  const inputSq = ix * ix + iz * iz
  const moveSq = mx * mx + mz * mz
  if (inputSq < F_1EM5 || moveSq < F_1EM5) return false
  return Math.acos((ix * mx + iz * mz) / Math.sqrt(inputSq * moveSq)) < MINOR_ANGLE
}

function landOn (player, block) {
  const bounce = !player.input.shift && (block.isSlime ? 1 : (block.isBed ? F_066 : 0))
  if (bounce && player.vel.y < 0) player.vel.y = -player.vel.y * bounce
  else if (!bounce) player.vel.y = 0
}

const blockBounciness = (block) => block.isSlime ? 1 : (block.isBed || block.isShelfMushroom ? F_075 : 0)

// Entity#restituteMovementAfterCollisions, 26.2+: walls and ceilings bounce by the entity's bounciness attribute
// (0 by default), floors also by the block
function restitute (player, block, xBlocked, zBlocked, wantedY) {
  const V = player.V
  const suppressed = player.input.shift
  let restitution = suppressed ? 0 : player.env.attribute('bounciness', 0)
  const v = player.vel
  const vy = v.y
  const gravity = effectiveGravity(player)
  if (xBlocked) v.x = -v.x * restitution
  if (zBlocked) v.z = -v.z * restitution
  if (!player.verticalCollision) return
  if (wantedY < 0) {
    const soft = V.bounceNeedsMoreThanGravity ? -vy <= gravity : -vy < gravity
    restitution = soft || suppressed || block.isHoney ? 0 : Math.max(restitution, blockBounciness(block))
  }
  if (restitution > 0) {
    const portion = player.movedY / vy
    const drag = modifiedFriction(F_098, player.env.attribute('air_drag_modifier', 1))
    v.y = (portion * gravity - vy) * (1 + portion * (drag - 1)) * restitution
  } else {
    v.y = -vy * restitution
  }
}

function applyPosition (player, bb, r) {
  if (player.V.posFromBoundingBox) {
    const moved = bb.move(r.x, r.y, r.z)
    player.pos.x = (moved.minX + moved.maxX) / 2
    player.pos.y = moved.minY
    player.pos.z = (moved.minZ + moved.maxZ) / 2
  } else {
    player.pos.x += r.x
    player.pos.y += r.y
    player.pos.z += r.z
  }
}

function zeroBlockedAxes (player, vx, vz, r) {
  const V = player.V
  if (V.epsilonCollisionFlags) {
    if (!equal(vx, r.x)) player.vel.x = 0
    if (!equal(vz, r.z)) player.vel.z = 0
    return
  }
  // 1.14 - 1.18.1: the second write restores X when both axes are blocked
  const x = player.vel.x
  if (vx !== r.x) player.vel.x = 0
  if (vz !== r.z) {
    if (V.keepsXOnCornerCollision) player.vel.x = x
    player.vel.z = 0
  }
}

// Entity#checkFallDamage; 26.4 does this after the block effects instead
function updateFallDistance (player, dy) {
  const V = player.V
  if (player.onGround) player.fallDistance = 0
  else if (dy >= 0 || (V.fallDistanceDouble && player.wasTouchingWater)) return
  else if (V.clientFallDistance) {
    const fell = player.fallDistance - (V.fallDistanceFloatStep ? f32(dy) : dy)
    player.fallDistance = V.fallDistanceDouble ? fell : f32(fell)
  }
}

// Entity#move(MoverType.SELF, movement)
function move (player, mx, my, mz) {
  const V = player.V
  if (player.stuck) {
    mx *= player.stuck.x; my *= player.stuck.y; mz *= player.stuck.z
    player.stuck = null
    player.vel = { x: 0, y: 0, z: 0 }
  }
  const [bx, bz] = backOffFromEdge(player, mx, my, mz)
  mx = bx; mz = bz

  const bb = player.bb()
  const from = V.blockEffectsPerAxis ? { ...player.pos } : null
  const collide = V.modernStepUp ? collideModern : collideLegacy
  const r = collide(player.world, mx, my, mz, bb, player.onGround, player.maxUpStep())
  const lengthSq = r.x * r.x + r.y * r.y + r.z * r.z
  const wantedSq = mx * mx + my * my + mz * mz
  const applies = V.modernMoveThreshold ? (lengthSq > 1.0e-7 || wantedSq - lengthSq < 1.0e-7) : lengthSq > 1.0e-7
  if (applies) {
    if (V.fallRay && player.fallDistance !== 0 && lengthSq >= 1 && passesSoftBlock(player, r, lengthSq)) player.fallDistance = 0
    applyPosition(player, bb, r)
  }

  const xBlocked = V.epsilonCollisionFlags ? !equal(mx, r.x) : mx !== r.x
  const zBlocked = V.epsilonCollisionFlags ? !equal(mz, r.z) : mz !== r.z
  player.horizontalCollision = xBlocked || zBlocked
  player.minorHorizontalCollision = V.minorCollision && player.horizontalCollision && isMinorCollision(player, r.x, r.z)
  player.verticalCollision = my !== r.y
  player.onGround = player.verticalCollision && my < 0
  updateSupportingBlock(player, player.onGround, r.x, r.z)

  if (V.fluidRecheckInMove && !player.wasTouchingWater && !player.riding) {
    if (V.fluidInteraction) updateFluidInteraction(player)
    else updateWater(player)
  }
  if (!V.fluidTrackers) updateFallDistance(player, r.y)

  const standingOn = onPos(player)
  const block = player.world.blockAt(standingOn.x, standingOn.y, standingOn.z)
  if (V.restitution) {
    player.movedY = r.y
    if ((my !== 0 && player.verticalCollision) || player.horizontalCollision) restitute(player, block, xBlocked, zBlocked, my)
  } else {
    zeroBlockedAxes(player, mx, mz, r)
    if (my !== r.y) landOn(player, block)
  }
  if (!V.stepOnAfterTravel && player.onGround) stepOn(player, block)

  if (V.blockEffectsPerAxis && applies) player.movesThisTick.push({ from, to: { ...player.pos }, input: { x: mx, y: my, z: mz } })
  if (!V.blockEffectsAfterTravel) checkInsideBlocksLegacy(player)

  const factor = speedFactor(player)
  player.vel.x *= factor
  player.vel.z *= factor
}

module.exports = { move }
