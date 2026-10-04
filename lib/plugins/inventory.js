'use strict'
// Inventory work the way a player does it: the inventory screen opens (movement keys let go, the player
// slows to a stop), one click per tick, then the screen closes with container_close. Anything that moves
// items between slots goes through here so it never happens while running, sprinting or fighting.

const RELEASED = Object.freeze({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false })
const HOTBAR = 36
const STOP_SPEED = 0.01
const MAX_SETTLE_TICKS = 15

function installInventory (ctx) {
  const { bot, player, client } = ctx
  const queue = []
  let open = false
  let running = false

  // with the screen open the game reads no movement keys
  const readKeys = ctx.keys
  ctx.keys = () => open ? RELEASED : readKeys()
  ctx.inventoryOpen = () => open

  async function settle () {
    for (let i = 0; i < MAX_SETTLE_TICKS; i++) {
      const speed = Math.hypot(player.vel.x, player.vel.z)
      if (speed < STOP_SPEED && !player.sprinting && (player.onGround || player.isInWater())) return
      await bot.waitForTicks(1)
    }
  }

  async function runQueue () {
    if (running) return
    running = true
    while (queue.length) {
      const { work, resolve, reject } = queue.shift()
      try {
        // wait for hands to be free: no digging, clicking blocks or eating in progress
        for (let i = 0; i < 200 && (ctx.isDigging?.() || ctx.isUsing?.() || ctx.state.using); i++) await bot.waitForTicks(1)
        open = true
        await bot.waitForTicks(1)
        await settle()
        const result = await work(click)
        resolve(result)
      } catch (err) {
        reject(err)
      } finally {
        if (open) {
          client.write('close_window', { windowId: 0 })
          open = false
        }
        await bot.waitForTicks(1).catch(() => {})
      }
    }
    running = false
  }

  // Before 1.17 a click carries an action number and the server may answer with a transaction packet. The
  // game client does not wait for it: it applies the click, and a refused one comes back as a full resync.
  // (mineflayer waits, and through ViaBackwards no answer ever comes for player inventory clicks.)
  const legacy = ctx.V.protocol < 755
  const Item = require('prismarine-item')(bot.registry)
  let action = 0
  async function legacyClick (slot, button, mode) {
    const window = bot.inventory
    const item = slot === -999 ? null : window.slots[slot]
    action = (action % 30000) + 1
    try { window.acceptClick({ slot, mouseButton: button, mode, windowId: 0, item }) } catch (e) {}
    client.write('window_click', { windowId: 0, slot, mouseButton: button, action, mode, item: Item.toNotch(mode === 2 || mode === 4 ? null : item) })
    await bot.waitForTicks(2)
  }

  // one click a tick on the player's own inventory
  async function click (slot, button, mode) {
    if (legacy) return legacyClick(slot, button, mode)
    await bot.clickWindow(slot, button, mode)
    await bot.waitForTicks(1)
  }

  /** Run inventory clicks with the inventory open: work(click) -> result */
  ctx.withInventory = (work) => new Promise((resolve, reject) => {
    if (bot.currentWindow) return reject(new Error('another window is open'))
    queue.push({ work, resolve, reject })
    runQueue()
  })

  // the hotbar slot (0-8) holding an item that matches, moving one there from the main inventory if needed
  ctx.toHotbar = async (match, preferSlot) => {
    const slots = bot.inventory.slots
    for (let i = 0; i < 9; i++) if (slots[HOTBAR + i] && match(slots[HOTBAR + i])) return i
    const from = slots.findIndex((it, i) => i >= 9 && i < HOTBAR && it && match(it))
    if (from < 0) return -1
    const target = preferSlot ?? pickHotbarSlot(slots, ctx.state.selectedSlot)
    await ctx.withInventory((c) => c(from, target, 2))
    return target
  }

  ctx.selectHotbar = (slot) => {
    if (slot >= 0 && slot < 9 && slot !== ctx.state.selectedSlot) bot.setQuickBarSlot(slot)
  }
}

// an empty hotbar slot, else one that is not the selected slot and holds nothing worth keeping at hand
function pickHotbarSlot (slots, selected) {
  for (let i = 0; i < 9; i++) if (!slots[HOTBAR + i]) return i
  for (let i = 8; i >= 0; i--) {
    const it = slots[HOTBAR + i]
    if (i !== selected && !/sword|_axe|pickaxe|bucket|totem|bow|trident|shield|food|golden_apple/.test(it.name)) return i
  }
  return selected === 8 ? 7 : 8
}

module.exports = { installInventory, pickHotbarSlot }
