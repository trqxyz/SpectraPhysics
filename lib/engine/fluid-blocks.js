'use strict'

// Which blocks stop a current and which faces are solid, by block name and collision shape. Checked against every
// block state of the vanilla clients 1.20.4 - 26.4.1.

// solid without having a collision shape (in some or all states)
const BLOCKS = /(_fence_gate|_pressure_plate|_sign|_banner|_wall)$|^(dead_\w*coral\w*|sculk_vein|moving_piston)$/
// have a collision shape and still let the current through
const LETS_THROUGH = /(candle|carpet|(?<!piston)_head|_skull|azalea|copper_golem_statue)$|^(potted_\w+|big_dripleaf|chorus_flower|chorus_plant|cocoa|comparator|repeater|end_rod|flower_pot|heavy_core|ice_crystal|ladder|lily_pad|pitcher_crop|scaffolding|sea_pickle|shelf_mushroom|snow)$/

// BlockState#blocksMotion, later the tag blocks_fluid_flow
const blocksCurrent = (name, shapes) => BLOCKS.test(name) || (shapes.length > 0 && !LETS_THROUGH.test(name))

// blocks whose support shape is not their collision shape
const ALWAYS_STURDY = new Set(['soul_sand', 'mud'])
const NEVER_STURDY = /(_leaves|^chorus_flower|^scaffolding)$/

// BlockState#isFaceSturdy for a side; axis 0 is x, 2 is z, end is 0 for the smaller coordinate and 1 for the larger
function sturdySide (name, props, shapes, axis, end) {
  if (ALWAYS_STURDY.has(name) || (name === 'snow' && Number(props.layers) === 8)) return true
  return !NEVER_STURDY.test(name) && coversSide(shapes, axis, end)
}

function coversSide (shapes, axis, end) {
  const across = axis === 0 ? 2 : 0
  const touching = shapes.filter(s => end ? s[axis + 3] === 1 : s[axis] === 0)
  if (touching.length === 0) return false
  const cuts = (i) => [...new Set([0, 1, ...touching.flatMap(s => [s[i], s[i + 3]])])].filter(v => v >= 0 && v <= 1).sort((a, b) => a - b)
  const us = cuts(across)
  const vs = cuts(1)
  for (let i = 1; i < us.length; i++) {
    for (let j = 1; j < vs.length; j++) {
      const u = (us[i - 1] + us[i]) / 2
      const v = (vs[j - 1] + vs[j]) / 2
      if (!touching.some(s => s[across] < u && s[across + 3] > u && s[1] < v && s[4] > v)) return false
    }
  }
  return true
}

module.exports = { blocksCurrent, sturdySide }
