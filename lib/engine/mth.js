'use strict'
// Port of net.minecraft.util.Mth pieces that affect movement results bit-for-bit.

const f32 = Math.fround

const SIN = new Float32Array(65536)
for (let i = 0; i < 65536; i++) SIN[i] = Math.sin(i * Math.PI * 2 / 65536)

const F_10430 = f32(10430.378)
const F_16384 = f32(16384)
const DEG_TO_RAD_F = f32(Math.PI / 180) // (float)Math.PI / 180F

function sin (value) {
  return SIN[Math.trunc(f32(f32(value) * F_10430)) & 65535]
}

function cos (value) {
  return SIN[Math.trunc(f32(f32(f32(value) * F_10430) + F_16384)) & 65535]
}

// 1.21.11: the argument and the index became doubles. 26.4: the index is rounded to the nearest entry instead
// of truncated, negative angles mirror positive ones and the quarter turns are exact.
const RAD_TO_INDEX = 10430.378350470453
const wrap16 = (v) => Math.trunc(v) % 65536 & 65535
const sinDouble = (v) => SIN[wrap16(v * RAD_TO_INDEX)]
const cosDouble = (v) => SIN[wrap16(v * RAD_TO_INDEX + 16384)]
const SIN_EXACT = SIN.slice()
SIN_EXACT[32768] = 0
const sinRounded = (v) => v >= 0 ? SIN_EXACT[wrap16(v * RAD_TO_INDEX + 0.5)] : -SIN_EXACT[wrap16(-v * RAD_TO_INDEX + 0.5)]
const cosRounded = (v) => SIN_EXACT[wrap16(Math.abs(v) * RAD_TO_INDEX + 16384 + 0.5)]

const TRIG = {
  float: { sin, cos },
  double: { sin: sinDouble, cos: cosDouble },
  rounded: { sin: sinRounded, cos: cosRounded }
}

// yRot (float degrees) -> radians exactly like `yRot * ((float)Math.PI / 180F)`
function degToRadF (deg) {
  return f32(f32(deg) * DEG_TO_RAD_F)
}

function clamp (v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v)
}

// Mth.equal(double, double) uses 1.0E-5F
const EQ_EPS = f32(1.0e-5)
function equal (a, b) {
  return Math.abs(b - a) < EQ_EPS
}

function wrapDegrees (deg) {
  let d = deg % 360
  if (d >= 180) d -= 360
  if (d < -180) d += 360
  return d
}

function lengthSqr (x, y, z) {
  return x * x + y * y + z * z
}

module.exports = { f32, sin, cos, TRIG, degToRadF, clamp, equal, wrapDegrees, lengthSqr }
