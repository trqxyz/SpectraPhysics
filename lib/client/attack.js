'use strict'
// Player#attack as the game client runs it: a charged hit while sprinting (or with knockback) slows the
// attacker to 0.6 of its horizontal speed and ends the sprint. The client only does it when the hit counts
// on its side, and that is true for other players (RemotePlayer#hurt) but not for mobs.
// The attack strength counts the ticks since the last swing or the last change of the held item.

function installAttack (ctx) {
  const { bot, player, state } = ctx
  state.attackTicker = 0
  let heldType = null

  // Player#tick: the ticker grows every tick and starts over when another item is taken in hand
  bot.on('physicsTick', () => {
    state.attackTicker++
    const type = bot.heldItem?.type ?? null
    if (type !== heldType) {
      heldType = type
      state.attackTicker = 0
    }
  })

  // Player#getAttackStrengthScale(0.5)
  ctx.attackStrength = () => {
    const speed = player.env.attribute('attack_speed', 4)
    const delay = 20 / speed
    return Math.max(0, Math.min(1, (state.attackTicker + 0.5) / delay))
  }

  const attackTarget = (name, params) => {
    if (name === 'attack') return params.entityId
    if (name === 'use_entity' && (params.mouse === 1 || params.type === 1 || params.type === 'attack')) return params.target
    return null
  }

  ctx.outgoing.push((name, params) => {
    const id = attackTarget(name, params)
    if (id == null) return
    const target = bot.entities[id]
    const charged = ctx.attackStrength() > 0.9
    let knockback = player.sprinting && charged ? 1 : 0
    knockback += player.env.enchantLevel?.(bot.heldItem, 'knockback') ?? 0
    state.attackTicker = 0
    if (knockback > 0 && target?.type === 'player') {
      player.vel.x *= 0.6
      player.vel.z *= 0.6
      player.sprinting = false
    }
  })
}

module.exports = { installAttack }
