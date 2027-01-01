'use strict'
// One test per bug that was found by comparing with the vanilla client or by running the obstacle course.

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')
const { Vec3 } = require('vec3')
const { makeWorld, makePlayer } = require('./helpers')
const WorldView = require('../lib/engine/world')
const { installControls } = require('../lib/client/controls')
const { installDigger } = require('../lib/pathfinder/digger')
const { attributeRegistry } = require('../lib/client/registries')

const KEYS = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }

test('scaffolding is no wall from the side but holds a player standing on it', () => {
  const { p } = makePlayer('1.21.4', w => { w.fill(-5, 63, -5, 5, 63, 5, 'stone'); w.fill(-5, 64, 2, 5, 64, 2, 'scaffolding', { distance: 0, bottom: false, waterlogged: false }) })
  p.pos = { x: 0.5, y: 64, z: 0.5 }
  for (let i = 0; i < 20; i++) p.tick({ ...KEYS, forward: true })
  assert.ok(p.pos.z > 2.3, `walked into it: ${p.pos.z}`)
  p.pos = { x: 0.5, y: 65, z: 2.5 }
  p.vel = { x: 0, y: 0, z: 0 }
  for (let i = 0; i < 10; i++) p.tick(KEYS)
  assert.equal(p.pos.y, 65)
})

test('signs and gates stop a current, carpets and ladders do not', () => {
  const view = new WorldView(makeWorld('1.21.4').bot)
  const facts = (name) => view.info(view.registry.blocksByName[name].defaultState).blocksCurrent
  for (const name of ['oak_sign', 'oak_wall_sign', 'oak_fence_gate', 'stone', 'oak_pressure_plate']) assert.equal(facts(name), true, name)
  for (const name of ['white_carpet', 'ladder', 'snow', 'short_grass', 'flower_pot']) assert.equal(facts(name), false, name)
})

test('falling past a vine forgets the height fallen', () => {
  const { p } = makePlayer('1.21.4', w => w.set(0, 60, 0, 'vine', { east: true, west: false, north: false, south: false, up: false }))
  p.V.clientFallDistance = true
  p.pos = { x: 0.5, y: 100, z: 0.5 }
  let before = 0
  while (p.pos.y > 59) { before = Math.max(before, p.fallDistance); p.tick(KEYS) }
  assert.ok(before > 20)
  assert.ok(p.fallDistance < 5, `still ${p.fallDistance}`)
})

test('attributes of 26.2 and later are named in the order the server numbers them', () => {
  assert.equal(attributeRegistry(775)[0], 'armor')
  assert.deepEqual(attributeRegistry(776).slice(0, 2), ['air_drag_modifier', 'armor'])
  assert.equal(attributeRegistry(776).indexOf('movement_speed'), 26)
})

function fakeBot () {
  const bot = new EventEmitter()
  bot.entity = { yaw: 0, pitch: 0, position: new Vec3(0, 64, 0), eyeHeight: 1.62 }
  return bot
}

test('the mouse turns by whole pixels also at full speed, and looks on the way share one promise', async () => {
  const bot = fakeBot()
  const ctx = { bot, options: { turnSpeed: 35 }, player: { yRot: 0, xRot: 0, pos: { x: 0, y: 0, z: 0 }, eyeHeight: () => 1.62 } }
  installControls(ctx)
  const looks = []
  for (let i = 0; i < 3; i++) looks.push(bot.look(Math.PI / 2 + i * 0.001, 0))
  let last = ctx.player.yRot
  for (let i = 0; i < 12; i++) {
    ctx.turn()
    const pixels = (ctx.player.yRot - last) / Math.fround(0.15)
    assert.ok(Math.abs(pixels - Math.round(pixels)) < 1e-3, `${pixels} pixels`)
    last = ctx.player.yRot
  }
  await Promise.all(looks)
})

test('two digs at once do not lose the first, and a disconnect ends it', async () => {
  const bot = fakeBot()
  const block = { name: 'stone', type: 1, position: new Vec3(0, 64, 2) }
  let turned
  Object.assign(bot, {
    world: { raycast: () => ({ position: block.position, face: 2, intersect: new Vec3(0.5, 64.5, 2) }) },
    lookAt: () => new Promise(resolve => { turned = resolve }),
    digTime: () => 1000,
    blockAt: () => block,
    swingArm () {}
  })
  const ctx = { bot, client: { write () {} }, V: { protocol: 769 }, nextSequence: () => 1, equipFor: async () => {} }
  installDigger(ctx)
  const first = ctx.dig(block)
  await assert.rejects(ctx.dig(block), /already digging/)
  await new Promise(resolve => setImmediate(resolve))
  turned()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(ctx.isDigging())
  bot.emit('end')
  await assert.rejects(first, /disconnected/)
  assert.ok(!ctx.isDigging())
})
