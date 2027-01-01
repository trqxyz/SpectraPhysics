'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { makeWorld } = require('./helpers')
const WorldView = require('../lib/engine/world')
const { Terrain } = require('../lib/pathfinder/terrain')
const { AStar } = require('../lib/pathfinder/astar')
const goals = require('../lib/pathfinder/goals')

function plan (setup, start, goal, options = {}) {
  const w = makeWorld('1.21.4')
  w.fill(-20, 63, -20, 20, 63, 20, 'stone')
  setup(w)
  const opts = { canDig: false, allowParkour: true, maxDropDown: 3, tickTimeout: 2000, thinkTimeout: 4000, maxNodes: 200000, ...options }
  const terrain = new Terrain(new WorldView(w.bot), opts)
  const node = { x: start[0], y: start[1], z: start[2], floor: terrain.floorAt(start[0], start[1], start[2]), dig: [] }
  return new AStar(node, goal, terrain, opts).compute()
}

const kinds = (r) => r.path.map(n => n.kind)

test('walks around a wall instead of through it', () => {
  const r = plan(w => w.fill(2, 64, -10, 2, 66, 10, 'stone'), [0, 64, 0], new goals.GoalBlock(4, 64, 0))
  assert.equal(r.status, 'success')
  assert.ok(r.path.every(n => n.dig.length === 0))
  assert.ok(r.path.some(n => Math.abs(n.z) >= 10))
})

test('tunnels through a wall it cannot walk around', () => {
  const r = plan(w => w.fill(2, 64, -20, 2, 66, 20, 'stone'), [0, 64, 0], new goals.GoalBlock(4, 64, 0), { canDig: true })
  assert.equal(r.status, 'success')
  assert.deepEqual(r.path.find(n => n.dig.length).dig.map(d => d[1]), [65, 64])
})

test('jumps up a block and steps up slabs without jumping', () => {
  const up = plan(w => w.fill(2, 64, -20, 20, 64, 20, 'stone'), [0, 64, 0], new goals.GoalBlock(4, 65, 0))
  assert.ok(kinds(up).includes('jump'))
  const slabs = plan(w => {
    w.fill(2, 64, -20, 20, 64, 20, 'smooth_stone_slab', { type: 'bottom', waterlogged: false })
    w.fill(4, 64, -20, 20, 64, 20, 'stone')
  }, [0, 64, 0], new goals.GoalBlock(6, 65, 0))
  assert.equal(slabs.status, 'success')
  assert.ok(!kinds(slabs).includes('jump'))
})

test('climbs a ladder, jumps a lava gap, crosses water', () => {
  const ladder = plan(w => {
    w.fill(3, 64, -20, 3, 70, 20, 'stone')
    w.fill(2, 64, 0, 2, 70, 0, 'ladder', { facing: 'west', waterlogged: false })
  }, [0, 64, 0], new goals.GoalBlock(3, 71, 0))
  assert.equal(ladder.status, 'success')
  assert.ok(kinds(ladder).filter(k => k === 'climb').length >= 6)

  const lava = plan(w => w.fill(2, 63, -20, 3, 63, 20, 'lava'), [0, 64, 0], new goals.GoalBlock(6, 64, 0))
  assert.ok(kinds(lava).includes('parkour'))

  const water = plan(w => w.fill(2, 60, -20, 10, 63, 20, 'water'), [0, 64, 0], new goals.GoalBlock(12, 64, 0))
  assert.equal(water.status, 'success')
  assert.ok(kinds(water).includes('swim'))
})

test('jumps to single blocks that are not straight ahead, never through a wall', () => {
  const hop = (w) => { w.fill(1, 63, -20, 20, 63, 20, 'air'); w.set(3, 63, 1, 'stone'); w.set(6, 63, 0, 'stone') }
  const r = plan(hop, [0, 64, 0], new goals.GoalBlock(6, 64, 0))
  assert.equal(r.status, 'success')
  assert.deepEqual(r.path.slice(-2).map(n => n.kind), ['parkour', 'parkour'])
  const walled = plan(w => { hop(w); w.fill(1, 64, -20, 1, 67, 20, 'stone') }, [0, 64, 0], new goals.GoalBlock(6, 64, 0))
  assert.equal(walled.status, 'noPath')
})

test('never steps into lava or onto magma', () => {
  const r = plan(w => {
    w.fill(2, 63, -20, 2, 63, 20, 'magma_block')
    w.fill(3, 63, -20, 3, 63, 20, 'lava')
  }, [0, 64, 0], new goals.GoalBlock(6, 64, 0), { allowParkour: false })
  assert.notEqual(r.status, 'success')
})

test('digs straight down to a level', () => {
  const r = plan(w => w.fill(-20, 50, -20, 20, 63, 20, 'stone'), [0, 64, 0], new goals.GoalY(60), { canDig: true })
  assert.equal(r.status, 'success')
  assert.equal(r.path.at(-1).y, 60)
})

function planWithBlocks (setup, start, goal, blocks, options = {}) {
  const w = makeWorld('1.21.4')
  w.fill(-20, 63, -20, 20, 63, 20, 'stone')
  setup(w)
  const opts = { canDig: false, allowParkour: false, maxDropDown: 3, tickTimeout: 2000, thinkTimeout: 4000, maxNodes: 200000, ...options }
  const terrain = new Terrain(new WorldView(w.bot), opts)
  terrain.blocks = blocks
  const node = { x: start[0], y: start[1], z: start[2], floor: terrain.floorAt(start[0], start[1], start[2]), dig: [] }
  return new AStar(node, goal, terrain, opts).compute()
}

test('bridges a chasm it cannot walk around, clicking the side of the floor', () => {
  const chasm = (w) => w.fill(2, 0, -20, 6, 63, 20, 'air')
  const r = planWithBlocks(chasm, [0, 64, 0], new goals.GoalBlock(8, 64, 0), 64)
  assert.equal(r.status, 'success')
  const bridges = r.path.filter(n => n.kind === 'bridge')
  assert.equal(bridges.length, 5)
  // every block is placed against the one before it, on the face pointing along +x
  for (const n of bridges) {
    const [tx, ty, tz, ax, ay, az, face] = n.place[0]
    assert.deepEqual([tx, ty, tz], [n.x, 63, n.z])
    assert.deepEqual([ax, ay, az], [n.x - 1, 63, n.z])
    assert.equal(face, 5)
  }
  // without blocks there is no way over
  assert.notEqual(planWithBlocks(chasm, [0, 64, 0], new goals.GoalBlock(8, 64, 0), 0).status, 'success')
  // and with too few the path stops short
  assert.notEqual(planWithBlocks(chasm, [0, 64, 0], new goals.GoalBlock(8, 64, 0), 3).status, 'success')
})

test('pillars straight up to a goal in the air', () => {
  const r = planWithBlocks(() => {}, [0, 64, 0], new goals.GoalBlock(0, 68, 0), 64)
  assert.equal(r.status, 'success')
  assert.deepEqual(kinds(r), ['pillar', 'pillar', 'pillar', 'pillar'])
  r.path.forEach((n, i) => assert.deepEqual(n.place[0], [0, 64 + i, 0, 0, 63 + i, 0, 1]))
})

test('builds up and across over open air: pillars and bridges make the staircase', () => {
  const r = planWithBlocks(w => w.fill(1, 0, -20, 20, 63, 20, 'air'), [0, 64, 0], new goals.GoalBlock(4, 67, 0), 64)
  assert.equal(r.status, 'success')
  const k = kinds(r)
  assert.equal(k.filter(x => x === 'pillar').length, 3)
  assert.equal(k.filter(x => x === 'bridge').length, 4)
  // every block is clicked against a block that is already there or placed earlier on the path
  const placed = new Set()
  for (const n of r.path) {
    for (const [tx, ty, tz, ax, ay, az] of n.place) {
      assert.ok(ax <= 0 || placed.has(`${ax},${ay},${az}`), `support ${ax},${ay},${az}`)
      placed.add(`${tx},${ty},${tz}`)
    }
  }
})

test('prefers walking around over building when the detour is short', () => {
  const r = planWithBlocks(w => w.fill(2, 0, -3, 3, 63, 3, 'air'), [0, 64, 0], new goals.GoalBlock(5, 64, 0), 64)
  assert.equal(r.status, 'success')
  assert.ok(r.path.every(n => !n.place.length))
})

test('opens a closed wooden door, never an iron one', () => {
  const wall = (door) => (w) => {
    w.fill(2, 64, -20, 2, 66, 20, 'stone')
    w.set(2, 64, 0, door, { facing: 'east', half: 'lower', hinge: 'left', open: false, powered: false })
    w.set(2, 65, 0, door, { facing: 'east', half: 'upper', hinge: 'left', open: false, powered: false })
  }
  const r = plan(wall('oak_door'), [0, 64, 0], new goals.GoalBlock(4, 64, 0))
  assert.equal(r.status, 'success')
  const through = r.path.find(n => n.kind === 'door')
  assert.deepEqual(through.door, [2, 64, 0])
  assert.notEqual(plan(wall('iron_door'), [0, 64, 0], new goals.GoalBlock(4, 64, 0)).status, 'success')
})

test('opens a fence gate and walks through an open one', () => {
  const fence = (open) => (w) => {
    w.fill(2, 64, -20, 2, 64, 20, 'oak_fence', { east: false, west: false, north: true, south: true, waterlogged: false })
    w.set(2, 64, 0, 'oak_fence_gate', { facing: 'east', in_wall: false, open, powered: false })
  }
  const closed = plan(fence(false), [0, 64, 0], new goals.GoalBlock(4, 64, 0))
  assert.equal(closed.status, 'success')
  assert.deepEqual(closed.path.find(n => n.door)?.door, [2, 64, 0])
  const open = plan(fence(true), [0, 64, 0], new goals.GoalBlock(4, 64, 0))
  assert.equal(open.status, 'success')
  assert.ok(!open.path.some(n => n.door))
})

test('keeps away from lava and from hostile mobs when there is room', () => {
  const lavaSide = (w) => w.fill(-20, 63, 1, 20, 63, 1, 'lava')
  const r = plan(lavaSide, [-6, 64, 0], new goals.GoalBlock(6, 64, 0))
  assert.equal(r.status, 'success')
  assert.ok(r.path.slice(1, -2).every(n => n.z <= -1), 'walks a row away from the lava')

  const w = makeWorld('1.21.4')
  w.fill(-20, 63, -20, 20, 63, 20, 'stone')
  const opts = { canDig: false, allowParkour: false, maxDropDown: 3, tickTimeout: 2000, thinkTimeout: 4000, maxNodes: 200000 }
  const terrain = new Terrain(new WorldView(w.bot), opts)
  terrain.threats = [{ x: 0.5, y: 64, z: 0.5, radius: 6, weight: 30 }]
  const start = { x: -8, y: 64, z: 0, floor: 64, dig: [] }
  const around = new AStar(start, new goals.GoalBlock(8, 64, 0), terrain, opts).compute()
  assert.equal(around.status, 'success')
  assert.ok(Math.max(...around.path.map(n => Math.abs(n.z))) >= 3, 'swings wide of the mob')
})
