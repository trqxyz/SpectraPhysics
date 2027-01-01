'use strict'
// Runs pathfinder searches on worker threads. One small pool per process serves every bot; each worker
// keeps the chunk columns it was sent per world (server + dimension + version), so bots on the same server
// share them. A column goes to a worker when the worker doesn't have it or the bot has (re)loaded it since;
// single block changes follow as a list.

const os = require('os')
const path = require('path')
const { Worker } = require('worker_threads')

const POOL_SIZE = Math.max(1, Math.min(2, (os.availableParallelism?.() ?? os.cpus().length) - 1))
const CANCEL_SLOTS = 64 // searches cancelled at the same time on one worker
const MAX_COLUMNS = 1500 // columns of one world a worker keeps before those the searching bot lacks are dropped
const pool = []
let nextId = 1

function createWorker () {
  const cancel = new SharedArrayBuffer(4 * CANCEL_SLOTS)
  const worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { cancel } })
  worker.unref()
  const w = {
    worker,
    cancel: new Int32Array(cancel),
    busy: 0,
    waiting: new Map(),
    have: new Map(), // world key -> Set of column keys the worker holds
    pending: new Map(), // world key -> block changes not sent yet
    dead: false
  }
  worker.on('message', (msg) => {
    const done = w.waiting.get(msg.id)
    if (!done) return
    w.waiting.delete(msg.id)
    w.busy--
    done(msg)
  })
  const fail = (err) => {
    w.dead = true
    for (const done of w.waiting.values()) done({ status: 'error', error: String(err?.message ?? err) })
    w.waiting.clear()
    const i = pool.indexOf(w)
    if (i >= 0) pool.splice(i, 1)
  }
  worker.on('error', fail)
  worker.on('exit', (code) => { if (code !== 0) fail(new Error('worker exited ' + code)) })
  return w
}

// a free worker that already has the world, else a new one while the pool has room, else the least busy
function pick (worldKey) {
  const alive = pool.filter(w => !w.dead)
  const ready = alive.find(w => w.have.has(worldKey) && w.busy === 0)
  if (ready) return ready
  if (alive.length < POOL_SIZE) {
    const w = createWorker()
    pool.push(w)
    return w
  }
  return alive.sort((a, b) => (a.busy - b.busy) || ((b.have.has(worldKey) ? 1 : 0) - (a.have.has(worldKey) ? 1 : 0)))[0]
}

function createRemote (ctx, terrain, settings) {
  const { bot } = ctx
  const dirty = new WeakMap() // worker -> Set of column keys this bot reloaded since it last synced that worker

  const worldKey = () => {
    const opts = bot._client?.options ?? {}
    return `${opts.host ?? 'local'}:${opts.port ?? 0}|${bot.game?.dimension ?? 'overworld'}|${bot.registry.version.minecraftVersion}`
  }

  bot.on('blockUpdate', (oldBlock, newBlock) => {
    if (!newBlock || oldBlock?.stateId === newBlock.stateId) return
    const p = newBlock.position
    const key = worldKey()
    const ck = (p.x >> 4) + ',' + (p.z >> 4)
    for (const w of pool) {
      if (!w.have.get(key)?.has(ck)) continue
      let list = w.pending.get(key)
      if (!list) w.pending.set(key, list = [])
      list.push([p.x, p.y, p.z, newBlock.stateId])
      if (list.length > 50000) { w.have.delete(key); w.pending.delete(key) }
    }
  })
  bot.on('chunkColumnLoad', (corner) => {
    const ck = (corner.x >> 4) + ',' + (corner.z >> 4)
    for (const w of pool) dirtyFor(w).add(ck)
  })

  function dirtyFor (w) {
    let set = dirty.get(w)
    if (!set) dirty.set(w, set = new Set())
    return set
  }

  // what brings the worker's copy of this world up to date for this bot
  function syncFor (w, key) {
    let have = w.have.get(key)
    const fresh = !have
    if (!have) w.have.set(key, have = new Set())
    const mine = dirtyFor(w)
    const columns = []
    const transfer = []
    const legacy = !bot.registry.version['>=']('1.18')
    for (const { chunkX, chunkZ, column } of bot.world.getColumns()) {
      const k = chunkX + ',' + chunkZ
      if (have.has(k) && !mine.has(k)) continue
      let data
      try { data = new Uint8Array(column.dump()) } catch (e) { continue }
      columns.push({ x: Number(chunkX), z: Number(chunkZ), data, mask: legacy ? column.getMask() : null })
      transfer.push(data.buffer)
      have.add(k)
    }
    const drop = []
    if (have.size > MAX_COLUMNS) {
      const loaded = new Set()
      for (const { chunkX, chunkZ } of bot.world.getColumns()) loaded.add(chunkX + ',' + chunkZ)
      for (const k of have) if (!loaded.has(k)) { have.delete(k); drop.push(k) }
    }
    mine.clear()
    const changes = w.pending.get(key) ?? []
    w.pending.delete(key)
    return { columns, transfer, changes, drop, fresh }
  }

  function serialTools () {
    return terrain.tools.slice(1).map(item => {
      let enchants = []
      try { enchants = item.enchants ?? [] } catch { enchants = [] }
      return { type: item.type, enchants: Array.isArray(enchants) ? enchants : [] }
    })
  }

  /** starts a search on a worker: { id, cancel(), promise -> A* result with block traits on dig entries } */
  function search (start, spec) {
    const key = worldKey()
    const w = pick(key)
    const id = nextId++
    const { columns, transfer, changes, drop, fresh } = syncFor(w, key)
    const border = ctx.world.border
    const msg = {
      type: 'search',
      id,
      worldKey: key,
      version: bot.registry.version.minecraftVersion,
      minY: bot.game.minY,
      height: bot.game.height,
      columns,
      changes,
      drop,
      fresh,
      start: { x: start.x, y: start.y, z: start.z, floor: start.floor, water: !!start.water, climb: !!start.climb, dig: [], place: [] },
      goal: spec,
      settings: {
        canDig: settings.canDig,
        allowParkour: settings.allowParkour,
        allowLongParkour: settings.allowLongParkour,
        maxDropDown: settings.maxDropDown,
        maxDigTicks: settings.maxDigTicks,
        thinkTimeout: settings.thinkTimeout,
        maxNodes: settings.maxNodes,
        avoidLava: settings.avoidLava
      },
      tools: serialTools(),
      effects: terrain.effects,
      threats: terrain.threats,
      blocks: terrain.blocks,
      border: { centerX: border.centerX, centerZ: border.centerZ, size: border.size() }
    }
    const promise = new Promise((resolve) => {
      w.waiting.set(id, resolve)
      w.busy++
    })
    try {
      w.worker.postMessage(msg, transfer)
    } catch (err) {
      w.waiting.delete(id)
      w.busy--
      w.have.delete(key)
      return { id, cancel () {}, promise: Promise.resolve({ status: 'error', error: err.message, path: [] }) }
    }
    let retry = null
    let cancelled = false
    return {
      id,
      cancel () {
        cancelled = true
        Atomics.store(w.cancel, id % CANCEL_SLOTS, id)
        retry?.cancel()
      },
      promise: promise.then((r) => {
        if (r.status === 'stale') {
          // the worker had dropped this world after a long pause: send all of it and search again
          w.have.delete(key)
          w.pending.delete(key)
          if (cancelled) return { ...r, status: 'cancelled', path: [] }
          retry = search(start, spec)
          return retry.promise
        }
        if (r.status === 'error') {
          // whatever the worker had of this world may be off: send it all again next time
          w.have.delete(key)
          w.pending.delete(key)
          return { ...r, path: [] }
        }
        for (const n of r.path) n.dig = n.dig.map(([x, y, z, s]) => [x, y, z, terrain.trait(s)])
        return r
      })
    }
  }

  return { search }
}

function shutdownWorkers () {
  for (const w of pool.splice(0)) w.worker.terminate()
}

module.exports = { createRemote, shutdownWorkers, POOL_SIZE, pool }
