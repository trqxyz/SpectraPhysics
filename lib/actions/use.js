'use strict'
// Right click on a block the way Minecraft#startUseItem does it: the crosshair must really be on the clicked
// face (the rotation is turned there like a mouse first), use_item_on carries the exact hit point, the hand
// swings after it, and the next use waits for rightClickDelay (4 ticks). The client predicts the result
// (a placed block, water from a bucket) so the movement that follows sees it in the same tick.
//
// The checks this answers to: the ray from the eyes hits the face (RotationPlace), the eyes are on the
// outer side of the face (PositionPlace), the cursor lies on the block (FabricatedPlace), the block is in
// reach (FarPlace), the clicked block is solid (AirLiquidPlace), one click per tick (MultiPlace) and no
// large turn on the click tick (DuplicateRotPlace).

const { Vec3 } = require('vec3')
const { raycast, lookVector, FACE_NORMALS } = require('../engine/raycast')
const { wrapDegrees } = require('../engine/mth')

const RIGHT_CLICK_DELAY = 4
const EMPTY_HAND = Symbol('empty hand')
const MAX_TURN_ON_CLICK = 2 // degrees of yaw change allowed on the tick of the click
const REPLACEABLE = /^(air|cave_air|void_air|short_grass|grass|tall_grass|fern|large_fern|dead_bush|snow|water|seagrass|tall_seagrass|vine|glow_lichen|fire|soul_fire|light|structure_void)$/

function installUse (ctx) {
  const { bot, client, player, V, state, world } = ctx
  const hasSequence = V.protocol >= 759
  const hasBorderHit = V.protocol >= 768
  let delay = 0
  let job = null
  let usedThisTick = false

  state.sequence = state.sequence ?? 0
  ctx.nextSequence = () => ++state.sequence

  ctx.reach = () => {
    const attr = player.env.attribute?.('block_interaction_range', null)
    if (attr != null) return attr
    return bot.game?.gameMode === 'creative' ? 5 : 4.5
  }

  ctx.eye = () => ({ x: player.pos.x, y: player.pos.y + player.eyeHeight(), z: player.pos.z })

  // what the crosshair is on right now
  ctx.crosshair = (range = ctx.reach()) => raycast(world, ctx.eye(), lookVector(player.yRot, player.xRot, player.V.trig), range)

  ctx.isReplaceable = (x, y, z) => {
    const s = world.stateAt(x, y, z)
    if (s == null) return false
    return REPLACEABLE.test(world.info(s).name)
  }

  // the player's box (now and as the server last saw it) would be inside the block
  function overlapsPlayer (x, y, z) {
    const boxes = [player.bb(), player.bbAt(state.last.x, state.last.y, state.last.z)]
    return boxes.some(b => b.intersects(x, y, z, x + 1, y + 1, z + 1))
  }

  // the eyes are outside the clicked face's plane, as PositionPlace wants
  function seesFace (eye, against, face) {
    const n = FACE_NORMALS[face]
    const margin = 0.02
    if (n[0] > 0) return eye.x > against.x + 1 + margin
    if (n[0] < 0) return eye.x < against.x - margin
    if (n[1] > 0) return eye.y > against.y + 1 + margin
    if (n[1] < 0) return eye.y < against.y - margin
    if (n[2] > 0) return eye.z > against.z + 1 + margin
    return eye.z < against.z - margin
  }

  function findHotbar (match) {
    if (match === EMPTY_HAND) {
      for (let i = 0; i < 9; i++) if (!bot.inventory.slots[36 + ((state.selectedSlot + i) % 9)]) return (state.selectedSlot + i) % 9
      return -1
    }
    if (!match) return state.selectedSlot
    const slots = bot.inventory.slots
    const held = slots[36 + state.selectedSlot]
    if (held && match(held)) return state.selectedSlot
    for (let i = 0; i < 9; i++) if (slots[36 + i] && match(slots[36 + i])) return i
    return -1
  }

  function done (err, value) {
    const j = job
    job = null
    if (!j) return
    if (err) j.reject(err)
    else j.resolve(value)
  }

  function aim (j) {
    const eye = ctx.eye()
    const p = typeof j.point === 'function' ? j.point() : j.point
    const dx = p.x - eye.x
    const dy = p.y - eye.y
    const dz = p.z - eye.z
    const yaw = Math.atan2(-dx, -dz)
    const pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz))
    bot.entity.yaw = yaw
    bot.entity.pitch = pitch
  }

  function step () {
    const j = job
    if (++j.ticks > j.timeout) return done(new Error(`use timed out (${j.waiting ?? 'no click'})`))
    if (j.cancelled) return done(new Error('use cancelled'))
    const { against, face, target } = j
    const againstState = world.stateAt(against.x, against.y, against.z)
    if (againstState == null) return done(new Error('chunk not loaded'))
    const againstInfo = world.info(againstState)
    if (againstInfo.isAir || (againstInfo.fluid && !againstInfo.shapes.length)) return done(new Error(`nothing to click at ${against.x},${against.y},${against.z}`))
    if (target && j.place && !ctx.isReplaceable(target.x, target.y, target.z)) return done(null, 'occupied')

    // the item goes to the hand first; the slot change is sent at the start of the next tick
    const slot = findHotbar(j.item)
    if (slot < 0) return done(new Error('no matching item in the hotbar'))
    if (slot !== state.selectedSlot) bot.setQuickBarSlot(slot)
    aim(j)
    if (state.carriedSlot !== state.selectedSlot) return
    if (delay > 0 || usedThisTick) return
    if (j.ready && !j.ready()) return

    const eye = ctx.eye()
    const lastEye = { x: state.last.x, y: state.last.y + player.eyeHeight(), z: state.last.z }
    if (!seesFace(eye, against, face) || !seesFace(lastEye, against, face)) { j.waiting = 'the face is not visible from here'; return }
    if (target && j.place && overlapsPlayer(target.x, target.y, target.z)) { j.waiting = 'the player is in the way'; return }
    const hit = ctx.crosshair()
    if (!hit || hit.x !== against.x || hit.y !== against.y || hit.z !== against.z || hit.face !== face) { j.waiting = 'the crosshair is not on the face'; return }
    if (Math.abs(wrapDegrees(player.yRot - state.last.yRot)) > MAX_TURN_ON_CLICK) { j.waiting = 'still turning'; return }
    // a bucket's own use is traced by anticheats from the rotation of the last movement packet: click only
    // once the mouse has stopped, so that rotation is this one
    if (j.useItem && (player.yRot !== state.last.yRot || player.xRot !== state.last.xRot)) { j.waiting = 'still turning'; return }

    const cursor = {
      x: Math.min(1, Math.max(0, hit.point.x - against.x)),
      y: Math.min(1, Math.max(0, hit.point.y - against.y)),
      z: Math.min(1, Math.max(0, hit.point.z - against.z))
    }
    const packet = {
      location: new Vec3(against.x, against.y, against.z),
      direction: face,
      hand: 0,
      cursorX: cursor.x,
      cursorY: cursor.y,
      cursorZ: cursor.z,
      insideBlock: false
    }
    if (hasBorderHit) packet.worldBorderHit = false
    if (hasSequence) packet.sequence = ctx.nextSequence()
    client.write('block_place', packet)
    let sequence = packet.sequence ?? null
    if (j.useItem) {
      // the item's own use (buckets): the block click passed, so the game also sends use_item
      const use = { hand: 0, rotation: { x: player.yRot, y: player.xRot } }
      if (hasSequence) sequence = use.sequence = ctx.nextSequence()
      client.write('use_item', use)
    }
    // an empty hand on a plain block does nothing: no swing
    if (j.item !== EMPTY_HAND) client.write('arm_animation', { hand: 0 })
    usedThisTick = true
    delay = RIGHT_CLICK_DELAY
    const shown = typeof j.predict === 'function' ? j.predict() : j.predict
    if (shown != null && target) predict(target, shown, sequence)
    if (j.after) j.after(hit)
    done(null, 'used')
  }

  // the block the client shows right away; the server's block update replaces it either way
  // BlockStatePredictionHandler: while the server has not acknowledged the sequence of a click, its block
  // updates for the predicted position are kept aside (the answer to the click itself can describe the
  // block before the bucket's use reached it); on the acknowledgement the last state the server sent wins.
  const predicted = new Map()
  let restoring = false
  const setState = (key, stateId) => {
    const [x, y, z] = key.split(',').map(Number)
    restoring = true
    try { bot.world.setBlockStateId(new Vec3(x, y, z), stateId) } catch (e) {} finally { restoring = false }
  }
  function predict (pos, stateId, sequence) {
    const key = `${pos.x},${pos.y},${pos.z}`
    const old = predicted.get(key)
    const before = world.stateAt(pos.x, pos.y, pos.z)
    if (sequence != null) predicted.set(key, { stateId, sequence, server: old ? old.server : before, tick: 0 })
    ctx.expectBlock?.(pos)
    setState(key, stateId)
  }
  ctx.predictBlock = predict
  ctx.predicted = predicted

  bot.on('blockUpdate', (oldBlock, newBlock) => {
    if (restoring || !newBlock || !predicted.size) return
    const p = newBlock.position
    const key = `${p.x},${p.y},${p.z}`
    const entry = predicted.get(key)
    if (!entry) return
    entry.server = newBlock.stateId
    if (newBlock.stateId !== entry.stateId) setState(key, entry.stateId)
  })

  client.on('acknowledge_player_digging', (packet) => {
    const acked = packet.sequenceId ?? packet.sequence
    for (const [key, entry] of predicted) {
      if (entry.sequence > acked) continue
      predicted.delete(key)
      if (entry.server != null && entry.server !== entry.stateId) setState(key, entry.server)
    }
  })

  ctx.tickActions.push(() => {
    // an acknowledgement that never comes (a server that does not send them) does not hold blocks forever
    for (const [key, entry] of predicted) {
      if (++entry.tick < 100) continue
      predicted.delete(key)
      if (entry.server != null && entry.server !== entry.stateId) setState(key, entry.server)
    }
    usedThisTick = false
    if (delay > 0) delay--
    if (job) step()
  })

  /**
   * Right click a face of a block.
   * options: against {x,y,z} (the block clicked), face (0-5: down up north south west east),
   *   point (where on the face to aim, defaults to a spot near its middle), item (predicate for the hotbar
   *   item to hold, or null for whatever is held), place (the click puts a block at `target`), target,
   *   predict (state id the client shows at target), useItem (send use_item after the click), timeout (ticks)
   */
  ctx.useOn = (options) => {
    if (job) return Promise.reject(new Error('already using an item'))
    const against = { x: options.against.x, y: options.against.y, z: options.against.z }
    const face = options.face
    const n = FACE_NORMALS[face]
    const point = options.point ?? facePoint(against, n)
    const target = options.target ?? (options.place ? { x: against.x + n[0], y: against.y + n[1], z: against.z + n[2] } : null)
    return new Promise((resolve, reject) => {
      job = {
        against, face, point, target,
        item: options.item ?? null,
        place: !!options.place,
        predict: options.predict ?? null,
        useItem: !!options.useItem,
        ready: options.ready ?? null,
        after: options.after ?? null,
        timeout: options.timeout ?? 60,
        ticks: 0,
        resolve,
        reject
      }
    })
  }

  // put the held block (or the first hotbar item that matches opts.item) against a face of another block
  ctx.placeBlock = (against, face, opts = {}) => {
    const index = typeof face === 'number' ? face : FACE_NORMALS.findIndex(n => n[0] === face.x && n[1] === face.y && n[2] === face.z)
    if (index < 0) return Promise.reject(new Error('bad face'))
    const match = typeof opts.item === 'string' ? (i) => i.name === opts.item : opts.item ?? ((i) => !!bot.registry.blocksByName[i.name])
    return ctx.useOn({
      against,
      face: index,
      item: match,
      place: true,
      predict: () => {
        const held = bot.heldItem
        const block = held && bot.registry.blocksByName[held.name]
        // only full cubes with a single state are shown before the server answers (no facing to guess)
        if (!block || opts.predict === false || block.minStateId !== block.maxStateId) return null
        return world.info(block.defaultState).fullCube ? block.defaultState : null
      },
      timeout: opts.timeout ?? 60
    })
  }

  ctx.cancelUse = () => { if (job) job.cancelled = true }
  ctx.isUsing = () => !!job
  ctx.useDelay = () => delay

  bot.on('death', () => { if (job) done(new Error('died')) })
  bot.on('end', () => { if (job) done(new Error('disconnected')) })
}

// a spot on the face away from its edges, a little different every time like a hand on a mouse
function facePoint (b, n) {
  const r = () => 0.3 + Math.random() * 0.4
  return {
    x: b.x + (n[0] > 0 ? 1 : n[0] < 0 ? 0 : r()),
    y: b.y + (n[1] > 0 ? 1 : n[1] < 0 ? 0 : r()),
    z: b.z + (n[2] > 0 ? 1 : n[2] < 0 ? 0 : r())
  }
}

module.exports = { installUse, facePoint, REPLACEABLE, EMPTY_HAND }
