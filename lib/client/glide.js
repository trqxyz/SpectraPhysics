'use strict'
// Elytra and riptide state from the server, firework rockets attached to the player, and the start packet.
// The client opens the elytra itself on a jump press in the air (see PlayerPhysics#tryStartFallFlying) and
// closes it only when the server's entity flags say so, like the game client.

const FALL_FLYING = 0x80
const SPIN_ATTACK = 0x04

function installGlide (ctx) {
  const { bot, client, V, player, state } = ctx
  const livingFlags = V.protocol >= 755 ? 8 : 7
  const attachedIndex = V.protocol >= 755 ? 9 : 8
  const rockets = new Map() // rocket entity id -> attached to us (the metadata holds the entity id + 1, 0 for none)

  client.on('entity_metadata', (packet) => {
    const me = bot.entity?.id
    if (me == null) return
    if (packet.entityId === me) {
      for (const m of packet.metadata ?? []) {
        if (m.key === 0 && typeof m.value === 'number') player.fallFlying = (m.value & FALL_FLYING) !== 0
        if (m.key === livingFlags && typeof m.value === 'number') player.autoSpin = (m.value & SPIN_ATTACK) !== 0
      }
      return
    }
    if (!rockets.has(packet.entityId)) return
    const entry = packet.metadata?.find(m => m.key === attachedIndex)
    if (!entry) return
    const v = Number(entry.value)
    rockets.set(packet.entityId, v === me + 1)
    count()
  })

  bot.on('entitySpawn', (e) => {
    if (e.name !== 'firework_rocket' && e.name !== 'fireworks_rocket') return
    rockets.set(e.id, false)
    // the attachment comes with the spawn's metadata, which mineflayer has already read
    const entry = e.metadata?.[attachedIndex]
    if (entry != null) {
      const v = Number(entry)
      rockets.set(e.id, v === bot.entity.id + 1)
    }
    count()
  })

  client.on('entity_destroy', (packet) => {
    for (const id of packet.entityIds ?? []) rockets.delete(id)
    count()
  })

  function count () {
    let n = 0
    for (const attached of rockets.values()) if (attached) n++
    player.rockets = n
  }

  const reset = () => {
    rockets.clear()
    player.rockets = 0
  }
  client.on('respawn', reset)
  client.on('login', reset)

  // LocalPlayer sends START_FALL_FLYING from aiStep, before the movement packet of the tick
  ctx.sendGlideStart = () => {
    if (!player.events.startFallFlying) return
    player.events.startFallFlying = false
    ctx.send('entity_action', { entityId: bot.entity.id, actionId: 'start_fall_flying', jumpBoost: 0 })
  }

  // mineflayer's bot.elytraFly: press jump for a tick in the air
  bot.elytraFly = async () => {
    if (player.fallFlying) throw new Error('Already elytra flying')
    if (player.onGround) throw new Error('Unable to fly from ground')
    if (player.isInWater()) throw new Error('Unable to elytra fly while in water')
    if (!player.env.canGlide()) throw new Error('Elytra must be equip to start flying')
    state.glideJump = 2
    await bot.waitForTicks(2)
    if (!player.fallFlying) throw new Error('the elytra did not open')
  }
  const readKeys = ctx.keys
  ctx.keys = () => {
    const k = readKeys()
    if (!state.glideJump) return k
    // released for a tick, then pressed: a fresh jump press
    return { ...k, jump: state.glideJump === 1 }
  }
  bot.on('physicsTick', () => { if (state.glideJump > 0) state.glideJump-- })

  // TridentItem#releaseUsing: letting go of a riptide trident after 10 ticks, in water or rain
  ctx.outgoing.unshift((name, params) => {
    if (name !== 'block_dig' || params.status !== 5) return
    const using = state.using
    if (!using || using.name !== 'trident' || (using.ticks ?? 0) < 10) return
    const item = using.hand === 1 ? bot.inventory.slots[45] : bot.heldItem
    const level = player.env.enchantLevel(item, 'riptide')
    if (level <= 0) return
    const wet = player.isInWater() || player.env.rainingAt?.(player.pos.x, player.pos.y, player.pos.z, player.height())
    if (!wet) return
    require('../engine/player/glide').riptide(player, 3 * (1 + level) / 4)
  })
}

module.exports = { installGlide }
