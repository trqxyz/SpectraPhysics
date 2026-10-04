'use strict'
// Wears the best armor in the inventory. Pieces are put on with the inventory open, one click a tick:
// pick up and put on, swapping a worse piece back into the freed slot. Off by default.

const SLOTS = { head: 5, torso: 6, legs: 7, feet: 8 }
const KIND = { helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet', turtle_helmet: 'head' }
const TIER = { leather: 1, golden: 2, chainmail: 3, iron: 4, turtle: 4, diamond: 5, netherite: 6 }

function armorKind (name) {
  if (name === 'turtle_helmet') return 'head'
  const m = /_(helmet|chestplate|leggings|boots)$/.exec(name)
  return m ? KIND[m[1]] : null
}

function installAutoArmor (ctx) {
  const { bot } = ctx
  const settings = { enabled: false, keepElytra: true }
  let busy = false
  let pending = 0

  function score (item) {
    if (!item) return -1
    const tier = TIER[item.name.split('_')[0]] ?? 0
    const protection = ctx.player.env.enchantLevel?.(item, 'protection') ?? 0
    return tier * 10 + protection
  }

  function upgrades () {
    const slots = bot.inventory.slots
    const out = []
    for (const [kind, armorSlot] of Object.entries(SLOTS)) {
      const worn = slots[armorSlot]
      if (kind === 'torso' && worn?.name === 'elytra' && settings.keepElytra) continue
      let best = null
      for (let i = 9; i <= 44; i++) {
        const it = slots[i]
        if (!it || armorKind(it.name) !== kind) continue
        if (score(it) > score(best ?? worn)) best = { item: it, slot: i }
      }
      if (best && score(best.item) > score(worn)) out.push({ armorSlot, from: best.slot, worn: !!worn })
    }
    return out
  }

  async function equipBest () {
    const list = upgrades()
    if (!list.length) return 0
    busy = true
    try {
      await ctx.withInventory(async (click) => {
        for (const u of list) {
          // pick the piece up and put it on; a worn piece comes back on the cursor and goes where the new one was
          // (plain clicks: mineflayer predicts a shift click into armor slots wrongly)
          await click(u.from, 0, 0)
          await click(u.armorSlot, 0, 0)
          if (u.worn) await click(u.from, 0, 0)
        }
      })
      return list.length
    } finally {
      busy = false
    }
  }

  const check = () => { pending = 10 }
  bot.inventory?.on?.('updateSlot', check)
  bot.on('spawn', () => {
    bot.inventory?.removeListener?.('updateSlot', check)
    bot.inventory?.on?.('updateSlot', check)
    check()
  })
  bot.on('physicsTick', () => {
    if (!settings.enabled || busy || pending <= 0) return
    if (--pending > 0) return
    if (ctx.inventoryOpen?.() || ctx.eating) { pending = 10; return }
    if (upgrades().length) equipBest().catch(() => { pending = 100 })
  })

  ctx.autoArmor = settings
  return { equipBest, upgrades, settings }
}

module.exports = { installAutoArmor, armorKind }
