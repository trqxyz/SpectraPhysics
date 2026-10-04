'use strict'
// Chat commands for the pathfinder and the actions around it:
//   come          walk (build, dig, open doors) to the player who typed it
//   follow me     keep within two blocks
//   up <n>        pillar straight up n blocks
//   collect       pick up the items lying around
//   stop
// node examples/pathfinder.js <host> <port> <version> <username>

const { createBot, goals } = require('..')

const [host = '127.0.0.1', port = '25565', version = '1.21.4', username = 'Spectra'] = process.argv.slice(2)

const bot = createBot({
  host,
  port: Number(port),
  version,
  username,
  auth: 'offline',
  lite: true,
  spectra: { autoEat: true, autoArmor: true }
})

bot.on('chat', async (sender, message) => {
  const player = bot.players[sender]?.entity
  try {
    if (message === 'come' && player) {
      const p = player.position
      await bot.pathfinder.goto(new goals.GoalNear(p.x, p.y, p.z, 1))
      bot.chat('here')
    } else if (message === 'follow me' && player) {
      bot.pathfinder.setGoal(new goals.GoalFollow(player, 2), true)
    } else if (message.startsWith('up ')) {
      const p = bot.entity.position.floored()
      await bot.pathfinder.goto(new goals.GoalBlock(p.x, p.y + Number(message.slice(3)), p.z))
      bot.chat('up here')
    } else if (message === 'collect') {
      const n = await bot.spectra.collect({ radius: 16 })
      bot.chat(`picked up ${n} stacks`)
    } else if (message === 'stop') {
      bot.pathfinder.stop()
    }
  } catch (err) {
    bot.chat(`can't: ${err.message}`)
  }
})

bot.on('path_update', (r) => console.log(`path ${r.status}: ${r.path.length} moves${r.visitedNodes != null ? `, ${r.visitedNodes} nodes in ${r.time.toFixed(0)} ms` : ''}`))
bot.on('kicked', (reason) => console.log('kicked:', reason))
bot.on('error', (err) => console.log('error:', err.message))
