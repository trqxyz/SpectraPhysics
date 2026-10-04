'use strict'
// Tools in hand: the fastest tool for a block before digging, the strongest weapon before a hit, and
// dropping junk when the inventory fills up. Moving an item into the hotbar uses the inventory (one
// number-key click); choosing between hotbar slots is just a scroll.

const WEAPONS = {
  netherite_sword: 8, diamond_sword: 7, iron_sword: 6, stone_sword: 5, golden_sword: 4, wooden_sword: 4,
  netherite_axe: 10, diamond_axe: 9, iron_axe: 9, stone_axe: 9, golden_axe: 7, wooden_axe: 7,
  mace: 6, trident: 9
}
// swords swing faster, so they win over an axe with a little more damage per hit
const SPEED = (name) => name.endsWith('_sword') ? 1.6 : name.endsWith('_axe') ? (name.startsWith('netherite') || name.startsWith('diamond') ? 1.0 : 0.9) : name === 'trident' ? 1.1 : 0.6

const JUNK = [
  'rotten_flesh', 'poisonous_potato', 'spider_eye', 'andesite', 'diorite', 'granite', 'tuff', 'calcite',
  'gravel', 'flint', 'dripstone_block', 'pointed_dripstone', 'wheat_seeds', 'beetroot_seeds', 'stick',
  'kelp', 'bone', 'string', 'feather', 'egg', 'leather', 'lily_pad', 'dead_bush', 'short_grass', 'fern'
]

function installTools (ctx, { bestTool }) {
  const { bot, state } = ctx
  const settings = {
    autoWeapon: false,
    junk: { enabled: false, items: new Set(JUNK), keep: { cobblestone: 128, dirt: 64, cobbled_deepslate: 128, netherrack: 64 }, onlyWhenFull: true }
  }

  // the best tool for the block, in hand (null when the bare hand is as fast)
  ctx.equipFor = async (block) => {
    const tool = bestTool(bot, block)
    if (!tool) {
      // a fragile tool is not worth wearing out on what the hand breaks as fast
      return null
    }
    if (bot.heldItem && bot.heldItem.type === tool.type && bot.heldItem.slot === tool.slot) return tool
    const slot = await ctx.toHotbar((i) => i.type === tool.type && (i.slot === tool.slot || tool.slot < 36))
    if (slot < 0) return null
    ctx.selectHotbar(slot)
    await bot.waitForTicks(1)
    return bot.heldItem
  }

  function weaponScore (item) {
    if (!item || !(item.name in WEAPONS)) return 0
    const sharpness = ctx.player.env.enchantLevel?.(item, 'sharpness') ?? 0
    return (WEAPONS[item.name] + (sharpness ? 0.5 + sharpness * 0.5 : 0)) * SPEED(item.name)
  }

  // the strongest weapon already in the hotbar (no inventory clicks in a fight)
  ctx.weaponSlot = () => {
    let best = -1
    let bestScore = weaponScore(bot.heldItem)
    for (let i = 0; i < 9; i++) {
      const s = weaponScore(bot.inventory.slots[36 + i])
      if (s > bestScore) { best = i; bestScore = s }
    }
    return best
  }

  ctx.equipWeapon = async (fromInventory = false) => {
    let slot = ctx.weaponSlot()
    if (slot < 0 && fromInventory) {
      const best = bot.inventory.items().filter(i => i.slot < 36 && i.name in WEAPONS).sort((a, b) => weaponScore(b) - weaponScore(a))[0]
      if (best && weaponScore(best) > weaponScore(bot.heldItem)) slot = await ctx.toHotbar((i) => i.slot === best.slot || i.type === best.type)
    }
    if (slot >= 0) {
      ctx.selectHotbar(slot)
      await bot.waitForTicks(1)
    }
    return bot.heldItem
  }

  // the slot change goes out at the start of the tick, before the attack (Minecraft#handleKeybinds order)
  const attack = bot.attack.bind(bot)
  bot.attack = (target, swing = true) => {
    if (settings.autoWeapon && !ctx.inventoryOpen?.()) {
      const slot = ctx.weaponSlot()
      if (slot >= 0) ctx.selectHotbar(slot)
    }
    return attack(target, swing)
  }

  // ---- junk ----------------------------------------------------------------------------------------

  function junkSlots () {
    const j = settings.junk
    const slots = bot.inventory.slots
    const counts = {}
    const out = []
    for (let i = 9; i <= 44; i++) {
      const it = slots[i]
      if (!it) continue
      if (j.items.has(it.name)) { out.push(i); continue }
      const keep = j.keep[it.name]
      if (keep == null) continue
      counts[it.name] = (counts[it.name] ?? 0) + it.count
      if (counts[it.name] > keep + 64) out.push(i)
    }
    // never the held item
    return out.filter(i => i !== 36 + state.selectedSlot)
  }

  const full = () => !bot.inventory.slots.slice(9, 45).some(s => !s)

  ctx.dropJunk = async () => {
    const list = junkSlots()
    if (!list.length) return 0
    await ctx.withInventory(async (click) => {
      // ctrl+Q over the slot throws the whole stack
      for (const slot of list) if (bot.inventory.slots[slot]) await click(slot, 1, 4)
    })
    return list.length
  }

  let wait = 40
  bot.on('physicsTick', () => {
    if (!settings.junk.enabled || --wait > 0) return
    wait = 40
    if (ctx.inventoryOpen?.() || state.using || ctx.isDigging?.() || ctx.isUsing?.()) return
    if (settings.junk.onlyWhenFull && !full()) return
    if (junkSlots().length) ctx.dropJunk().catch(() => { wait = 200 })
  })

  return settings
}

module.exports = { installTools, JUNK, WEAPONS }
