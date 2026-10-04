'use strict'
// What the pathfinder optimisations buy: look-ahead copies of the player, searches on a worker thread
// (time the bot's own thread is held up) and long trips cut into legs.
// usage: node bench/pathfinder.js

const { performance } = require('perf_hooks')
const { EventEmitter } = require('events')
const { makeWorld, makePlayer, keys } = require('../test/helpers')
const WorldView = require('../lib/engine/world')
const { PlayerPhysics } = require('../lib/engine/player')
const { Terrain } = require('../lib/pathfinder/terrain')
const { AStar } = require('../lib/pathfinder/astar')
const { CoarseMap } = require('../lib/pathfinder/coarse')
const { createRemote, shutdownWorkers } = require('../lib/pathfinder/remote')
const goals = require('../lib/pathfinder/goals')

// ---- look-ahead copies --------------------------------------------------------------------------
{
  const { p } = makePlayer('1.21.4', (w) => w.fill(-10, 63, -10, 10, 63, 10, 'stone'))
  p.pos = { x: 0.5, y: 64, z: 0.5 }
  for (let i = 0; i < 20; i++) p.tick(keys({ forward: true, sprint: true }))
  const oldClone = (src) => {
    const copy = new PlayerPhysics(src.world, src.V, src.env)
    for (const key of Object.keys(src)) {
      if (key === 'world' || key === 'V' || key === 'env' || key === 'collisionContext') continue
      const value = src[key]
      copy[key] = value !== null && typeof value === 'object' ? structuredClone(value) : value
    }
    return copy
  }
  const N = 20000
  let t = performance.now()
  for (let i = 0; i < N; i++) oldClone(p)
  const a = (performance.now() - t) / N * 1000
  t = performance.now()
  for (let i = 0; i < N; i++) p.clone()
  const b = (performance.now() - t) / N * 1000
  const reuse = p.clone()
  t = performance.now()
  for (let i = 0; i < N; i++) reuse.copyFrom(p)
  const c = (performance.now() - t) / N * 1000
  console.log(`player copy: structuredClone ${a.toFixed(1)} us, clone() ${b.toFixed(1)} us, copyFrom into a kept copy ${c.toFixed(1)} us`)
}

// ---- a course to search over ----------------------------------------------------------------------
function course () {
  const w = makeWorld('1.21.4')
  w.fill(-40, 63, -40, 200, 63, 40, 'stone')
  let seed = 7
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  for (let i = 0; i < 260; i++) {
    const x = Math.floor(-30 + rnd() * 220)
    const z = Math.floor(-35 + rnd() * 70)
    const h = 1 + Math.floor(rnd() * 3)
    if (rnd() < 0.5) w.fill(x, 64, z, x, 63 + h, z + Math.floor(rnd() * 8), 'stone')
    else w.fill(x, 64, z, x + Math.floor(rnd() * 8), 63 + h, z, 'stone')
  }
  w.fill(60, 63, -40, 70, 63, 30, 'water')
  return w
}

const SETTINGS = { canDig: true, allowParkour: true, maxDropDown: 3, maxDigTicks: 400, tickTimeout: 25, thinkTimeout: 8000, maxNodes: 400000 }

async function searches () {
  const w = course()
  const view = new WorldView(w.bot)
  const terrain = new Terrain(view, SETTINGS)
  const start = { x: 0, y: 64, z: 0, floor: 64, dig: [], place: [] }
  const goal = new goals.GoalBlock(180, 64, 5)

  // on the bot's thread, spread over ticks of 25 ms like the pathfinder does it
  let t = performance.now()
  const s = new AStar(start, goal, terrain, SETTINGS)
  let r
  let ticks = 0
  let held = 0
  do {
    const t0 = performance.now()
    r = s.compute()
    held = Math.max(held, performance.now() - t0)
    ticks++
  } while (r.status === 'partial')
  const local = performance.now() - t
  console.log(`main thread: ${r.status} ${r.path.length} moves, ${r.visitedNodes} nodes, ${local.toFixed(0)} ms over ${ticks} ticks, each tick held up to ${held.toFixed(1)} ms`)

  // on a worker: the bot's thread only packs the chunks (once) and the block changes
  const bot = new EventEmitter()
  Object.assign(bot, w.bot, { _client: { options: { host: 'bench', port: 1 } } })
  const remote = createRemote({ bot, world: view }, terrain, { ...SETTINGS })
  for (let i = 0; i < 2; i++) {
    t = performance.now()
    const job = remote.search(start, goals.toSpec(goal))
    const dispatch = performance.now() - t
    const rr = await job.promise
    console.log(`worker (${i ? 'chunks already there' : 'first search, sends the chunks'}): ${rr.status} ${rr.path.length} moves in ${(performance.now() - t).toFixed(0)} ms, bot thread busy ${dispatch.toFixed(1)} ms`)
  }

  // long trip: the chunk route, then a leg of 96 blocks
  const far = new goals.GoalBlock(190, 64, 0)
  t = performance.now()
  const route = new CoarseMap(terrain).route(0, 64, 0, far.x, far.z)
  const routeMs = performance.now() - t
  const wp = route.find(p => Math.hypot(p.x, p.z) > 80) ?? route.at(-1)
  t = performance.now()
  const leg = new AStar(start, new goals.GoalNearXZ(wp.x, wp.z, 4), terrain, { ...SETTINGS, tickTimeout: 8000 }).compute()
  console.log(`legs: chunk route of ${route.length} chunks in ${routeMs.toFixed(1)} ms, first leg ${leg.status} ${leg.path.length} moves, ${leg.visitedNodes} nodes in ${(performance.now() - t).toFixed(0)} ms`)
  shutdownWorkers()
}

searches()
