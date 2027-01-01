'use strict'
// Pathfinder that walks with the engine itself: A* over moves costed in ticks, and a follower that picks
// keys by simulating the player a few ticks ahead, turns like a mouse and breaks blocks tick by tick.
// The API mirrors mineflayer-pathfinder (setGoal, goto, stop, goals, path events).

const { Vec3 } = require('vec3')
const { AStar } = require('./astar')
const { Terrain } = require('./terrain')
const { installDigger, bestTool } = require('./digger')
const { createRemote } = require('./remote')
const { CoarseMap } = require('./coarse')
const { COST } = require('./costs')
const Goals = require('./goals')
const { f32, wrapDegrees } = require('../engine/mth')
const { raycast } = require('../engine/raycast')

const MAX_RETRIES = 3 // steps back for a longer run before a jump is tried anyway
const BACKING_TICKS = 20
const COAST_TICKS = 60 // how long a slide on ice is looked after
const MOUSE_STEP = f32(0.15)
const STUCK_TICKS = 40
const LOOKAHEAD = 8
const SWIM_AHEAD = 64 // water nodes looked ahead for a straight line to swim
const MAX_REPAIRS = 6 // moving-goal patches before a full search again
const CONTINUE_AT = 12 // nodes left on a leg of a long trip when the next leg is planned
const KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']

// full cubes that place with their default state: the client shows them at once, like the game does
const SCAFFOLDING = [
  'dirt', 'cobblestone', 'stone', 'netherrack', 'cobbled_deepslate', 'andesite', 'diorite', 'granite', 'tuff',
  'blackstone', 'end_stone', 'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks',
  'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'bamboo_planks', 'crimson_planks', 'warped_planks',
  'stone_bricks', 'mossy_cobblestone', 'bricks', 'sandstone', 'red_sandstone', 'smooth_stone', 'coarse_dirt',
  'calcite', 'mud_bricks', 'packed_mud', 'terracotta', 'deepslate_bricks', 'polished_andesite',
  'polished_diorite', 'polished_granite', 'nether_bricks', 'smooth_basalt'
]

const pressed = (k) => ({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...k })
const NO_KEYS = pressed({})
const BACK = pressed({ back: true })
const WALK = pressed({ forward: true })
const RUN = pressed({ forward: true, sprint: true })
const WALK_JUMP = pressed({ forward: true, jump: true })
const RUN_JUMP = pressed({ forward: true, sprint: true, jump: true })

const conv = require('mineflayer/lib/conversions')
const toDegrees = (yaw) => conv.toNotchianYaw(yaw)

function installPathfinder (ctx) {
  const { bot, player, world, state } = ctx
  installDigger(ctx)

  const settings = {
    canDig: true,
    allowParkour: true,
    allowLongParkour: false,
    allowSprinting: true,
    maxDropDown: 3,
    maxDigTicks: 400,
    thinkTimeout: 5000,
    tickTimeout: 25,
    maxNodes: 200000,
    allowPlace: true,
    scaffoldingBlocks: SCAFFOLDING.slice(),
    avoidMobs: true,
    avoidPlayers: true,
    avoidLava: true,
    worker: true, // search on a worker thread when the goal can be described to it
    sprintJump: true, // jump while sprinting along long straight stretches
    longDistance: true, // cut far goals into legs along a route over chunks
    segmentLength: 96,
    isScaffold: (item) => !!item && settings.scaffoldingBlocks.includes(item.name) && !!bot.registry.blocksByName[item.name]
  }
  const terrain = new Terrain(world, settings)

  let goal = null
  let dynamic = false
  let search = null
  let path = []
  let index = 0
  let needPlan = false
  let digging = false
  let stuck = { ticks: 0, pos: null }
  let owned = false
  let lastPush = -Infinity // the tick the route last pressed forward
  let backing = 0 // ticks left of a step back before a jump
  let retries = 0
  let guarding = false // sneak is held only to stop a slide

  // ---- keys and looking -------------------------------------------------------------------------

  function keys (k = {}) {
    if (process.env.SPECTRA_PATH_DEBUG) {
      const n = path[index]
      const p = player.pos
      console.log(`[path] ${index}/${path.length} ${n ? n.kind + '@' + n.x + ',' + n.y + ',' + n.z : '-'} pos ${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)} yaw ${player.yRot.toFixed(1)} keys ${KEYS.filter(key => k[key]).join('+')}`)
    }
    owned = true
    if (k.forward) lastPush = tickCount
    for (const key of KEYS) bot.setControlState(key, !!k[key])
  }

  function release () {
    if (!owned) return
    owned = false
    for (const key of KEYS) bot.setControlState(key, false)
  }

  // the keys are released but the player still slides (ice, a sprint cut short): hold sneak when that would end
  // in a fall deeper than a route may drop
  function guardEdge () {
    if (tickCount - lastPush > COAST_TICKS || !player.onGround || player.abilities.flying || bot.vehicle) return
    if (Math.hypot(player.vel.x, player.vel.z) < 0.01 || KEYS.some(key => bot.getControlState(key))) return
    const deepest = player.pos.y - settings.maxDropDown - 0.5
    const falls = simulate({}, bot.entity.yaw, COAST_TICKS, (sim) => {
      if (sim.pos.y < deepest) return true
      return sim.onGround && Math.hypot(sim.vel.x, sim.vel.z) < 0.01 ? false : undefined
    })
    if (!falls) return
    owned = true
    guarding = true
    bot.setControlState('sneak', true)
  }

  // where the mouse will be after a tick of turning toward yaw (game degrees), as controls.turn does it
  function turnStep (from, to) {
    const max = Math.floor((ctx.options.turnSpeed ?? 35) / MOUSE_STEP)
    const steps = Math.max(-max, Math.min(max, Math.round(wrapDegrees(to - from) / MOUSE_STEP)))
    return steps === 0 ? from : f32(from + f32(f32(steps) * MOUSE_STEP))
  }

  function yawTo (x, z) {
    return Math.atan2(-(x - player.pos.x), -(z - player.pos.z))
  }

  // ---- looking ahead with the engine -------------------------------------------------------------

  // one copy of the player reused by every look-ahead, and the answers of canRun kept for the tick
  let simCopy = null
  let runCache = new Map()
  let runCacheTick = -1
  let tickCount = 0

  function simulate (k, yaw, ticks, until) {
    const sim = simCopy ? simCopy.copyFrom(player) : (simCopy = player.clone())
    const target = toDegrees(yaw)
    const input = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...k }
    for (let i = 0; i < ticks; i++) {
      sim.yRot = turnStep(sim.yRot, target)
      sim.tick(input)
      const r = until(sim, i)
      if (r !== undefined) return r ? sim : null
    }
    return null
  }

  function reachedBy (sim, n) {
    const dx = sim.pos.x - (n.x + 0.5)
    const dz = sim.pos.z - (n.z + 0.5)
    const near = n.kind === 'parkour' ? 0.8 : 0.35 // anywhere on the block a jump landed on
    if (Math.abs(dx) > near || Math.abs(dz) > near) return false
    if (n.water) return sim.pos.y >= n.y - 0.3 && sim.pos.y <= n.y + (tightAbove(n) ? 0.25 : 1.0)
    if (n.climb) return sim.pos.y >= n.floor - 0.2 && sim.pos.y < n.floor + 1
    return Math.abs(sim.pos.y - n.floor) < 0.1 && sim.onGround
  }

  function reached (n) { return reachedBy(player, n) }

  // a swim node with no room above the head: the body has to be at the very bottom of it
  function tightAbove (n) {
    const t = terrain.at(n.x, n.y + 2, n.z)
    return !!t && !t.empty && !t.water
  }

  // the run toward n with these keys gets there without falling below it or stalling
  function canRun (k, n, ticks = 30) {
    if (runCacheTick !== tickCount) { runCache = new Map(); runCacheTick = tickCount }
    const key = n.x + ',' + n.y + ',' + n.z + ',' + n.floor + ',' + ticks + ',' + (k.forward ? 1 : 0) + (k.sprint ? 1 : 0) + (k.jump ? 1 : 0)
    let r = runCache.get(key)
    if (r === undefined) {
      r = runUncached(k, n, ticks)
      runCache.set(key, r)
    }
    return r
  }

  function runUncached (k, n, ticks) {
    const yaw = yawTo(n.x + 0.5, n.z + 0.5)
    return !!simulate(k, yaw, ticks, (sim) => {
      if (reachedBy(sim, n)) return true
      if (!n.water && sim.pos.y < Math.min(n.floor, player.pos.y) - 0.6) return false
      if (sim.horizontalCollision && sim.onGround && !k.jump) return false
      return undefined
    })
  }

  // how far from the middle of n a jump comes to rest, or Infinity when it does not land on its floor: `first` is
  // held for `hold` ticks, then `rest` until the landing
  function landing (n, yaw, first, hold, rest) {
    const sim = simCopy ? simCopy.copyFrom(player) : (simCopy = player.clone())
    const target = toDegrees(yaw)
    let landed = false
    for (let i = 0; i < 60; i++) {
      sim.yRot = turnStep(sim.yRot, target)
      const k = landed ? NO_KEYS : (i < hold ? first : rest)
      sim.tick(i > 0 && k.jump ? { ...k, jump: false } : k)
      if (sim.pos.y < n.floor - 0.6 && sim.vel.y <= 0) return Infinity
      if (!sim.onGround || i === 0) {
        if (landed) return Infinity
        continue
      }
      if (Math.abs(sim.pos.y - n.floor) > 0.1) return Infinity
      landed = true
      if (Math.hypot(sim.vel.x, sim.vel.z) < 0.03) break
    }
    return landed ? Math.max(Math.abs(sim.pos.x - n.x - 0.5), Math.abs(sim.pos.z - n.z - 0.5)) : Infinity
  }

  // the keys for this tick of a jump over a gap: the fastest that comes to rest well inside the landing block
  // (anywhere on its floor when the route goes on by walking); null when no choice lands on it
  function jumpKeys (n, yaw, sprintOk, walksOn) {
    const ground = player.onGround
    const runs = ground ? (sprintOk ? [RUN_JUMP, WALK_JUMP] : [WALK_JUMP]) : (player.sprinting ? [RUN, WALK] : [WALK])
    let best = null
    let bestOff = Infinity
    const consider = (now, hold, rest) => {
      const off = landing(n, yaw, now, hold, rest)
      if (off < bestOff) { best = now; bestOff = off }
      return off < (walksOn ? Infinity : 0.4)
    }
    for (const run of runs) {
      if (consider(run, 60, run)) return run
      for (const hold of ground ? [9, 6, 3] : [6, 3, 1]) for (const rest of [NO_KEYS, BACK]) if (consider(run, hold, rest)) return run
    }
    if (!ground) for (const rest of [NO_KEYS, BACK]) if (consider(rest, 60, rest)) return rest
    return best
  }

  // ---- planning ----------------------------------------------------------------------------------

  function currentNode () {
    const p = player.pos
    const x = Math.floor(p.x)
    const z = Math.floor(p.z)
    if (player.isInWater()) {
      const y = Math.floor(p.y + 0.1)
      return { x, y, z, floor: y, water: true, climb: false, dig: [] }
    }
    const feetY = Math.floor(p.y + 0.2)
    const feet = terrain.at(x, Math.floor(p.y), z)
    if (feet?.climbable && !player.onGround) return { x, y: Math.floor(p.y), z, floor: Math.floor(p.y), water: false, climb: true, dig: [] }
    if (player.onGround) return { x, y: feetY, z, floor: p.y, water: false, climb: !!feet?.climbable, dig: [] }
    // in the air: plan from the floor right below, unless still falling far
    for (let y = feetY; y >= feetY - 2; y--) {
      const floor = terrain.floorAt(x, y, z)
      if (floor != null && p.y - floor < 1.5) return { x, y, z, floor, water: false, climb: false, dig: [] }
    }
    return null
  }

  const remote = createRemote(ctx, terrain, settings)
  const coarse = new CoarseMap(terrain)
  let workerFailures = 0
  let remoteResult = null
  let repairs = 0
  let segment = null // the waypoint of the current leg of a long trip
  let continuing = null // a search for the next leg, from the end of the current path

  const workerOn = () => settings.worker !== false && workerFailures < 3

  // far goals are reached leg by leg: the chunk route picks a waypoint about segmentLength blocks ahead
  function legGoal (start) {
    segment = null
    const gx = goal?.x
    const gz = goal?.z
    if (!settings.longDistance || !Number.isFinite(gx) || !Number.isFinite(gz) || goal.constructor === Goals.GoalY) return goal
    if (Math.hypot(gx + 0.5 - start.x, gz + 0.5 - start.z) <= settings.segmentLength) return goal
    coarse.clear()
    const route = coarse.route(start.x, Math.floor(start.floor ?? start.y), start.z, gx, gz)
    let wp = null
    // the furthest point of the route still in loaded chunks and within a leg's length
    for (const p of route.slice(1)) {
      if (Math.hypot(p.x - start.x, p.z - start.z) > settings.segmentLength) break
      if (terrain.at(p.x, p.y, p.z) == null) break
      wp = p
    }
    wp ??= route[1] ?? { x: gx, z: gz }
    segment = { x: wp.x, z: wp.z, route }
    return new Goals.GoalNearXZ(wp.x, wp.z, 4)
  }

  function startSearch (start, target) {
    const spec = workerOn() ? Goals.toSpec(target) : null
    if (spec) {
      const job = remote.search(start, spec)
      job.promise.then((r) => { if (search?.job === job) remoteResult = r })
      return { job }
    }
    return new AStar(start, target, terrain, settings)
  }

  function plan () {
    const start = currentNode()
    if (!start) return false
    needPlan = false
    repairs = 0
    dropContinuation()
    settings.ignoreEntity = goal?.entity ?? null
    terrain.prepare(bot)
    terrain.traits.length = 0
    search = startSearch(start, legGoal(start))
    return true
  }

  function dropSearch () {
    search?.job?.cancel()
    search = null
    remoteResult = null
    dropContinuation()
  }

  function dropContinuation () {
    continuing?.job?.cancel()
    continuing = null
  }

  // the next leg of a long trip is searched while the current one is still being walked
  function maybeContinue () {
    if (!segment || search || continuing || path.length - index > CONTINUE_AT || !workerOn()) return
    const end = path[path.length - 1]
    if (!end || goal.isEnd(end)) return
    const from = { x: end.x, y: end.y, z: end.z, floor: end.floor, water: end.water, climb: end.climb, dig: [], place: [] }
    const target = legGoal(from)
    const spec = Goals.toSpec(target)
    if (!spec) return
    const job = remote.search(from, spec)
    continuing = { job }
    job.promise.then((r) => {
      if (continuing?.job !== job) return
      continuing = null
      if (!r.path?.length || path[path.length - 1] !== end || r.status === 'cancelled' || r.status === 'error') return
      path = path.concat(r.path)
      bot.emit('path_update', { ...r, path: path.slice(index) })
    })
  }

  // a moving goal (following someone): cut the route where it now ends, or add a few steps to its end,
  // instead of searching again from scratch
  function repair () {
    if (!dynamic || !path.length || search || repairs >= MAX_REPAIRS) return false
    for (let i = index; i < path.length; i++) {
      if (!goal.isEnd(path[i])) continue
      path = path.slice(0, i + 1)
      repairs++
      bot.emit('path_update', { status: 'success', path: path.slice(index), repaired: true })
      return true
    }
    const last = path[path.length - 1]
    if (goal.heuristic(last) > COST.walk * 8) return false
    const from = { x: last.x, y: last.y, z: last.z, floor: last.floor, water: last.water, climb: last.climb, dig: [], place: [] }
    const ext = new AStar(from, goal, terrain, { ...settings, tickTimeout: 4, thinkTimeout: 4, maxNodes: 3000 }).compute()
    if (ext.status !== 'success') return false
    path = path.concat(ext.path)
    repairs++
    bot.emit('path_update', { ...ext, path: path.slice(index), repaired: true })
    return true
  }

  function adopt (result) {
    path = result.path
    index = 0
    aimed = -1
    backing = retries = 0
    stuck = { ticks: 0, pos: null }
    bot.emit('path_update', result)
    if (result.status === 'noPath' && !path.length) bot.emit('path_reset', 'no_path')
  }

  function reset (reason) {
    if (using) ctx.cancelUse()
    path = []
    index = 0
    dropSearch()
    needPlan = true
    bot.emit('path_reset', reason)
  }

  // ---- following ---------------------------------------------------------------------------------

  const flat = (n) => n.kind === 'walk' && !n.dig.length && !n.water && !n.climb
  const dist2 = (ax, az, bx, bz) => (ax - bx) ** 2 + (az - bz) ** 2

  function advance () {
    for (let i = Math.min(path.length - 1, index + LOOKAHEAD); i >= index; i--) {
      if (reached(path[i]) && !path.slice(index, i + 1).some(n => pendingDig(n).length || pendingPlace(n).length || doorClosed(n))) {
        index = i + 1
        backing = retries = 0
        break
      }
    }
    // swimming: the nearest of the next water nodes is where we are on the route
    const p = player.pos
    if (player.isInWater() && index < path.length && path[index].water) {
      let best = index
      let bestD = Infinity
      for (let i = index; i < path.length && i <= index + SWIM_AHEAD; i++) {
        const n = path[i]
        if (!n.water) break
        const d = (p.x - n.x - 0.5) ** 2 + (p.y - n.y - 0.3) ** 2 + (p.z - n.z - 0.5) ** 2
        if (d < bestD) { bestD = d; best = i }
      }
      index = best
      if (index + 1 < path.length && path[index + 1].water && reached(path[index])) index++
    }
    // cutting corners on level ground: the nearest of the next nodes is where we are on the route
    if (player.onGround && index < path.length && flat(path[index])) {
      let best = index
      let bestD = Infinity
      for (let i = index; i < path.length && i <= index + LOOKAHEAD; i++) {
        const n = path[i]
        if (!flat(n) || Math.abs(p.y - n.floor) > 0.6) break
        const d = dist2(p.x, p.z, n.x + 0.5, n.z + 0.5)
        if (d < bestD) { bestD = d; best = i }
      }
      index = best
    }
    // a node is behind us once the next one is closer than it is
    while (index + 1 < path.length && player.onGround) {
      const a = path[index]
      const b = path[index + 1]
      if (!flat(a) || !flat(b) || Math.abs(a.floor - b.floor) > 0.6 || Math.abs(p.y - a.floor) > 0.6) break
      if (dist2(p.x, p.z, b.x + 0.5, b.z + 0.5) >= dist2(a.x + 0.5, a.z + 0.5, b.x + 0.5, b.z + 0.5)) break
      index++
    }
  }

  function pendingDig (n) {
    return n.dig.filter(([x, y, z]) => {
      const b = bot.blockAt(new Vec3(x, y, z))
      return b && b.boundingBox !== 'empty' && b.name !== 'air'
    })
  }

  function pendingPlace (n) {
    if (!n.place.length) return n.place
    return n.place.filter(([x, y, z]) => ctx.isReplaceable(x, y, z))
  }

  function doorClosed (n) {
    if (!n.door) return false
    const [x, y, z] = n.door
    const t = terrain.at(x, y, z)
    if (!t || !t.door || doorOpenedAt(n)) return false
    return !terrain.passes(t.stateId, doorAxis(n))
  }

  function doorAxis (n) {
    const from = path[path.indexOf(n) - 1] ?? currentNode()
    return from && from.x !== n.x ? 'x' : 'z'
  }

  // ---- building and doors ------------------------------------------------------------------------

  let using = false
  const opened = new Map()
  const doorOpenedAt = (n) => (opened.get(n.door.join(',')) ?? -Infinity) > tickCount - 10

  function scaffoldState () {
    const item = bot.heldItem
    return settings.isScaffold(item) ? bot.registry.blocksByName[item.name].defaultState : null
  }

  // building blocks must be in the hotbar before a pillar or bridge starts
  let fetching = false
  function scaffoldReady () {
    const slots = bot.inventory.slots
    for (let i = 36; i < 45; i++) if (settings.isScaffold(slots[i])) return true
    if (!fetching && ctx.toHotbar) {
      fetching = true
      ctx.toHotbar(settings.isScaffold).catch(() => -1).then((slot) => {
        fetching = false
        if (slot < 0) reset('no_blocks')
      })
    }
    return false
  }

  function use (options) {
    using = true
    ctx.useOn(options).then(() => { using = false }, (err) => {
      using = false
      if (goal && err.message !== 'use cancelled') reset('place_failed')
    })
  }

  // jump, and at the top of the jump place a block on the one we stood on
  function pillarStep (n, pending) {
    if (!pending.length) return keys({})
    const [tx, ty, tz, ax, ay, az, face] = pending[0]
    if (!using) {
      use({
        against: { x: ax, y: ay, z: az },
        face,
        item: settings.isScaffold,
        place: true,
        target: { x: tx, y: ty, z: tz },
        predict: scaffoldState,
        // straight down at the block under us, without moving the yaw
        point: () => {
          const r = player.yRot * Math.PI / 180
          const x = Math.min(ax + 0.85, Math.max(ax + 0.15, player.pos.x - Math.sin(r) * 0.01))
          const z = Math.min(az + 0.85, Math.max(az + 0.15, player.pos.z + Math.cos(r) * 0.01))
          return { x, y: ay + 1, z }
        },
        ready: () => !player.onGround && player.pos.y >= ty + 1 && state.last.y >= ty + 1,
        timeout: 80
      })
    }
    // a held jump key waits out noJumpDelay on the ground; letting go for a tick jumps right away
    if (player.onGround && player.noJumpDelay > 0) return keys({})
    return keys({ jump: player.xRot > 60 })
  }

  // sneak backwards to the edge and click the side of the floor block facing the gap
  function bridgeStep (n, pending) {
    const spec = pending[0] ?? n.place[0]
    const dx = Math.sign(n.x - spec[3])
    const dz = Math.sign(n.z - spec[5])
    const back = Math.atan2(dx, dz)
    const aligned = Math.abs(wrapDegrees(player.yRot - toDegrees(back))) < 35
    if (!pending.length) {
      // the block is there: keep backing onto it
      if (!using) bot.look(back, bot.entity.pitch).catch(() => {})
      return keys({ back: aligned, sneak: true })
    }
    const [tx, ty, tz, ax, ay, az, face] = pending[0]
    const p = player.pos
    const past = dx > 0 ? p.x - (ax + 1) : dx < 0 ? ax - p.x : dz > 0 ? p.z - (az + 1) : az - p.z
    // the face only comes into view once the eyes hang over the edge; until then look back and down
    if (!using && past > 0.05) {
      use({ against: { x: ax, y: ay, z: az }, face, item: settings.isScaffold, place: true, target: { x: tx, y: ty, z: tz }, predict: scaffoldState, timeout: 120 })
    } else if (!using) {
      bot.look(back, -1.35).catch(() => {})
    }
    return keys({ back: aligned && past < 0.25, sneak: true })
  }

  // a closed door or gate across the way: stop and click it open
  function doorStep (n) {
    const [x, y, z] = n.door
    if (!using) {
      const t = terrain.at(x, y, z)
      const axis = doorAxis(n)
      const from = path[index - 1] ?? currentNode()
      const sx = axis === 'x' ? Math.sign(x - (from?.x ?? Math.floor(player.pos.x))) : 0
      const sz = axis === 'z' ? Math.sign(z - (from?.z ?? Math.floor(player.pos.z))) : 0
      const face = sx > 0 ? 4 : sx < 0 ? 5 : sz > 0 ? 2 : 3
      // aim at the near side of the panel (or the gate bar) at chest height
      const box = world.info(t.stateId).shapes[0] ?? [0, 0, 0, 1, 1, 1]
      const point = {
        x: sx > 0 ? x + box[0] : sx < 0 ? x + box[3] : x + (box[0] + box[3]) / 2,
        y: y + Math.min(0.8, (box[1] + box[4]) / 2),
        z: sz > 0 ? z + box[2] : sz < 0 ? z + box[5] : z + (box[2] + box[5]) / 2
      }
      use({
        against: { x, y, z },
        face,
        point,
        timeout: 60,
        after: () => {
          opened.set(n.door.join(','), tickCount)
          const toggled = terrain.toggled(t)
          if (toggled == null) return
          ctx.expectBlock({ x, y, z })
          bot.world.setBlockStateId(new Vec3(x, y, z), toggled)
          const upper = terrain.at(x, y + 1, z)
          if (t.door === 'door' && upper?.door) {
            const up = terrain.toggled(upper)
            ctx.expectBlock({ x, y: y + 1, z })
            if (up != null) bot.world.setBlockStateId(new Vec3(x, y + 1, z), up)
          }
        }
      })
    }
    return keys({})
  }

  // nothing solid between the middle of the body and the middle of the water node
  function clearSwim (m) {
    const from = { x: player.pos.x, y: player.pos.y + 0.5, z: player.pos.z }
    const to = { x: m.x + 0.5, y: m.y + 0.5, z: m.z + 0.5 }
    const d = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z }
    const len = Math.hypot(d.x, d.y, d.z)
    if (len < 1e-6) return true
    const hit = raycast(world, from, { x: d.x / len, y: d.y / len, z: d.z / len }, len)
    return !hit || hit.distance >= len - 0.05
  }

  let cutting = -1000
  // Swimming: head for the furthest water node in a clear straight line, hold the feet at the height of the
  // route (dropping early when it goes down, to the bottom of the node under a low ceiling), and swim fast
  // (sprinting under water, steered by the pitch) on a long straight stretch.
  function swimStep (n) {
    let aim = index
    for (let i = index + 1; i < path.length && i <= index + SWIM_AHEAD; i++) {
      if (!path[i].water || !clearSwim(path[i])) break
      aim = i
    }
    const target = path[aim]
    // heading straight for a node further on cuts the corner the route makes; that is not straying off it
    cutting = aim > index ? tickCount : cutting
    let low = n.y
    for (let i = index; i <= Math.min(path.length - 1, index + 2); i++) if (path[i].water) low = Math.min(low, path[i].y)
    const tight = tightAbove(n) || (path[index + 1]?.water && tightAbove(path[index + 1]))
    // a long stretch over deep water is faster a block under the surface, swimming (sprinting) there
    const deepAt = (m) => !!terrain.at(m.x, m.y - 1, m.z)?.water
    const dive = settings.allowSprinting && aim - index >= 4 && deepAt(n) && deepAt(target)
    const want = (dive ? low - 1 : low) + (tight ? 0.05 : 0.15)
    const p = player.pos
    const dx = target.x + 0.5 - p.x
    const dz = target.z + 0.5 - p.z
    const flat = Math.hypot(dx, dz)
    const yaw = Math.atan2(-dx, -dz)
    const surface = !dive && !terrain.at(n.x, n.y + 1, n.z)?.water && low === n.y
    const straight = aim - index >= 3 && player.wasEyeInWater && !surface
    // pitch only steers while swimming fast; otherwise it stays where it was
    const pitch = straight ? Math.atan2(want + 0.3 - p.y, Math.max(flat, 0.5)) : bot.entity.pitch
    bot.look(yaw, pitch).catch(() => {})
    const off = Math.abs(wrapDegrees(toDegrees(yaw) - player.yRot))
    const forward = flat > 0.2 && off < 100
    if (straight && off < 30) return keys({ forward, sprint: settings.allowSprinting })
    if (surface && !tight) return keys({ forward, jump: true })
    return keys({ forward, jump: p.y < want - 0.05, sneak: p.y > want + 0.3 })
  }

  // the furthest walk node straight ahead that a sprint reaches without detours; kept while it still works
  let aimed = -1
  function aimIndex (sprint) {
    if (aimed > index && aimed < path.length && aimed <= index + LOOKAHEAD && canRun({ forward: true, sprint }, path[aimed], 40)) return aimed
    aimed = pickAim(sprint)
    return aimed
  }

  function pickAim (sprint) {
    let target = index
    const first = path[index]
    if (first.kind !== 'walk' || first.dig.length || first.water || first.climb) return target
    for (let i = index + 1; i < path.length && i <= index + LOOKAHEAD; i++) {
      const n = path[i]
      if (n.kind !== 'walk' || n.dig.length || n.water || n.climb || Math.abs(n.floor - first.floor) > 0.6) break
      if (!canRun({ forward: true, sprint }, n, 40)) break
      target = i
    }
    return target
  }

  function moveToward (n, i) {
    const yaw = yawTo(n.x + 0.5, n.z + 0.5)
    // close to the landing of a jump the view stays put: turning around in the air would not slow the flight
    const aimYaw = n.kind === 'parkour' && !player.onGround && Math.hypot(n.x + 0.5 - player.pos.x, n.z + 0.5 - player.pos.z) < 1
      ? conv.fromNotchianYaw(player.yRot)
      : yaw
    // only the yaw follows the route; the pitch stays where the player left it
    bot.look(aimYaw, bot.entity.pitch).catch(() => {})
    const off = Math.abs(wrapDegrees(toDegrees(aimYaw) - player.yRot))
    const facing = off < 90
    const sprintOk = settings.allowSprinting && off < 30 && !player.isInWater()
    const dxz = Math.hypot(n.x + 0.5 - player.pos.x, n.z + 0.5 - player.pos.z)

    if (n.water && player.isInWater()) return swimStep(n)
    if (n.water || player.isInWater()) {
      const rise = n.y >= Math.floor(player.pos.y) || n.kind === 'jump'
      // holding sneak sinks four times faster than drifting down; on the bank it would keep us from the edge
      const sink = n.water && player.isInWater() && n.y < Math.floor(player.pos.y)
      return keys({ forward: dxz > 0.2, jump: rise && !sink, sneak: sink })
    }

    if (n.climb && n.kind === 'climb') {
      if (n.floor > player.pos.y + 0.1) return keys({ jump: true, forward: dxz > 0.25 })
      return keys({ forward: dxz > 0.25 })
    }

    if (n.kind === 'climb' || (n.kind === 'jump' && path[i - 1]?.climb)) {
      return keys({ forward: true, jump: true })
    }

    if (n.kind === 'parkour') {
      const sprint = settings.allowSprinting && !player.isInWater() && (off < 30 || !player.onGround)
      const k = jumpKeys(n, aimYaw, sprint, !!path[i + 1] && flat(path[i + 1]))
      if (k) { backing = 0; return keys(k) }
      if (player.onGround && (backing > 0 || !simulate(sprint ? RUN : WALK, aimYaw, 1, (sim) => sim.onGround))) {
        // the floor ends and no jump from here lands: step back for a longer run, still facing the landing
        if (backing === 0 && retries++ < MAX_RETRIES) backing = BACKING_TICKS
        if (backing > 0) {
          backing--
          const from = path[i - 1]
          const past = from ? (from.x + 0.5 - player.pos.x) * (n.x - from.x) + (from.z + 0.5 - player.pos.z) * (n.z - from.z) : 0
          if (past > 0.3) backing = 0
          return keys({ back: true, sneak: true })
        }
      }
    }

    if (n.kind === 'jump' || n.kind === 'parkour') {
      const sprint = sprintOk && (n.kind === 'parkour' || dxz > 1.5)
      const jumpNow = player.onGround && canRun({ forward: true, sprint, jump: true }, n, 25)
      if (jumpNow) return keys({ forward: true, sprint, jump: true })
      // about to run out of floor before the jump would work: jump anyway
      const next = simulate({ forward: true, sprint }, yaw, 1, (sim) => sim.onGround)
      if (n.kind === 'parkour' && !next && player.onGround) return keys({ forward: true, sprint, jump: true })
      const blocked = player.horizontalCollision && player.onGround
      return keys({ forward: facing || dxz < 0.5, sprint, jump: blocked })
    }

    if (n.kind === 'dig-down') return keys({ forward: dxz > 0.3 && facing })

    // walk / drop; on a long clear stretch sprint-jump like players do (about 15% faster), when the engine
    // says the jumps land on the way and still reach the node
    const sprint = sprintOk && dxz > 0.8 && canRun({ forward: true, sprint: true }, n, 30)
    const hop = sprint && settings.sprintJump && player.onGround && dxz > 4 && n.kind === 'walk' &&
      Math.abs(n.floor - player.pos.y) < 0.6 && canRun({ forward: true, sprint: true, jump: true }, n, 40)
    return keys({ forward: facing || dxz < 0.3, sprint, jump: hop })
  }

  function follow () {
    advance()
    if (index >= path.length) {
      path = []
      const here = currentNode()
      if (here && goal.isEnd(here)) return arrive()
      needPlan = true
      return
    }

    const n = path[index]
    const dig = pendingDig(n)
    // hands busy eating or with the inventory open: wait before digging or building
    if ((ctx.eating || ctx.inventoryOpen?.()) && (dig.length || n.place.length || n.door)) return release()
    if (n.place.length && pendingPlace(n).length && !scaffoldReady()) return release()
    if (dig.length) {
      if (Math.hypot(player.vel.x, player.vel.z) > 0.03 || (!player.onGround && !n.climb && !player.isInWater())) return release()
      release()
      const [x, y, z] = dig[0]
      const block = bot.blockAt(new Vec3(x, y, z))
      digging = true
      ctx.dig(block).catch(() => reset('dig_failed')).then(() => { digging = false })
      return
    }

    if (n.kind === 'pillar') pillarStep(n, pendingPlace(n))
    else if (n.kind === 'bridge') bridgeStep(n, pendingPlace(n))
    else if (n.door && doorClosed(n)) doorStep(n)
    else {
      const aim = n.kind === 'walk' ? aimIndex(settings.allowSprinting) : index
      moveToward(path[aim], aim)
    }

    // not moving for a while, or pushed far off the route: plan again from here
    const p = player.pos
    if (!stuck.pos || Math.hypot(p.x - stuck.pos.x, p.y - stuck.pos.y, p.z - stuck.pos.z) > 0.15) {
      stuck = { ticks: 0, pos: { x: p.x, y: p.y, z: p.z } }
    } else if (++stuck.ticks > STUCK_TICKS + (using ? 60 : 0)) return reset('stuck')
    const target = path[index]
    // a jump starts as far from its landing as the gap is wide: dropping the route there would cost the run-up
    const away = tickCount - cutting < 3 ? 12 : 4 + (target.gap ?? 0)
    if (Math.hypot(target.x + 0.5 - p.x, target.floor - p.y, target.z + 0.5 - p.z) > away) reset('off_path')
  }

  function arrive () {
    release()
    if (dynamic) return
    const reachedGoal = goal
    goal = null
    bot.emit('goal_reached', reachedGoal)
  }

  function tick () {
    tickCount++
    if (guarding) { guarding = false; owned = true; release() }
    if (!goal || !bot.entity) return
    if (!goal.isValid()) return pf.stop()
    if (goal.hasChanged() && !repair()) needPlan = true
    if (digging || ctx.isDigging()) return

    if (needPlan && !search) {
      if (!path.length) release()
      plan()
    }
    if (search) {
      let result
      if (search.job) {
        if (!remoteResult) {
          if (!path.length) release()
          else follow()
          return
        }
        result = remoteResult
        if (result.status !== 'error') workerFailures = 0
        remoteResult = null
        search = null
        if (result.status === 'cancelled') return
        if (result.status === 'error') {
          // a broken worker: search on this thread from now on if it keeps failing
          workerFailures++
          if (process.env.SPECTRA_PATH_DEBUG) console.log('[path] worker error', result.error)
          needPlan = true
          return
        }
      } else {
        result = search.compute()
        if (result.status === 'partial') {
          if (!path.length) release()
          else follow()
          return
        }
        search = null
      }
      const wanted = goal
      adopt(result)
      if (goal !== wanted) return // a path_update listener stopped or changed the goal
    }
    maybeContinue()

    if (!path.length) {
      const here = currentNode()
      if (here && goal.isEnd(here)) return arrive()
      if (!needPlan) needPlan = true
      return release()
    }
    follow()
  }

  bot.on('physicsTick', () => {
    try {
      tick()
      if (bot.entity) guardEdge()
    } catch (err) { reset('error'); bot.emit('error', err) }
  })

  // blocks changing on the planned route make it stale
  bot.on('blockUpdate', (oldBlock, newBlock) => {
    if (!path.length || !newBlock || oldBlock?.type === newBlock.type) return
    const p = newBlock.position
    // blocks we are digging, placing or opening ourselves are expected to change
    if (expected.has(p.x + ',' + p.y + ',' + p.z)) return
    for (const n of path) {
      if (n.dig.some(([x, y, z]) => x === p.x && y === p.y && z === p.z)) return
      if (n.place.some(([x, y, z]) => x === p.x && y === p.y && z === p.z)) return
      if (n.door && n.door[0] === p.x && n.door[2] === p.z && (p.y === n.door[1] || p.y === n.door[1] + 1)) return
    }
    for (let i = index; i < path.length && i < index + 20; i++) {
      const n = path[i]
      if (p.x === n.x && p.z === n.z && p.y >= Math.floor(n.floor) - 1 && p.y <= Math.floor(n.floor) + 2) return reset('block_updated')
    }
  })

  const expected = new Map()
  ctx.expectBlock = (pos) => {
    expected.set(pos.x + ',' + pos.y + ',' + pos.z, tickCount)
    if (expected.size > 64) for (const [k, t] of expected) if (t < tickCount - 100) expected.delete(k)
  }

  bot.on('death', () => pf.stop())

  const pf = {
    settings,
    goals: require('./goals'),

    setGoal (newGoal, isDynamic = false) {
      goal = newGoal
      dynamic = isDynamic
      path = []
      index = 0
      dropSearch()
      segment = null
      needPlan = !!newGoal
      if (!newGoal) {
        if (ctx.isDigging()) ctx.stopDigging()
        if (using) ctx.cancelUse()
        release()
      }
      bot.emit('goal_updated', newGoal, isDynamic)
    },

    goto (newGoal) {
      return new Promise((resolve, reject) => {
        const cleanup = () => {
          bot.removeListener('goal_reached', onReached)
          bot.removeListener('path_update', onUpdate)
          bot.removeListener('path_stop', onStop)
          bot.removeListener('goal_updated', onChanged)
          bot.removeListener('end', onEnd)
        }
        const onReached = (g) => { if (g === newGoal) { cleanup(); resolve() } }
        const onUpdate = (r) => {
          if (r.status === 'noPath' && r.path.length === 0) { cleanup(); pf.setGoal(null); reject(new Error('No path to the goal')) }
          if (r.status === 'timeout' && r.path.length === 0) { cleanup(); pf.setGoal(null); reject(new Error('Took to long to decide path to goal')) }
        }
        const onStop = () => { cleanup(); reject(new Error('Path was stopped before it could be completed')) }
        const onChanged = (g) => { if (g && g !== newGoal) { cleanup(); reject(new Error('The goal was changed before it could be reached')) } }
        const onEnd = () => { cleanup(); reject(new Error('Bot disconnected')) }
        bot.on('goal_reached', onReached)
        bot.on('path_update', onUpdate)
        bot.on('path_stop', onStop)
        bot.on('end', onEnd)
        pf.setGoal(newGoal, false)
        bot.on('goal_updated', onChanged)
      })
    },

    stop () {
      if (!goal) return
      pf.setGoal(null)
      bot.emit('path_stop')
    },

    // a full search right now, without moving (for checks and tests)
    getPathTo (target, startNode = currentNode()) {
      if (!startNode) return { status: 'noPath', path: [] }
      terrain.prepare(bot)
      const s = new AStar(startNode, target, terrain, { ...settings, tickTimeout: settings.thinkTimeout })
      return s.compute()
    },

    setMovements (movements) {
      for (const key of ['canDig', 'allowParkour', 'allowSprinting', 'maxDropDown', 'allowPlace', 'allowLongParkour', 'scaffoldingBlocks', 'worker', 'longDistance', 'segmentLength', 'avoidMobs', 'avoidPlayers', 'avoidLava', 'sprintJump']) {
        if (movements && key in movements) settings[key] = movements[key]
      }
    },

    bestHarvestTool: (block) => bestTool(bot, block),
    isMoving: () => path.length > 0 && index < path.length,
    isMining: () => digging || ctx.isDigging(),
    isBuilding: () => using,
    isThinking: () => !!search,
    get goal () { return goal },
    get path () { return path.slice(index) }
  }

  bot.spectra.pathfinder = pf
  // dig a block; with { collect: true } also pick up what it drops
  bot.spectra.dig = async (block, options = {}) => {
    const position = block.position.clone()
    await ctx.dig(block)
    if (!options.collect || !ctx.dropsOf) return
    const drops = await ctx.dropsOf(position)
    if (drops.length) await ctx.collect({ items: drops, timeout: options.timeout ?? 10000 })
  }
  if (!bot.pathfinder) bot.pathfinder = pf
  state.pathfinder = pf
}

module.exports = { installPathfinder, goals: require('./goals') }
