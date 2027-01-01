'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')
const { Vec3 } = require('vec3')
const { makeWorld } = require('./helpers')
const WorldView = require('../lib/engine/world')
const { Terrain } = require('../lib/pathfinder/terrain')
const { AStar } = require('../lib/pathfinder/astar')
const { CoarseMap } = require('../lib/pathfinder/coarse')
const { createRemote, shutdownWorkers, pool } = require('../lib/pathfinder/remote')
const goals = require('../lib/pathfinder/goals')

const SETTINGS = { canDig: true, allowParkour: true, maxDropDown: 3, maxDigTicks: 400, tickTimeout: 4000, thinkTimeout: 4000, maxNodes: 200000 }

function setup () {
  const w = makeWorld('1.21.4')
  w.fill(-30, 63, -30, 30, 63, 30, 'stone')
  w.fill(4, 64, -30, 4, 66, 30, 'stone')
  w.fill(4, 64, 6, 4, 65, 6, 'air')
  const bot = new EventEmitter()
  Object.assign(bot, w.bot, { _client: { options: { host: 'test', port: Math.floor(Math.random() * 1e6) } } })
  const view = new WorldView(w.bot)
  const terrain = new Terrain(view, SETTINGS)
  const ctx = { bot, world: view }
  return { w, bot, terrain, remote: createRemote(ctx, terrain, SETTINGS) }
}

const strip = (r) => r.path.map(n => `${n.kind}@${n.x},${n.y},${n.z}`)

test('a search on a worker thread finds the same path as on the main thread', async (t) => {
  t.after(shutdownWorkers)
  const { terrain, remote } = setup()
  const start = { x: 0, y: 64, z: 0, floor: 64, dig: [], place: [] }
  for (const goal of [new goals.GoalBlock(8, 64, 0), new goals.GoalNear(8, 64, 3, 1), new goals.GoalXZ(10, -4)]) {
    const local = new AStar(start, goal, terrain, SETTINGS).compute()
    const r = await remote.search(start, goals.toSpec(goal)).promise
    assert.equal(r.status, local.status)
    assert.deepEqual(strip(r), strip(local))
    assert.equal(r.cost, local.cost)
  }
})

test('block changes and reloaded chunks reach the worker', async (t) => {
  t.after(shutdownWorkers)
  const { w, bot, remote } = setup()
  const start = { x: 0, y: 64, z: 0, floor: 64, dig: [], place: [] }
  const goal = goals.toSpec(new goals.GoalBlock(8, 64, 6))
  const before = await remote.search(start, goal).promise
  assert.ok(strip(before).some(s => s.endsWith('@4,64,6')), 'through the gap')
  // close the gap: the next search must go around it or dig
  w.set(4, 64, 6, 'stone')
  w.set(4, 65, 6, 'stone')
  for (const y of [64, 65]) bot.emit('blockUpdate', { stateId: 0 }, { stateId: w.registry.blocksByName.stone.defaultState, position: new Vec3(4, y, 6) })
  const after = await remote.search(start, goal).promise
  assert.equal(after.status, 'success')
  assert.ok(after.path.some(n => n.dig.length), 'digs through the closed wall')
  assert.ok(after.path.find(n => n.dig.length).dig.every(d => d[3].name === 'stone'), 'dig entries carry block traits')
})

test('a worker search can be cancelled', async (t) => {
  t.after(shutdownWorkers)
  const { remote } = setup()
  const start = { x: 0, y: 64, z: 0, floor: 64, dig: [], place: [] }
  // an unreachable goal makes the search run until it is told to stop
  const job = remote.search(start, goals.toSpec(new goals.GoalBlock(0, 200, 0)))
  job.cancel()
  const r = await job.promise
  assert.ok(['cancelled', 'noPath', 'timeout'].includes(r.status))
})

test('a worker that dropped the world after a long pause gets it again', async (t) => {
  t.after(shutdownWorkers)
  const { remote } = setup()
  const start = { x: 0, y: 64, z: 0, floor: 64, dig: [], place: [] }
  const goal = goals.toSpec(new goals.GoalBlock(8, 64, 0))
  const before = await remote.search(start, goal).promise
  for (const w of pool) for (const worldKey of w.have.keys()) w.worker.postMessage({ type: 'forget', worldKey })
  const after = await remote.search(start, goal).promise
  assert.equal(after.status, 'success')
  assert.deepEqual(strip(after), strip(before))
})

test('goal descriptions round-trip', () => {
  const list = [
    new goals.GoalBlock(1, 2, 3), new goals.GoalNear(1, 2, 3, 4), new goals.GoalXZ(5, 6), new goals.GoalNearXZ(5, 6, 2),
    new goals.GoalY(40), new goals.GoalGetToBlock(1, 2, 3),
    new goals.GoalCompositeAny([new goals.GoalBlock(1, 1, 1), new goals.GoalY(3)]),
    new goals.GoalInvert(new goals.GoalNear(0, 0, 0, 5))
  ]
  const node = { x: 3, y: 4, z: 5, floor: 4 }
  for (const g of list) {
    const back = goals.fromSpec(goals.toSpec(g), null)
    assert.equal(back.heuristic(node), g.heuristic(node))
    assert.equal(back.isEnd(node), g.isEnd(node))
  }
  class Custom extends goals.Goal {}
  assert.equal(goals.toSpec(new Custom()), null)
  const entity = { position: new Vec3(10.5, 64, -3.2), isValid: true }
  assert.deepEqual(goals.toSpec(new goals.GoalFollow(entity, 2)), { type: 'near', x: 10, y: 64, z: -4, range: 2 })
})

test('the chunk route goes around a lake instead of swimming across', () => {
  const w = makeWorld('1.21.4')
  w.fill(-32, 63, -32, 47, 63, 47, 'stone')
  // a lake over the middle chunks, open only far to the south
  w.fill(-16, 60, -32, 31, 63, 31, 'water')
  const terrain = new Terrain(new WorldView(w.bot), SETTINGS)
  const route = new CoarseMap(terrain).route(-24, 64, 0, 40, 0)
  assert.equal(route[0].x >> 4, -2)
  assert.equal(route.at(-1).x >> 4, 2)
  assert.ok(route.some(p => p.z >> 4 >= 2), 'detours through the dry chunks to the south')
})
