'use strict'
// Falling far enough to get hurt: place water from a bucket on the block we are about to land on, the way a
// player does it (look down, click the top of the block; the bucket's own use follows), then pick the water
// back up once in it. The client shows the water at once like the game does, so the fall ends in water in
// the same tick on both sides.


const { EMPTY_HAND } = require('./use')

const LOOKAHEAD = 60

function installMlg (ctx) {
  const { bot, player, world, registry } = ctx
  const settings = { enabled: true, minDamage: 1, pickup: true, refresh: true }
  const waterState = registry.blocksByName.water?.defaultState
  let sim = null
  let job = null // { target, against }
  let pickup = null // { target, against, ticks }

  const hasHotbar = (name) => bot.inventory.slots.slice(36, 45).some(i => i && i.name === name)

  // where the fall ends with the keys held now, and the damage it would do
  function predictLanding () {
    sim = sim ? sim.copyFrom(player) : player.clone()
    const keys = ctx.keys()
    let fall = sim.fallDistance
    for (let i = 0; i < LOOKAHEAD; i++) {
      const before = sim.pos.y
      sim.tick(keys)
      if (sim.isInWater() || sim.isInLava()) return null
      if (sim.onGround) {
        fall += Math.max(0, before - sim.pos.y)
        const safe = player.env.attribute('safe_fall_distance', 3)
        const boost = player.env.effect('jump_boost')
        const damage = Math.ceil(fall - safe - (boost != null && !player.V.attributes2005 ? boost + 1 : 0))
        const x = Math.floor(sim.pos.x)
        const y = Math.round(sim.pos.y)
        const z = Math.floor(sim.pos.z)
        return { damage, target: { x, y, z }, against: { x, y: y - 1, z }, ticks: i + 1 }
      }
      fall = sim.fallDistance
    }
    return null
  }

  function canStart () {
    if (!settings.enabled || !waterState || ctx.isUsing() || player.onGround) return false
    if (player.vel.y > -0.2 || player.isInWater() || player.abilities.flying || player.fallFlying) return false
    if (bot.game?.gameMode === 'creative' || bot.game?.gameMode === 'spectator') return false
    if (player.env.ultraWarm()) return false
    return hasHotbar('water_bucket')
  }

  bot.on('physicsTick', () => {
    if (!bot.entity) return
    if (job) {
      if (player.onGround || player.isInWater()) job = null
      return
    }
    if (pickup) return tryPickup()
    if (!canStart()) return
    const land = predictLanding()
    if (!land || land.damage < settings.minDamage) return
    const t = land.target
    const a = land.against
    if (!ctx.isReplaceable(t.x, t.y, t.z)) return
    const below = world.blockAt(a.x, a.y, a.z)
    if (!below || below.isAir || !below.shapes.length) return
    job = { target: t, against: a }
    bot.emit('mlg_start', land)
    ctx.useOn({
      against: a,
      face: 1,
      item: (i) => i.name === 'water_bucket',
      useItem: true,
      target: t,
      predict: waterState,
      // straight down past our own feet
      point: () => ({ x: Math.min(a.x + 0.9, Math.max(a.x + 0.1, player.pos.x)), y: a.y + 1, z: Math.min(a.z + 0.9, Math.max(a.z + 0.1, player.pos.z)) }),
      timeout: land.ticks + 5
    }).then(() => {
      bot.emit('mlg_placed', t)
      if (settings.pickup) pickup = { target: t, against: a, ticks: 0, tries: 0, next: 3 }
    }, () => { job = null })
  })

  // back into the bucket: click the block under the water with the empty bucket once we are in it. The water
  // is left to the server's block update (a pickup it refuses must not leave air on our side only), and the
  // click is tried again while the water is still there.
  function tryPickup () {
    const p = pickup
    const dbg = (why) => { if (process.env.SPECTRA_MLG_DEBUG && p.last !== why) { p.last = why; console.log('[mlg] tick', p.ticks, why) } }
    if (++p.ticks > 200 || p.tries > 4) { pickup = null; return }
    const s = world.stateAt(p.target.x, p.target.y, p.target.z)
    if (s == null || world.info(s).name !== 'water') {
      dbg('no water at the target: ' + (s == null ? 'unloaded' : world.info(s).name))
      // nothing tried yet: give the server's water a moment to show up before calling it done
      if (p.tries === 0 && p.ticks <= 20) return
      pickup = null
      refresh(p)
      bot.emit('mlg_done')
      return
    }
    // the server swaps the full bucket for the empty one a moment after the water goes down
    if (!hasHotbar('bucket')) {
      dbg('no empty bucket yet: ' + bot.inventory.slots.slice(36, 45).map(i => i?.name ?? '-').join(','))
      if (p.ticks > 40) pickup = null
      return
    }
    if (ctx.isUsing() || p.ticks < p.next) return
    if (!player.isInWater() || Math.abs(player.vel.y) > 0.1) { dbg('waiting: water ' + player.isInWater() + ' vy ' + player.vel.y.toFixed(3)); return }
    p.tries++
    p.next = p.ticks + 1000
    if (process.env.SPECTRA_MLG_DEBUG) console.log('[mlg] pickup try', p.tries, 'tick', p.ticks, 'pos', player.pos.x.toFixed(2), player.pos.y.toFixed(2), player.pos.z.toFixed(2), 'ground', player.onGround, 'rot', player.yRot.toFixed(1), player.xRot.toFixed(1))
    ctx.useOn({
      against: p.against,
      face: 1,
      item: (i) => i.name === 'bucket',
      useItem: true,
      // one fixed spot under us, so the mouse comes to rest on it while the body drifts in the water
      point: { x: Math.min(p.against.x + 0.8, Math.max(p.against.x + 0.2, player.pos.x)), y: p.against.y + 1, z: Math.min(p.against.z + 0.8, Math.max(p.against.z + 0.2, player.pos.z)) },
      timeout: 40
    }).then(() => { p.next = p.ticks + 10 }, (err) => {
      if (process.env.SPECTRA_MLG_DEBUG) console.log('[mlg] pickup click failed:', err.message)
      p.next = p.ticks + 5
    })
  }

  // A right click with an empty hand on the block under us: nothing happens, but the server answers any
  // click with the current state of the clicked block and the one in front of it, which brings anticheats
  // that lost track of the picked up water back in line. Back to the bucket's slot afterwards.
  function refresh (p) {
    if (!settings.refresh) return
    const previous = ctx.state.selectedSlot
    ctx.useOn({
      against: p.against,
      face: 1,
      item: EMPTY_HAND,
      point: { x: Math.min(p.against.x + 0.8, Math.max(p.against.x + 0.2, player.pos.x)), y: p.against.y + 1, z: Math.min(p.against.z + 0.8, Math.max(p.against.z + 0.2, player.pos.z)) },
      timeout: 30
    }).catch(() => {}).then(() => { if (ctx.state.selectedSlot !== previous) bot.setQuickBarSlot(previous) })
  }

  ctx.mlg = settings
}

module.exports = { installMlg }
