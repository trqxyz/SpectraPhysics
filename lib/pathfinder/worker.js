'use strict'
// Worker thread side of the pathfinder: keeps copies of the chunk columns it was sent (per world, so bots
// on the same server share them), applies block changes, and runs A* without holding up the bot's ticks.

const { parentPort, workerData } = require('worker_threads')
const { Vec3 } = require('vec3')
const WorldView = require('../engine/world')
const { Terrain } = require('./terrain')
const { AStar } = require('./astar')
const goals = require('./goals')
const { raycast } = require('../engine/raycast')

const cancel = new Int32Array(workerData.cancel)
const worlds = new Map() // world key -> { registry, Chunk, columns, view, version, minY, height }

function worldFor (msg) {
  let w = worlds.get(msg.worldKey)
  if (w && w.version === msg.version) return w
  const registry = require('prismarine-registry')(msg.version)
  const Chunk = require('prismarine-chunk')(registry)
  const columns = new Map()
  const bot = {
    registry,
    world: { getColumn: (x, z) => columns.get(x + ',' + z) ?? null },
    game: { minY: msg.minY, height: msg.height }
  }
  w = { registry, Chunk, columns, version: msg.version, minY: msg.minY, height: msg.height, view: new WorldView(bot), used: Date.now() }
  worlds.set(msg.worldKey, w)
  return w
}

const pos = new Vec3(0, 0, 0)

function sync (w, msg) {
  for (const key of msg.drop ?? []) w.columns.delete(key)
  for (const c of msg.columns ?? []) {
    const column = new w.Chunk({ minY: w.minY, worldHeight: w.height })
    const data = Buffer.from(c.data.buffer, c.data.byteOffset, c.data.byteLength)
    if (c.mask != null) column.load(data, c.mask, false, true)
    else column.load(data)
    w.columns.set(c.x + ',' + c.z, column)
  }
  for (const [x, y, z, state] of msg.changes ?? []) {
    const column = w.columns.get((x >> 4) + ',' + (z >> 4))
    if (!column) continue
    pos.x = x & 15; pos.y = y; pos.z = z & 15
    column.setBlockStateId(pos, state)
  }
}

function search (msg) {
  // the sender counts on columns this thread no longer has
  if (!msg.fresh && !worlds.has(msg.worldKey)) return { id: msg.id, status: 'stale', path: [] }
  const w = worldFor(msg)
  const cancelled = () => Atomics.load(cancel, msg.id % cancel.length) === msg.id
  w.used = Date.now()
  sync(w, msg)
  w.view.border.setCenter(msg.border.centerX, msg.border.centerZ)
  w.view.border.setSize(msg.border.size)
  const terrain = new Terrain(w.view, msg.settings)
  terrain.tools = [null, ...msg.tools]
  terrain.effects = msg.effects
  terrain.threats = msg.threats
  terrain.blocks = msg.blocks
  const world = {
    raycast: (from, dir, range) => {
      const hit = raycast(w.view, from, dir, range)
      return hit && { position: new Vec3(hit.x, hit.y, hit.z) }
    }
  }
  const goal = goals.fromSpec(msg.goal, world)
  const opts = { ...msg.settings, tickTimeout: msg.settings.thinkTimeout, cancelled }
  const result = new AStar(msg.start, goal, terrain, opts).compute()
  return {
    id: msg.id,
    status: cancelled() ? 'cancelled' : result.status,
    cost: result.cost,
    time: result.time,
    visitedNodes: result.visitedNodes,
    generatedNodes: result.generatedNodes,
    path: result.path.map(n => ({
      x: n.x, y: n.y, z: n.z, floor: n.floor, kind: n.kind, cost: n.cost,
      dig: n.dig.map(d => [d[0], d[1], d[2], d[3].stateId]),
      place: n.place, door: n.door, water: n.water, climb: n.climb, gap: n.gap
    }))
  }
}

parentPort.on('message', (msg) => {
  if (msg.type === 'search') {
    try {
      parentPort.postMessage(search(msg))
    } catch (err) {
      parentPort.postMessage({ id: msg.id, status: 'error', error: err.stack ?? String(err) })
    }
  } else if (msg.type === 'sync') {
    try { sync(worldFor(msg), msg) } catch (e) {}
  } else if (msg.type === 'forget') {
    worlds.delete(msg.worldKey)
  }
})

// worlds nobody asked about for a while are dropped
setInterval(() => {
  for (const [key, w] of worlds) if (Date.now() - w.used > 5 * 60 * 1000) worlds.delete(key)
}, 60 * 1000).unref()
