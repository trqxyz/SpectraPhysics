'use strict'

const AABB = require('../aabb')
const { f32 } = require('../mth')

const ON_POS = f32(0.2)
const BELOW_MODERN = f32(0.500001)
const BELOW_LEGACY = 0.5000001

// Entity#getOnPos(yOffset)
function onPos (player, yOffset = ON_POS) {
  const { pos, world } = player
  const support = player.supportingBlock
  if (player.V.supportingBlock && support) {
    if (!(yOffset > 1.0e-5)) return support
    const block = world.blockAt(support.x, support.y, support.z)
    if (!(yOffset <= 0.5) || !block.isFenceLike) return { x: support.x, y: Math.floor(pos.y - yOffset), z: support.z }
    return support
  }
  const p = { x: Math.floor(pos.x), y: Math.floor(pos.y - yOffset), z: Math.floor(pos.z) }
  if (!player.V.supportingBlock && yOffset === ON_POS && world.blockAt(p.x, p.y, p.z).isAir) {
    if (world.blockAt(p.x, p.y - 1, p.z).isFenceLike) return { x: p.x, y: p.y - 1, z: p.z }
  }
  return p
}

function belowPos (player) {
  if (player.V.supportingBlock) return onPos(player, BELOW_MODERN)
  return { x: Math.floor(player.pos.x), y: Math.floor(player.pos.y - BELOW_LEGACY), z: Math.floor(player.pos.z) }
}

function feetBlock (player) {
  return player.world.blockAt(Math.floor(player.pos.x), Math.floor(player.pos.y), Math.floor(player.pos.z))
}

function friction (player) {
  const p = belowPos(player)
  return player.world.blockAt(p.x, p.y, p.z).friction
}

function soulSpeed (player, block) {
  return block.name === 'soul_sand' && player.V.soulSpeedBoots && player.env.bootsEnchant('soul_speed') > 0
}

function blockSpeed (player, block) {
  return soulSpeed(player, block) ? 1 : block.speedFactor
}

// Entity#getBlockSpeedFactor
function speedFactor (player) {
  if (player.abilities.flying || player.fallFlying) return 1
  const inside = feetBlock(player)
  let factor = blockSpeed(player, inside)
  const keepsOwn = inside.name === 'water' || inside.name === 'bubble_column' ||
    (!player.V.supportingBlock && inside.name === 'soul_sand')
  if (factor === 1 && !keepsOwn) {
    const p = belowPos(player)
    factor = blockSpeed(player, player.world.blockAt(p.x, p.y, p.z))
  }
  if (player.V.efficiencyAttributes) {
    const efficiency = f32(player.env.attribute('movement_efficiency', 0))
    factor = f32(factor + f32(efficiency * f32(1 - factor)))
  }
  return factor
}

function jumpFactor (player) {
  const inside = feetBlock(player).jumpFactor
  if (inside !== 1) return inside
  const p = belowPos(player)
  return player.world.blockAt(p.x, p.y, p.z).jumpFactor
}

function onClimbable (player) {
  const { world } = player
  const bx = Math.floor(player.pos.x)
  const by = Math.floor(player.pos.y)
  const bz = Math.floor(player.pos.z)
  const block = world.blockAt(bx, by, bz)
  if (player.fallFlying && player.V.glideThroughVines && block.glideThrough) return false
  if (block.climbable) return true
  if (block.isTrapdoor && (block.props.open === true || block.props.open === 'true')) {
    const below = world.blockAt(bx, by - 1, bz)
    return below.isLadder && below.props.facing === block.props.facing
  }
  return false
}

function onPowderSnowWithBoots (player) {
  return player.V.powderSnow && feetBlock(player).isPowderSnow && player.env.bootsItem() === 'leather_boots'
}

// Entity#checkSupportingBlock, 1.20+
function updateSupportingBlock (player, onGround, mx, mz) {
  if (!player.V.supportingBlock) return
  if (!onGround) {
    player.supportingBlock = null
    player.onGroundNoBlocks = false
    return
  }
  const bb = player.bb()
  const feet = new AABB(bb.minX, bb.minY - 1.0e-6, bb.minZ, bb.maxX, bb.minY, bb.maxZ)
  let found = player.world.supportingBlock(feet, player.pos)
  if (!found && !player.onGroundNoBlocks) found = player.world.supportingBlock(feet.move(-mx, 0, -mz), player.pos)
  player.supportingBlock = found
  player.onGroundNoBlocks = !found
}

module.exports = { onPos, belowPos, feetBlock, friction, speedFactor, jumpFactor, onClimbable, onPowderSnowWithBoots, updateSupportingBlock }
