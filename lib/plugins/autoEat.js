'use strict'
// Eats when hungry: picks the most filling safe food, holds it like a right click until the server finishes
// the use (entity status 9), then puts the previous hotbar slot back. Off by default.

const AVOID = new Set([
  'rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit', 'chicken',
  'golden_apple', 'enchanted_golden_apple'
])
const EMERGENCY = new Set(['golden_apple', 'enchanted_golden_apple'])

function installAutoEat (ctx) {
  const { bot, state } = ctx
  const settings = {
    enabled: false,
    minFood: 14, // eat at or below this hunger
    minHealth: 14, // and when hurt below this with any hunger missing
    emergencyHealth: 6, // golden apples are kept for this
    avoid: new Set(AVOID)
  }
  let eating = false
  let cooldown = 0

  const foods = () => bot.inventory.items().filter(i => bot.registry.foodsByName?.[i.name])

  function choose () {
    const health = bot.health ?? 20
    const list = foods().filter(i => !settings.avoid.has(i.name) || (EMERGENCY.has(i.name) && health <= settings.emergencyHealth))
    if (!list.length) return null
    const info = (i) => bot.registry.foodsByName[i.name]
    // most saturation first, then most food points
    return list.sort((a, b) => (info(b).saturation - info(a).saturation) || (info(b).foodPoints - info(a).foodPoints))[0]
  }

  function wants () {
    const food = bot.food ?? 20
    const health = bot.health ?? 20
    if (food >= 20) return false
    return food <= settings.minFood || health < settings.minHealth
  }

  async function eat () {
    const food = choose()
    if (!food) return false
    eating = true
    ctx.eating = true
    const previous = state.selectedSlot
    try {
      const slot = await ctx.toHotbar((i) => i.type === food.type)
      if (slot < 0) return false
      for (let i = 0; i < 100 && (ctx.isUsing?.() || ctx.isDigging?.()); i++) await bot.waitForTicks(1)
      ctx.selectHotbar(slot)
      await bot.waitForTicks(1)
      bot.activateItem()
      await bot.waitForTicks(2)
      // the use lasts 32 ticks (16 for dried kelp); the server ends it
      for (let i = 0; i < 60 && state.using; i++) await bot.waitForTicks(1)
      if (state.using) bot.deactivateItem()
      return true
    } finally {
      ctx.selectHotbar(previous)
      eating = false
      ctx.eating = false
    }
  }

  bot.on('physicsTick', () => {
    if (cooldown > 0) cooldown--
    if (!settings.enabled || eating || cooldown > 0 || !bot.entity) return
    if (bot.game?.gameMode === 'creative' || bot.game?.gameMode === 'spectator') return
    if (ctx.inventoryOpen?.() || state.using || !wants()) return
    cooldown = 20
    eat().catch(() => { cooldown = 100 })
  })

  ctx.autoEat = settings
  return { eat, settings, isEating: () => eating }
}

module.exports = { installAutoEat }
