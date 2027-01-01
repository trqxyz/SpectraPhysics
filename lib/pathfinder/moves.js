'use strict'
// Neighbours of a node for A*. A node is the block the feet are in plus the exact floor height, so slabs,
// stairs and carpets are walked over rather than jumped. Costs are in ticks (see costs.js).

const { COST } = require('./costs')
const { PLAYER_HEIGHT, STEP } = require('./terrain')

const JUMP = 1.25 // highest floor a jump reaches
const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]]

function node (x, y, z, floor, kind, cost, extra) {
  return {
    x, y, z, floor, kind, cost,
    dig: extra?.dig ?? [],
    place: extra?.place ?? NONE,
    door: extra?.door ?? null,
    water: !!extra?.water,
    climb: !!extra?.climb,
    gap: extra?.gap ?? 0
  }
}
const NONE = []

// the face of the floor block that points toward dx/dz: 2 north 3 south 4 west 5 east
const sideFace = (dx, dz) => dx > 0 ? 5 : dx < 0 ? 4 : dz > 0 ? 3 : 2

// the node stands on a full block: one already there or the one this move places
function standsOnFull (terrain, n) {
  if (n.floor !== n.y) return false
  for (const p of n.place) if (p[0] === n.x && p[1] === n.y - 1 && p[2] === n.z) return true
  return terrain.isSolidFull(n.x, n.y - 1, n.z)
}

function digCost (terrain, dig) {
  let ticks = 0
  for (const d of dig) ticks += terrain.digCost(d[3]) + COST.digSetup
  return ticks
}

// blocks between two heights in a column are free for the body (nothing dug)
function columnClear (terrain, x, z, from, to) {
  for (let y = Math.floor(from); y <= Math.floor(to - 1e-6); y++) {
    const t = terrain.at(x, y, z)
    if (!t || t.danger || !t.empty) return false
  }
  return true
}

// headroom above the current position for a jump of `rise`
function jumpRoom (terrain, n, rise, dig) {
  const top = n.floor + PLAYER_HEIGHT + rise
  for (let y = Math.floor(n.floor + PLAYER_HEIGHT); y <= Math.floor(top - 1e-6); y++) {
    const t = terrain.at(n.x, y, n.z)
    if (!t || t.danger) return false
    if (t.empty) continue
    if (!dig || !terrain.canDigAt(n.x, y, n.z, t)) return false
    dig.push([n.x, y, n.z, t])
  }
  return true
}

function waterNode (terrain, x, y, z) {
  const feet = terrain.at(x, y, z)
  if (!feet || !feet.water) return false
  const head = terrain.at(x, y + 1, z)
  return !!head && (head.water || head.empty) && !head.danger
}

function climbNode (terrain, x, y, z) {
  const feet = terrain.at(x, y, z)
  if (!feet || !feet.climbable) return false
  const head = terrain.at(x, y + 1, z)
  return !!head && (head.empty || head.climbable) && !head.danger
}

// where a player falling down column x/z from `fromFloor` ends up: a floor or water
function landing (terrain, x, startY, z, fromFloor, maxDrop) {
  for (let y = startY; y >= startY - 64; y--) {
    const t = terrain.at(x, y, z)
    if (!t || t.danger) return null
    if (t.water) return { y, floor: y, water: true }
    const floor = terrain.floorAt(x, y, z)
    if (floor != null) {
      if (fromFloor - floor > maxDrop + 1e-6) return null
      return { y, floor }
    }
    if (!t.empty && !t.climbable) return null
    if (t.climbable) return { y, floor: y, climb: true }
  }
  return null
}

function neighbours (n, terrain, opts, out = []) {
  const inWater = n.water
  const build = terrain.blocks > 0 && !inWater && !n.climb
  for (const [dx, dz] of CARDINAL) {
    step(n, dx, dz, terrain, opts, out, false)
    if (build) bridge(n, dx, dz, terrain, out)
  }
  for (const [dx, dz] of DIAGONAL) step(n, dx, dz, terrain, opts, out, true)
  if (opts.allowParkour && !inWater && !n.climb) {
    for (const [dx, dz] of CARDINAL) parkour(n, dx, dz, terrain, opts, out)
    for (const [dx, dz] of DIAGONAL) sideParkour(n, dx, dz, terrain, opts, out)
  }
  vertical(n, terrain, opts, out)
  if (build) pillar(n, terrain, out)
  return out
}

// walk onto a block placed in the gap ahead, clicking the side of the block we stand on
function bridge (n, dx, dz, terrain, out) {
  if (!standsOnFull(terrain, n)) return
  const x = n.x + dx
  const z = n.z + dz
  if (terrain.floorAt(x, n.y, z) != null) return
  if (!terrain.canPlaceAt(x, n.y - 1, z)) return
  if (!columnClear(terrain, x, z, n.y, n.y + PLAYER_HEIGHT)) return
  const place = [[x, n.y - 1, z, n.x, n.y - 1, n.z, sideFace(dx, dz)]]
  out.push(node(x, n.y, z, n.y, 'bridge', COST.bridge + COST.placeBlock, { place }))
}

// jump and place a block under the feet, on top of the one we stood on
function pillar (n, terrain, out) {
  if (!standsOnFull(terrain, n)) return
  if (!terrain.canPlaceAt(n.x, n.y, n.z)) return
  const head = terrain.at(n.x, n.y + 2, n.z)
  if (!head || !head.empty || head.danger || head.water) return
  const place = [[n.x, n.y, n.z, n.x, n.y - 1, n.z, 1]]
  out.push(node(n.x, n.y + 1, n.z, n.y + 1, 'pillar', COST.pillar + COST.placeBlock, { place }))
}

// through a door or gate, opening it when it is closed across the way
function doorway (n, x, z, dx, terrain, out, base) {
  if (n.floor !== n.y || n.water) return true
  const way = terrain.doorway(x, n.y, z, dx !== 0 ? 'x' : 'z')
  if (!way) return true
  if (terrain.floorUnder(x, n.y, z) !== n.y) return true
  const head = terrain.at(x, n.y + 1, z)
  if (!head || head.danger || (!head.empty && !head.door)) return true
  out.push(node(x, n.y, z, n.y, 'door', base + (way.open ? COST.door : 0), { door: way.open ? [x, n.y, z] : null }))
  return true
}

// the column between two heights is free for the body; blocks in the way go to `dig` when allowed
function clearColumn (terrain, x, z, from, to, dig) {
  const y0 = Math.floor(from)
  for (let y = y0; y <= Math.floor(to - 1e-6); y++) {
    const t = terrain.at(x, y, z)
    if (!t || t.danger) return false
    if (t.empty) continue
    if (y === y0 && y + t.top <= from + 1e-6) continue
    if (!dig || !terrain.canDigAt(x, y, z, t)) return false
    if (!dig.some(d => d[0] === x && d[1] === y && d[2] === z)) dig.push([x, y, z, t])
  }
  return true
}

function step (n, dx, dz, terrain, opts, out, diagonal) {
  const x = n.x + dx
  const z = n.z + dz
  const base = diagonal ? COST.diagonal : COST.walk

  // leaving a door cell sideways only works along the way the door lets through
  const here = terrain.at(n.x, n.y, n.z)
  if (here?.door && (diagonal || !terrain.doorway(n.x, n.y, n.z, dx !== 0 ? 'x' : 'z'))) return
  const ahead = terrain.at(x, n.y, z)
  if (ahead?.door) {
    if (!diagonal) doorway(n, x, z, dx, terrain, out, base)
    return
  }

  if (diagonal) {
    // the box clips the corner unless both sides are open
    const lo = n.floor
    if (!columnClear(terrain, n.x + dx, n.z, lo, lo + PLAYER_HEIGHT)) return
    if (!columnClear(terrain, n.x, n.z + dz, lo, lo + PLAYER_HEIGHT)) return
  }

  // into water
  for (const y of [n.y, n.y + 1]) {
    if (!waterNode(terrain, x, y, z)) continue
    if (y > n.y && !jumpRoom(terrain, n, 1, null)) continue
    if (!terrain.bodyFits(x, y, z, null)) continue
    out.push(node(x, y, z, y, 'swim', COST.swim * (diagonal ? Math.SQRT2 : 1), { water: true }))
    return
  }

  // up a block, level, or down a block; with digging the floor may be the block under a wall
  const canDig = opts.canDig && !diagonal && !n.water
  for (const y of [n.y + 1, n.y, n.y - 1]) {
    let floor = terrain.floorAt(x, y, z)
    if (floor == null && canDig) floor = terrain.floorUnder(x, y, z)
    else if (y === n.y - 1) continue // a natural lower floor is a drop, handled below
    if (floor == null) continue
    const rise = floor - n.floor
    if (rise > JUMP + 1e-6 || rise < -1.5) continue
    if (rise < -STEP - 1e-6 && y !== n.y - 1) continue
    const jump = rise > STEP + 1e-6
    if (jump && diagonal) continue
    if (jump && n.water && rise > 1 + 1e-6) continue
    const dig = canDig ? [] : null
    if (jump && !n.climb && !jumpRoom(terrain, n, rise, dig)) continue
    if (!clearColumn(terrain, x, z, floor, Math.max(floor, n.floor) + PLAYER_HEIGHT, dig)) continue
    let cost = jump ? COST.jumpUp : (rise < -STEP ? COST.dropDown : base)
    if (n.water) cost += COST.swim
    cost += terrain.floorPenalty(x, floor, z)
    if (dig) cost += digCost(terrain, dig)
    const kind = jump ? (n.climb ? 'climb' : 'jump') : (rise < -STEP ? 'drop' : 'walk')
    out.push(node(x, y, z, floor, kind, cost, { dig: (dig ?? []).sort((a, b) => b[1] - a[1]) }))
    if (!dig || dig.length === 0) return
  }

  // a climbable column next to us
  if (climbNode(terrain, x, n.y, z) && terrain.bodyFits(x, n.y, z, null)) {
    out.push(node(x, n.y, z, n.y, 'walk', base + COST.climbDown, { climb: true }))
    return
  }

  // walking off an edge
  if (n.water) return
  if (!columnClear(terrain, x, z, n.floor, n.floor + PLAYER_HEIGHT)) return
  const land = landing(terrain, x, n.y - 1, z, n.floor, opts.maxDropDown)
  if (!land) return
  if (!land.water && !terrain.bodyFits(x, land.floor, z, null)) return
  const fall = n.floor - land.floor
  if (fall <= STEP + 1e-6) return
  out.push(node(x, land.y, z, land.floor, 'drop', base + COST.fallTick * fall + 1, { water: land.water, climb: land.climb }))
}

// sprint-jump onto a block that is not straight ahead: [blocks along x, blocks along z] of the landing
const SIDE_JUMPS = [[2, 1], [1, 2], [2, 2], [3, 1], [1, 3]]
const LONG_SIDE_JUMPS = [...SIDE_JUMPS, [3, 2], [2, 3]]
function sideParkour (n, dx, dz, terrain, opts, out) {
  const top = n.floor + PLAYER_HEIGHT + 1.25
  // a drop right at the corner is what makes the jump necessary; with a floor there walking is as good
  if (terrain.floorAt(n.x + dx, n.y, n.z + dz) != null) return
  if (!columnClear(terrain, n.x, n.z, n.floor + PLAYER_HEIGHT, top)) return
  for (const [a, b] of opts.allowLongParkour ? LONG_SIDE_JUMPS : SIDE_JUMPS) {
    const lx = n.x + dx * a
    const lz = n.z + dz * b
    const length = Math.hypot(a, b)
    for (const y of [n.y, n.y - 1, n.y + 1]) {
      const floor = terrain.floorAt(lx, y, lz)
      if (floor == null) continue
      const rise = floor - n.floor
      if (rise > 1 + 1e-6 || rise < -2) continue
      if (!terrain.bodyFits(lx, floor, lz, null) || !sweepClear(terrain, n, dx, dz, a, b, floor, top)) continue
      out.push(node(lx, y, lz, floor, 'parkour', COST.walk * length + COST.parkourGap * length, { gap: Math.round(length) - 1 }))
      break
    }
  }
}

// every column the body passes over on the straight line to the landing is free, and none has a floor to walk on
function sweepClear (terrain, n, dx, dz, a, b, floor, top) {
  const length = Math.hypot(a, b)
  const reach = 0.3 * (a + b) / length // half the body's width measured across the line
  let bridged = true
  for (let i = 0; i <= a; i++) {
    for (let j = 0; j <= b; j++) {
      if ((i === 0 && j === 0)) continue
      // distance from the centre line to the nearest corner of the cell
      const off = Math.abs(i * b - j * a) / length - (a + b) / (2 * length)
      if (off > reach) continue
      const landing = i === a && j === b
      if (!columnClear(terrain, n.x + dx * i, n.z + dz * j, landing ? floor : Math.min(floor, n.floor), top)) {
        // a lower step may fill the column up to its own floor, never above the one we start from
        if (landing || !columnClear(terrain, n.x + dx * i, n.z + dz * j, n.floor, top)) return false
      }
      if (!landing && terrain.floorAt(n.x + dx * i, n.y, n.z + dz * j) == null) bridged = false
    }
  }
  return !bridged
}

// sprint-jump over a gap of one or two blocks (three with allowLongParkour)
function parkour (n, dx, dz, terrain, opts, out) {
  const maxGap = opts.allowLongParkour ? 3 : 2
  const top = n.floor + PLAYER_HEIGHT + 1.25
  for (let g = 1; g <= maxGap; g++) {
    const gx = n.x + dx * g
    const gz = n.z + dz * g
    // the gap column must be open from below the feet to above the jump
    if (terrain.floorAt(gx, n.y, gz) != null || terrain.floorAt(gx, n.y + 1, gz) != null) return
    if (!columnClear(terrain, gx, gz, n.floor, top)) return
    if (!columnClear(terrain, n.x, n.z, n.floor + PLAYER_HEIGHT, top)) return
    const lx = n.x + dx * (g + 1)
    const lz = n.z + dz * (g + 1)
    for (const y of [n.y, n.y - 1, n.y + 1]) {
      const floor = terrain.floorAt(lx, y, lz)
      if (floor == null) continue
      const rise = floor - n.floor
      if (rise > 1 + 1e-6 && g > 1) continue
      if (rise > JUMP - 0.25 || rise < -2) continue
      if (!terrain.bodyFits(lx, floor, lz, null) || !columnClear(terrain, lx, lz, floor, top)) continue
      // only worth it when walking around or dropping in is not an option: the gap is deep or dangerous
      const below = landing(terrain, gx, n.y - 1, gz, n.floor, opts.maxDropDown)
      if (below && !below.water && n.floor - below.floor <= 1) return
      out.push(node(lx, y, lz, floor, 'parkour', COST.walk * (g + 1) + COST.parkourGap * g, { gap: g }))
      return
    }
  }
}

function vertical (n, terrain, opts, out) {
  // climbing
  if (climbNode(terrain, n.x, n.y + 1, n.z) || (n.climb && terrain.at(n.x, n.y + 1, n.z)?.climbable)) {
    if (terrain.bodyFits(n.x, n.y + 1, n.z, null)) out.push(node(n.x, n.y + 1, n.z, n.y + 1, 'climb', COST.climbUp, { climb: true }))
  }
  if (n.climb || climbNode(terrain, n.x, n.y - 1, n.z)) {
    if (climbNode(terrain, n.x, n.y - 1, n.z)) {
      out.push(node(n.x, n.y - 1, n.z, n.y - 1, 'climb', COST.climbDown, { climb: true }))
    } else if (n.climb) {
      const floor = terrain.floorAt(n.x, n.y - 1, n.z)
      if (floor != null) out.push(node(n.x, n.y - 1, n.z, floor, 'climb', COST.climbDown))
    }
  }

  // swimming up and down
  if (n.water) {
    if (waterNode(terrain, n.x, n.y + 1, n.z)) out.push(node(n.x, n.y + 1, n.z, n.y + 1, 'swim', COST.swim, { water: true }))
    if (waterNode(terrain, n.x, n.y - 1, n.z)) out.push(node(n.x, n.y - 1, n.z, n.y - 1, 'swim', COST.swim, { water: true }))
    return
  }

  // digging the floor away and dropping onto the block below it
  if (opts.canDig && !n.climb && !n.place.length && n.floor === Math.floor(n.floor)) {
    const below = terrain.at(n.x, n.y - 1, n.z)
    if (!below || below.empty || !terrain.canDigAt(n.x, n.y - 1, n.z, below)) return
    const floor = terrain.floorAt(n.x, n.y - 1, n.z)
    const under = terrain.at(n.x, n.y - 2, n.z)
    if (floor != null || !under || under.empty || under.danger || under.water || under.top < 1) return
    const dig = [[n.x, n.y - 1, n.z, below]]
    out.push(node(n.x, n.y - 1, n.z, n.y - 1, 'dig-down', COST.dropDown + digCost(terrain, dig), { dig }))
  }
}

module.exports = { neighbours, waterNode, climbNode }
