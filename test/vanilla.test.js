'use strict'
// test/vanilla.json holds fingerprints of Mojang's own LocalPlayer walking, swimming, climbing and sneaking through
// random scenes, one set per client version. The engine has to produce the same ticks bit for bit.

const test = require('node:test')
const assert = require('node:assert/strict')
const { runScene } = require('./scenes')
const { digest } = require('./vanilla-digest')
const recorded = require('./vanilla.json')

for (const [version, scenes] of Object.entries(recorded)) {
  test(`moves exactly like the ${version} client`, () => {
    for (const [kind, seed, ticks, hash, marks] of scenes) {
      const ours = digest(runScene(version, kind, seed).ticks)
      assert.deepEqual(ours.marks, marks, `${kind} scene ${seed}: positions every 40 ticks`)
      assert.equal(ours.ticks, ticks)
      assert.equal(ours.hash, hash, `${kind} scene ${seed}`)
    }
  })
}
