'use strict'
// Picking up dropped items: wait out the pickup delay (10 ticks after the drop appears), walk into reach
// (the player's box grown by 1 block sideways and half a block up and down), and check that the item was
// really taken (playerCollect, or the entity gone). Also used after digging to collect the block's drop.

const { Vec3 } = require('vec3')
const goals = require('../pathfinder/goals')

const PICKUP_DELAY_MS = 550
const isItem = (e) => e && (e.name === 'item' || e.displayName === 'Item') && e.isValid !== false

function installCollect (ctx) {
  const { bot } = ctx
  const spawnedAt = new Map()

  bot.on('entitySpawn', (e) => { if (isItem(e)) spawnedAt.set(e.id, Date.now()) })
  bot.on('entityGone', (e) => spawnedAt.delete(e.id))

  function nearbyItems (center, radius, filter) {
    const out = []
    for (const e of Object.values(bot.entities)) {
      if (!isItem(e) || e.position.distanceTo(center) > radius) continue
      if (filter && !filter(e)) continue
      out.push(e)
    }
    return out.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
  }

  function inReach (e) {
    const p = bot.entity.position
    const q = e.position
    return Math.abs(p.x - q.x) < 1.25 && Math.abs(p.z - q.z) < 1.25 && q.y > p.y - 0.75 && q.y < p.y + 2.3
  }

  const gone = (e) => !bot.entities[e.id] || e.isValid === false

  async function pickUp (e, timeoutMs) {
    const end = Date.now() + timeoutMs
    const born = spawnedAt.get(e.id) ?? 0
    const wait = born + PICKUP_DELAY_MS - Date.now()
    if (wait > 0) await new Promise(r => setTimeout(r, wait))
    for (let attempt = 0; attempt < 3 && !gone(e) && Date.now() < end; attempt++) {
      if (!inReach(e)) {
        const p = e.position
        const goal = new goals.GoalNear(p.x, p.y, p.z, 1)
        await Promise.race([
          bot.spectra.pathfinder.goto(goal).catch(() => {}),
          new Promise(r => setTimeout(r, Math.max(0, end - Date.now())))
        ])
        bot.spectra.pathfinder.stop()
      }
      for (let i = 0; i < 20 && !gone(e); i++) await bot.waitForTicks(1)
    }
    return gone(e)
  }

  /**
   * Walk to and pick up items lying around.
   * options: radius (16), position (center, default the bot), timeout ms (20000), filter(entity), items (a list)
   * resolves to the number of items picked up
   */
  ctx.collect = async (options = {}) => {
    const center = (options.position ?? bot.entity.position).clone()
    const end = Date.now() + (options.timeout ?? 20000)
    let picked = 0
    const tried = new Set()
    for (;;) {
      const list = options.items ?? nearbyItems(center, options.radius ?? 16, options.filter)
      const next = list.find(e => !tried.has(e.id) && !gone(e))
      if (!next || Date.now() > end) break
      tried.add(next.id)
      if (await pickUp(next, Math.min(8000, end - Date.now()))) picked++
      if (options.items) continue
    }
    return picked
  }

  // drops from a block just broken: items that appear around its center within a moment
  ctx.dropsOf = (position, ms = 600) => new Promise((resolve) => {
    const c = new Vec3(position.x + 0.5, position.y + 0.5, position.z + 0.5)
    const found = nearbyItems(c, 1.5)
    const onSpawn = (e) => { if (isItem(e) && e.position.distanceTo(c) < 1.5) found.push(e) }
    bot.on('entitySpawn', onSpawn)
    setTimeout(() => { bot.removeListener('entitySpawn', onSpawn); resolve(found) }, ms)
  })
}

module.exports = { installCollect, isItem }
