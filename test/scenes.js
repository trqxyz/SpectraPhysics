'use strict'
// Random scenes for comparing the engine with the vanilla client. A scene is a list of text commands (blocks,
// starting point, keys and rotation per tick) plus what this engine makes of it; the same commands were run
// through Mojang's LocalPlayer to record test/vanilla.json.

const { makeWorld } = require('./helpers')
const { PlayerPhysics, WorldView, versionFlags } = require('..')

const PROTOCOLS = { '1.20.4': 765, '1.20.6': 766, '1.21.1': 767, '1.21.3': 768, '1.21.4': 769, '1.21.5': 770, '1.21.8': 772, '1.21.10': 773, '1.21.11': 774, '26.1.2': 775, '26.2': 776, '26.3': 777, '26.4.1': 779 }

let s = 0
const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1))
const pick = (a) => a[int(0, a.length - 1)]
const wet = { waterlogged: false }
const facing = () => pick(['north', 'south', 'east', 'west'])
const fence = () => ({ east: rnd() < 0.5, west: rnd() < 0.5, north: rnd() < 0.5, south: rnd() < 0.5, ...wet })
const P = {
  solid: () => pick([['stone'], ['smooth_stone_slab', { type: 'bottom', ...wet }], ['smooth_stone_slab', { type: 'top', ...wet }], ['oak_fence', fence()],
    ['oak_stairs', { facing: facing(), half: pick(['top', 'bottom']), shape: 'straight', ...wet }], ['snow', { layers: int(1, 8) }], ['dirt_path'], ['stone']]),
  floor: () => pick([['ice'], ['blue_ice'], ['slime_block'], ['honey_block'], ['soul_sand'], ['packed_ice'], ['stone'], ['magma_block'], ['red_bed', { facing: facing(), part: 'foot', occupied: false }]]),
  water: () => ['water', { level: pick([0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]) }],
  lava: () => ['lava', { level: pick([0, 0, 0, 2, 4, 6, 8]) }],
  climb: () => pick([['ladder', { facing: facing(), ...wet }], ['scaffolding', { distance: 0, bottom: false, ...wet }], ['vine', { east: true, west: false, north: false, south: false, up: false }], ['oak_trapdoor', { facing: facing(), half: 'bottom', open: rnd() < 0.5, powered: false, ...wet }]]),
  stuck: () => pick([['cobweb'], ['sweet_berry_bush', { age: 3 }], ['powder_snow'], ['cobweb']]),
  bubble: () => ['bubble_column', { drag: rnd() < 0.4 }]
}
const KINDS = {
  solid: ['solid'], floor: ['floor', 'solid'], bounce: ['bounce'], water: ['water', 'solid'], pool: ['pool'], lava: ['lava', 'solid'], climb: ['climb', 'solid'],
  stuck: ['stuck', 'solid'], bubble: ['bubble'], mixed: ['solid', 'floor', 'water', 'climb', 'stuck', 'lava'], fly: ['solid'], sneak: ['solid', 'floor'], corridor: ['corridor'], edge: ['edge']
}
const str = ([name, props]) => `minecraft:${name}` + (props ? '[' + Object.entries(props).map(([k, v]) => `${k}=${v}`).join(',') + ']' : '')


// the block data is that of 26.1 for every version: the scenes only use blocks whose shapes never changed
function runScene (version, kind, seed, name = 0) {
  s = seed
  const w = makeWorld('26.1')
  const scene = [`scene ${name}:${kind}`]
  const fill = (a, b, c, d, e, f, st) => { w.fill(a, b, c, d, e, f, st[0], st[1]); scene.push(`f ${a} ${b} ${c} ${d} ${e} ${f} ${str(st)}`) }
  fill(-15, 60, -15, 15, 63, 15, ['stone'])
  let y = 64
  if (kind === 'edge') { fill(-15, 60, -15, 15, 63, 15, ['air']); for (let n = 0; n < 170; n++) { const x = int(-12, 12), z = int(-12, 12), h = int(0, 3); fill(x, 63 - h * (rnd() < 0.5 ? 0 : 1), z, Math.min(13, x + int(0, 2)), 63 - h * 0, z, rnd() < 0.7 ? ['stone'] : pick([['ice'], ['smooth_stone_slab', { type: 'bottom', ...wet }], ['honey_block'], ['slime_block']])) } fill(0, 63, 0, 0, 63, 0, ['stone']) } else if (kind === 'pool') { fill(-14, 56, -14, 14, 63, 14, ['water', { level: 0 }]); for (let n = 0; n < 30; n++) { const x = int(-14, 14), z = int(-14, 14), t = int(57, 63); fill(x, 57, z, x, t, z, P.solid()) } }
  else if (kind === 'bubble') { fill(-14, 56, -14, 14, 66, 14, ['water', { level: 0 }]); for (let n = 0; n < 90; n++) { const x = int(-10, 10), z = int(-10, 10); fill(x, 56, z, x, 66, z, P.bubble()) } } else if (kind === 'bounce') { for (let n = 0; n < 160; n++) { const x = int(-12, 12), z = int(-12, 12); fill(x, 63, z, x, 63, z, pick([['slime_block'], ['slime_block'], ['red_bed', { facing: facing(), part: 'foot', occupied: false }], ['stone'], ['honey_block']])) } for (let n = 0; n < 30; n++) { const x = int(-12, 12), z = int(-12, 12), t = int(66, 69); fill(x, t, z, x, t, z, P.solid()) } y = int(65, 80) } else if (kind === 'corridor') { fill(-12, 64, -12, 12, 68, 12, ['stone']); for (let n = 0; n < 60; n++) { const x = int(-11, 11), z = int(-11, 11); fill(x, 64, z, Math.min(11, x + int(0, 5)), 64 + int(0, 2), Math.min(11, z + int(0, 5)), ['air']) } fill(-1, 64, -1, 1, 65, 1, ['air']) } else {
    for (let n = 0; n < 150; n++) {
      const g = pick(KINDS[kind]); const x = int(-13, 13), z = int(-13, 13)
      const st = P[g]()
      if (g === 'floor') fill(x, 63, z, x, 63, z, st)
      else if (g === 'water' || g === 'lava') fill(x, pick([63, 64, 64]), z, Math.min(14, x + int(0, 3)), pick([64, 64, 65]), Math.min(14, z + int(0, 3)), st)
      else if (g === 'climb') { fill(x, 64, z, x, 64 + int(0, 5), z, st) } else { const b = pick([64, 64, 64, 65, 66]); fill(x, b, z, x, b, z, st) }
    }
    if (kind !== 'fly' && rnd() < 0.4) y = int(65, 72)
  }
  if (kind !== 'pool' && kind !== 'bubble') fill(0, 64, 0, 0, Math.max(y + 2, 66), 0, ['air'])
  const reg = Object.create(w.registry, { version: { value: Object.assign(Object.create(w.registry.version), { version: PROTOCOLS[version], minecraftVersion: version }) } })
  const food = 20
  const p = new PlayerPhysics(new WorldView(w.bot), versionFlags(reg), { movementSpeed: (sp) => sp ? 0.10000000149011612 * (1 + 0.30000001192092896) : 0.10000000149011612, food: () => food })
  p.pos = { x: 0.5, y, z: 0.5 }
  scene.push(`p 0.5 ${y} 0.5 0 0`)
  if (kind === 'fly') { p.abilities.mayfly = true; scene.push('mayfly') }
  const out = []
  for (let seg = 0; seg < 30; seg++) {
    if (Math.abs(p.pos.x) > 25 || Math.abs(p.pos.z) > 25) break // the test world ends at 32, vanilla's stub does not
    const n = int(1, 14)
    let k = 0
    if (rnd() < 0.8) k |= 1; else if (rnd() < 0.4) k |= 2
    if (rnd() < 0.2) k |= 4; if (rnd() < 0.2) k |= 8
    if (rnd() < 0.45) k |= 16
    if (rnd() < (kind === 'sneak' || kind === 'edge' ? 0.6 : 0.12)) k |= 32
    if (rnd() < 0.6) k |= 64
    const yaw = Math.round(rnd() * 3600 - 1800) / 8; const pitch = Math.round(rnd() * 1200 - 600) / 8
    scene.push(`k ${n} ${k} ${yaw} ${pitch}`)
    p.yRot = yaw; p.xRot = pitch
    const keys = { forward: !!(k & 1), back: !!(k & 2), left: !!(k & 4), right: !!(k & 8), jump: !!(k & 16), sneak: !!(k & 32), sprint: !!(k & 64) }
    for (let t = 0; t < n; t++) {
      p.tick(keys)
      out.push({ n: [p.pos.x, p.pos.y, p.pos.z, p.vel.x, p.vel.y, p.vel.z], f: [p.onGround, p.horizontalCollision, p.sprinting, p.swimming].map(Number).join(''), pose: p.pose, fall: p.fallDistance, k, yaw, pitch })
    }
  }
  return { scene, ticks: out, world: w }
}

module.exports = { runScene, KINDS: Object.keys(KINDS), PROTOCOLS }
