'use strict'
// SpectraPhysics: replacement for mineflayer's `physics` plugin that ticks and reports movement like the game client.

const { versionFlags } = require('../engine/version')
const WorldView = require('../engine/world')
const { PlayerPhysics } = require('../engine/player')
const { createEnvironment } = require('./environment')
const { installConnection } = require('./connection')
const { installControls } = require('./controls')
const { installTeleport } = require('./teleport')
const { installServerHandlers } = require('./server')
const { installReporter } = require('./reporter')
const { installRiding } = require('./riding')
const { installTicker } = require('./ticker')
const { installItemUse } = require('./items')
const { installInteract } = require('./interact')
const { installGlide } = require('./glide')
const { installAttack } = require('./attack')
const { installProtocolPatches } = require('./protocol')
const { installSimulation } = require('./simulation')
const { installPathfinder } = require('../pathfinder')
const { installUse } = require('../actions/use')
const { installMlg } = require('../actions/mlg')
const { installInventory } = require('../plugins/inventory')
const { installAutoEat } = require('../plugins/autoEat')
const { installAutoArmor } = require('../plugins/autoArmor')
const { installTools } = require('../plugins/tools')
const { installCollect } = require('../plugins/collect')
const { bestTool } = require('../pathfinder/digger')

function debugLogger (option) {
  if (typeof option === 'function') return option
  return option ? (...args) => console.log('[spectra]', ...args) : null
}

function spectraPhysics (options = {}) {
  return function inject (bot) {
    options = { ...options }
    const registry = bot.registry
    const V = versionFlags(registry)
    const world = new WorldView(bot)
    const state = {
      inLevel: false,
      configBrandSent: false,
      suppressPlaySettings: false,
      playSettingsSent: false,
      heldBrand: null,
      selectedSlot: 0,
      carriedSlot: 0,
      lastRotationAt: 0,
      using: null
    }
    const player = new PlayerPhysics(world, V, createEnvironment(bot, state))

    const ctx = {
      bot,
      client: bot._client,
      registry,
      V,
      world,
      player,
      options,
      debug: debugLogger(options.debug),
      onSend: options.onSend ?? null,
      outgoing: [],
      tickActions: [],
      state
    }

    // plugins wait for ticks in parallel (eating, inventory, pathfinding)
    bot.setMaxListeners(Math.max(bot.getMaxListeners(), 50))
    bot.physicsEnabled = true
    bot.physics = { gravity: 0.08, yawSpeed: 3, pitchSpeed: 3, stepHeight: 0.6, engine: 'spectra' }
    bot.spectra = {
      player,
      flags: V,
      world,
      state: ctx.state,
      get lastRotationAt () { return ctx.state.lastRotationAt },
      // where the mouse will point when a click queued now is sent (after the next turn step)
      nextRotation: () => ctx.nextRotation(),
      get turnSpeed () { return ctx.options.turnSpeed ?? 35 },
      set turnSpeed (degrees) { ctx.options.turnSpeed = Math.max(1, Number(degrees) || 35) },
      get onSend () { return ctx.onSend },
      set onSend (fn) { ctx.onSend = typeof fn === 'function' ? fn : null }
    }

    installProtocolPatches(ctx)
    installConnection(ctx)
    installItemUse(ctx)
    installControls(ctx)
    installInteract(ctx)
    installGlide(ctx)
    installAttack(ctx)
    installReporter(ctx)
    installTicker(ctx)
    installTeleport(ctx)
    installServerHandlers(ctx)
    installRiding(ctx)
    installSimulation(ctx)
    installUse(ctx)
    installPathfinder(ctx)
    installMlg(ctx)
    installInventory(ctx)
    const eat = installAutoEat(ctx)
    const armor = installAutoArmor(ctx)
    const tools = installTools(ctx, { bestTool })
    installCollect(ctx)

    // the extra behaviours, all off by default except the water bucket landing
    Object.assign(bot.spectra, {
      mlg: ctx.mlg,
      autoEat: eat.settings,
      autoArmor: armor.settings,
      tools,
      eat: () => eat.eat(),
      equipArmor: () => armor.equipBest(),
      equipFor: (block) => ctx.equipFor(block),
      equipWeapon: (fromInventory) => ctx.equipWeapon(fromInventory),
      dropJunk: () => ctx.dropJunk(),
      collect: (opts) => ctx.collect(opts),
      useOn: (opts) => ctx.useOn(opts),
      place: (against, face, opts = {}) => ctx.placeBlock(against, face, opts),
      withInventory: (work) => ctx.withInventory(work)
    })
    for (const [key, option] of [['autoEat', options.autoEat], ['autoArmor', options.autoArmor], ['mlg', options.mlg]]) {
      if (option === true) bot.spectra[key].enabled = true
      else if (option === false) bot.spectra[key].enabled = false
      else if (option && typeof option === 'object') Object.assign(bot.spectra[key], option)
    }
    if (options.autoWeapon) tools.autoWeapon = true
    if (options.dropJunk) Object.assign(tools.junk, typeof options.dropJunk === 'object' ? options.dropJunk : {}, { enabled: true })
  }
}

module.exports = spectraPhysics
