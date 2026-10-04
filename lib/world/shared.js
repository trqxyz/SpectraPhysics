'use strict'
// One copy of each chunk column for all bots of a process that are on the same server and dimension.
// A bot that loads a column another bot already holds keeps the fresh copy and points every holder at it,
// so the old copies are freed; block changes from any of them land in the shared object.
//
// Caveat: a block change that another bot already applied to the shared column shows up as "no change" in
// the second bot's blockUpdate event. Servers that send different chunk contents per player (anti-xray
// engines in mode 2 and up) should not be used with this.

const stores = new Map() // server|dimension|height|version -> Map(column key -> { column, holders: Set<bot> })

function serverKey (bot) {
  const o = bot._client?.options ?? {}
  return `${o.host ?? 'local'}:${o.port ?? 25565}|${bot.game?.dimension ?? '?'}|${bot.game?.minY ?? 0}|${bot.game?.height ?? 0}|${bot.registry?.version?.minecraftVersion}`
}

function installSharedChunks (bot) {
  const held = new Map() // column key -> store key this bot is registered under

  function release (ck) {
    const sk = held.get(ck)
    if (!sk) return
    held.delete(ck)
    const store = stores.get(sk)
    const entry = store?.get(ck)
    if (!entry) return
    entry.holders.delete(bot)
    if (!entry.holders.size) store.delete(ck)
    if (!store.size) stores.delete(sk)
  }

  bot.on('chunkColumnLoad', (corner) => {
    const cx = corner.x >> 4
    const cz = corner.z >> 4
    const ck = cx + ',' + cz
    const mine = bot.world.getColumn(cx, cz)
    if (!mine) return
    const sk = serverKey(bot)
    if (held.get(ck) && held.get(ck) !== sk) release(ck)
    let store = stores.get(sk)
    if (!store) stores.set(sk, store = new Map())
    let entry = store.get(ck)
    if (!entry) {
      store.set(ck, entry = { column: mine, holders: new Set() })
    } else if (entry.column !== mine) {
      // the column that just arrived is the freshest: every holder switches to it
      for (const other of entry.holders) {
        const columns = other.world?.async?.columns
        if (columns && columns[ck] === entry.column) columns[ck] = mine
      }
      entry.column = mine
    }
    entry.holders.add(bot)
    held.set(ck, sk)
  })

  bot.on('chunkColumnUnload', (corner) => release((corner.x >> 4) + ',' + (corner.z >> 4)))
  bot.on('end', () => { for (const ck of [...held.keys()]) release(ck) })
}

// how many columns are stored and how many references to them the bots hold (for checks and stats)
function sharedStats () {
  let columns = 0
  let references = 0
  for (const store of stores.values()) {
    columns += store.size
    for (const e of store.values()) references += e.holders.size
  }
  return { columns, references }
}

module.exports = { installSharedChunks, sharedStats }
