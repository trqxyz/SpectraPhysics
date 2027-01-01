'use strict'
// Elytra gliding (LivingEntity#travel's fall flying branch, updateFallFlyingMovement from 1.21.2), the boost
// of an attached firework rocket, and the riptide launch of TridentItem#releaseUsing.

const { f32 } = require('../mth')
const { move } = require('./move')
const { lookVector } = require('../raycast')

const DEG = f32(Math.PI / 180)
const F_099 = f32(0.99)
const F_098 = f32(0.98)
const F_12 = f32(1.1999999)

function travelFallFlying (player, gravity) {
  const V = player.V
  const { sin, cos } = V.trig
  // LivingEntity#checkSlowFallDistance (1.19.4+)
  if (V.slowFallDistanceCheck && player.vel.y > -0.5 && player.fallDistance > 1) player.fallDistance = 1
  const look = lookVector(player.yRot, player.xRot, player.V.trig)
  const f = f32(player.xRot * DEG)
  const d = Math.sqrt(look.x * look.x + look.z * look.z)
  const v = player.vel
  const e = Math.sqrt(v.x * v.x + v.z * v.z)
  const length = Math.sqrt(look.x * look.x + look.y * look.y + look.z * look.z)
  let h
  if (V.elytraDoubleCos) {
    h = Math.cos(f)
    h = h * h * Math.min(1, length / 0.4)
  } else {
    h = cos(f)
    h = f32(h * h * Math.min(1, length / 0.4))
  }
  let vx = v.x
  let vy = v.y + gravity * (-1 + h * 0.75)
  let vz = v.z
  if (vy < 0 && d > 0) {
    const i = vy * -0.1 * h
    vx += look.x * i / d
    vy += i
    vz += look.z * i / d
  }
  if (f < 0 && d > 0) {
    const i = e * -sin(f) * 0.04
    vx += -look.x * i / d
    vy += i * 3.2
    vz += -look.z * i / d
  }
  if (d > 0) {
    vx += (look.x / d * e - vx) * 0.1
    vz += (look.z / d * e - vz) * 0.1
  }
  player.vel = { x: vx * F_099, y: vy * F_098, z: vz * F_099 }
  move(player, player.vel.x, player.vel.y, player.vel.z)
}

// FireworkRocketEntity#tick for a rocket attached to a gliding player; rockets tick after the player
function rocketBoost (player) {
  const look = lookVector(player.yRot, player.xRot, player.V.trig)
  const v = player.vel
  player.vel = {
    x: v.x + (look.x * 0.1 + (look.x * 1.5 - v.x) * 0.5),
    y: v.y + (look.y * 0.1 + (look.y * 1.5 - v.y) * 0.5),
    z: v.z + (look.z * 0.1 + (look.z * 1.5 - v.z) * 0.5)
  }
}

// TridentItem#releaseUsing with riptide: a push along the look, then 1.2 blocks up when on the ground
function riptide (player, strength) {
  const { sin, cos } = player.V.trig
  const g = player.yRot
  const h = player.xRot
  let k = f32(-sin(f32(g * DEG)) * cos(f32(h * DEG)))
  let l = f32(-sin(f32(h * DEG)))
  let m = f32(cos(f32(g * DEG)) * cos(f32(h * DEG)))
  const n = f32(Math.sqrt(f32(f32(f32(k * k) + f32(l * l)) + f32(m * m))))
  const s = f32(strength)
  k = f32(k * f32(s / n))
  l = f32(l * f32(s / n))
  m = f32(m * f32(s / n))
  player.vel = { x: player.vel.x + k, y: player.vel.y + l, z: player.vel.z + m }
  player.autoSpin = true
  player.autoSpinTicks = 20
  if (player.onGround) move(player, 0, F_12, 0)
}

module.exports = { travelFallFlying, rocketBoost, riptide }
