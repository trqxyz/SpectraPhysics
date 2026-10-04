'use strict'

const spectraPhysics = require('./lib/client')
const { PlayerPhysics } = require('./lib/engine/player')
const BoatPhysics = require('./lib/engine/boat')
const WorldView = require('./lib/engine/world')
const AABB = require('./lib/engine/aabb')
const { versionFlags } = require('./lib/engine/version')

const { installSharedChunks, sharedStats } = require('./lib/world/shared')

// mineflayer plugins a bot that walks, digs, builds and fights does not need; `lite` turns them off
const LITE_PLUGINS = {
  anvil: false,
  book: false,
  boss_bar: false,
  command_block: false,
  enchantment_table: false,
  fishing: false,
  furnace: false,
  particle: false,
  scoreboard: false,
  sound: false,
  tablist: false,
  team: false,
  title: false,
  villager: false
}

/**
 * mineflayer.createBot with SpectraPhysics installed in place of the built-in physics plugin.
 * Extra options:
 *   spectra       options for the engine (turnSpeed, autoEat, autoArmor, mlg, ...)
 *   lite          drop mineflayer plugins most bots don't use, and a 6 chunk view distance unless one is given
 *   sharedChunks  bots of this process on the same server keep one copy of each chunk column
 */
function createBot (options = {}) {
  const mineflayer = require('mineflayer')
  const { spectra, lite, sharedChunks, ...botOptions } = options
  if (lite && botOptions.viewDistance == null) botOptions.viewDistance = 6
  const bot = mineflayer.createBot({
    ...botOptions,
    plugins: { ...(lite ? LITE_PLUGINS : {}), ...(botOptions.plugins ?? {}), physics: spectraPhysics(spectra) }
  })
  if (sharedChunks) installSharedChunks(bot)
  return bot
}

module.exports = spectraPhysics
module.exports.spectraPhysics = spectraPhysics
module.exports.createBot = createBot
module.exports.PlayerPhysics = PlayerPhysics
module.exports.BoatPhysics = BoatPhysics
module.exports.WorldView = WorldView
module.exports.AABB = AABB
module.exports.versionFlags = versionFlags
module.exports.goals = require('./lib/pathfinder/goals')
module.exports.installSharedChunks = installSharedChunks
module.exports.sharedStats = sharedStats
module.exports.LITE_PLUGINS = LITE_PLUGINS
module.exports.shutdownWorkers = require('./lib/pathfinder/remote').shutdownWorkers
