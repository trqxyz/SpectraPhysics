'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')
const { Vec3 } = require('vec3')
const { makePlayer, keys } = require('./helpers')
const { raycast, lookVector } = require('../lib/engine/raycast')
const { riptide } = require('../lib/engine/player/glide')
const { installSharedChunks, sharedStats } = require('../lib/world/shared')

const flat = (w) => w.fill(-30, 63, -30, 30, 63, 30, 'stone')

test('a copied player ticks bit for bit like the original', () => {
  const { p } = makePlayer('1.21.4', (w) => {
    flat(w)
    w.fill(4, 64, -3, 8, 64, 3, 'water')
    w.fill(-6, 64, -3, -4, 64, 3, 'smooth_stone_slab', { type: 'bottom', waterlogged: false })
  })
  p.pos = { x: 0.5, y: 64, z: 0.5 }
  const plan = [keys({ forward: true, sprint: true }), keys({ forward: true, jump: true }), keys({ back: true, sneak: true }), keys({ left: true, jump: true })]
  for (let i = 0; i < 30; i++) p.tick(plan[i % 4])
  const copy = p.clone()
  const reused = p.clone()
  reused.copyFrom(p)
  for (let i = 0; i < 120; i++) {
    const k = plan[(i >> 3) % 4]
    p.tick(k); copy.tick(k); reused.tick(k)
    assert.deepEqual(copy.pos, p.pos)
    assert.deepEqual(reused.vel, p.vel)
  }
  // the copies are independent
  copy.pos.x += 5
  assert.notEqual(copy.pos.x, p.pos.x)
})

test('the world border stops the player at the block it is rounded out to', () => {
  const { p } = makePlayer('1.21.4', flat)
  p.world.border.setCenter(0.5, 0.5)
  p.world.border.setSize(16) // 8.5 -> the collision shape starts at 9
  p.pos = { x: 0.5, y: 64, z: 0.5 }
  p.yRot = -90 // facing +x
  for (let i = 0; i < 60; i++) p.tick(keys({ forward: true, sprint: true, jump: true }))
  assert.ok(Math.abs(p.pos.x + 0.3 - 9) < 1e-6, `stopped at ${p.pos.x}`)
  // far from it nothing changes
  p.world.border.setSize(1000)
  p.pos = { x: 0.5, y: 64, z: 0.5 }
  p.vel = { x: 0, y: 0, z: 0 }
  for (let i = 0; i < 40; i++) p.tick(keys({ forward: true, sprint: true }))
  assert.ok(p.pos.x > 9.5)
})

test('elytra glide: about ten blocks forward for one down, faster with a rocket', () => {
  const { p } = makePlayer('1.21.4', flat)
  p.env.canGlide = () => true
  p.pos = { x: 0.5, y: 200, z: 0.5 }
  p.yRot = -90
  p.xRot = 0
  p.tick(keys())
  p.tick(keys({ jump: true }))
  assert.equal(p.fallFlying, true)
  assert.equal(p.events.startFallFlying, true)
  assert.equal(p.pose, 'fall_flying')
  assert.ok(Math.abs(p.height() - 0.6) < 1e-6)
  p.xRot = 5
  for (let i = 0; i < 300; i++) p.tick(keys())
  const forward = p.pos.x
  const drop = 200 - p.pos.y
  assert.ok(forward / drop > 6 && forward / drop < 14, `glide ratio ${(forward / drop).toFixed(2)}`)

  const speed = () => Math.hypot(p.vel.x, p.vel.y, p.vel.z)
  const before = speed()
  p.rockets = 1
  p.xRot = 0
  for (let i = 0; i < 20; i++) p.tick(keys())
  assert.ok(speed() > 1.4 && speed() > before, `rocket speed ${speed().toFixed(2)}`)
})

test('riptide throws the player along the look and off the ground', () => {
  const { p } = makePlayer('1.21.4', flat)
  p.pos = { x: 0.5, y: 64, z: 0.5 }
  for (let i = 0; i < 5; i++) p.tick(keys())
  assert.equal(p.onGround, true)
  p.yRot = 0
  p.xRot = -90 // straight up
  const resting = p.vel.y // -0.0784 on the ground: the push adds to it
  riptide(p, 3)
  assert.ok(Math.abs(p.vel.y - (resting + 3)) < 1e-4, `push ${p.vel.y}`)
  assert.ok(Math.abs(p.pos.y - (64 + Math.fround(1.1999999))) < 1e-6, 'moved 1.2 up first')
  assert.equal(p.autoSpin, true)
})

test('the crosshair hits the near face, looks through water and stops at plants', () => {
  const { p } = makePlayer('1.21.4', (w) => {
    flat(w)
    w.set(3, 64, 0, 'stone')
    w.fill(1, 64, 2, 2, 64, 2, 'water')
    w.set(3, 64, 2, 'dirt')
    w.set(2, 64, -2, 'short_grass')
  })
  const eye = { x: 0.5, y: 64.5, z: 0.5 }
  const hit = raycast(p.world, eye, { x: 1, y: 0, z: 0 }, 5)
  assert.deepEqual([hit.x, hit.y, hit.z, hit.face], [3, 64, 0, 4])
  assert.ok(Math.abs(hit.point.x - 3) < 1e-9 && Math.abs(hit.distance - 2.5) < 1e-9)
  const wet = raycast(p.world, { x: 0.5, y: 64.5, z: 2.5 }, { x: 1, y: 0, z: 0 }, 5)
  assert.deepEqual([wet.x, wet.z], [3, 2])
  const grass = raycast(p.world, { x: 0.5, y: 64.5, z: -1.5 }, { x: 1, y: 0, z: 0 }, 5)
  assert.deepEqual([grass.x, grass.z], [2, -2])
  // the look vector of yaw -90 (east), pitch 90 (down)
  const v = lookVector(-90, 90)
  assert.ok(Math.abs(v.y + 1) < 1e-6)
})

function fakeBot (port) {
  const bot = new EventEmitter()
  const columns = {}
  bot._client = { options: { host: 'h', port } }
  bot.game = { dimension: 'overworld', minY: -64, height: 384 }
  bot.registry = { version: { minecraftVersion: '1.21.4' } }
  bot.world = { async: { columns }, getColumn: (x, z) => columns[x + ',' + z] ?? null }
  bot.load = (x, z) => {
    columns[x + ',' + z] = { id: Math.random() }
    bot.emit('chunkColumnLoad', new Vec3(x * 16, 0, z * 16))
  }
  bot.unload = (x, z) => {
    delete columns[x + ',' + z]
    bot.emit('chunkColumnUnload', new Vec3(x * 16, 0, z * 16))
  }
  installSharedChunks(bot)
  return bot
}

test('bots on the same server share one copy of each chunk column', () => {
  const port = 40000 + Math.floor(Math.random() * 1000)
  const a = fakeBot(port)
  const b = fakeBot(port)
  const other = fakeBot(port + 1)
  a.load(0, 0); a.load(1, 0)
  b.load(0, 0)
  other.load(0, 0)
  assert.equal(a.world.getColumn(0, 0), b.world.getColumn(0, 0), 'same object')
  assert.notEqual(other.world.getColumn(0, 0), a.world.getColumn(0, 0), 'another server keeps its own')
  // a reload replaces the shared copy for every holder
  const old = a.world.getColumn(0, 0)
  a.load(0, 0)
  assert.notEqual(a.world.getColumn(0, 0), old)
  assert.equal(b.world.getColumn(0, 0), a.world.getColumn(0, 0))
  const before = sharedStats()
  a.unload(0, 0); b.unload(0, 0); a.unload(1, 0); other.unload(0, 0)
  const after = sharedStats()
  assert.equal(before.columns - after.columns, 3)
})

test('server block updates for a predicted block wait for the acknowledgement, like the game client', () => {
  const { installUse } = require('../lib/actions/use')
  const { makeWorld } = require('./helpers')
  const WorldView = require('../lib/engine/world')
  const w = makeWorld('1.21.4')
  const bot = new EventEmitter()
  const client = new EventEmitter()
  const pos = new Vec3(1, 64, 1)
  const state = (n) => w.registry.blocksByName[n].defaultState
  // mineflayer's world: setting a block emits blockUpdate like prismarine-world does
  bot.world = {
    setBlockStateId (p, s) {
      const before = w.bot.world.getColumn(p.x >> 4, p.z >> 4).getBlockStateId(new Vec3(p.x & 15, p.y, p.z & 15))
      w.set(p.x, p.y, p.z, w.registry.blocksByStateId[s].name)
      bot.emit('blockUpdate', { stateId: before, position: p }, { stateId: s, position: p })
    }
  }
  bot.registry = w.registry
  bot.game = { gameMode: 'survival' }
  const view = new WorldView(w.bot)
  const ctx = { bot, client, player: { env: { attribute: () => null } }, V: { protocol: 769 }, state: { sequence: 0 }, world: view, tickActions: [] }
  installUse(ctx)
  const at = () => view.stateAt(1, 64, 1)

  ctx.predictBlock(pos, state('water'), 5)
  assert.equal(at(), state('water'))
  // the answer to the click arrives first and still shows air: kept aside
  bot.world.setBlockStateId(pos, state('air'))
  assert.equal(at(), state('water'))
  // the bucket's water follows, then the acknowledgement: the server's last word stands
  bot.world.setBlockStateId(pos, state('water'))
  client.emit('acknowledge_player_digging', { sequenceId: 5 })
  assert.equal(at(), state('water'))

  // refused: the server's air wins on the acknowledgement
  ctx.predictBlock(pos, state('stone'), 7)
  bot.world.setBlockStateId(pos, state('air'))
  assert.equal(at(), state('stone'))
  client.emit('acknowledge_player_digging', { sequenceId: 7 })
  assert.equal(at(), state('air'))
})
