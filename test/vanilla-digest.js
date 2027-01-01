'use strict'
// A short fingerprint of a run: every position, speed, flag, pose and fall distance of every tick, plus a few
// readable positions that show where a mismatch begins.

const { createHash } = require('crypto')

function digest (ticks) {
  const hash = createHash('sha1')
  const numbers = new Float64Array(7)
  const marks = []
  ticks.forEach((t, i) => {
    numbers.set(t.n)
    numbers[6] = t.fall
    for (let k = 0; k < 7; k++) if (numbers[k] === 0) numbers[k] = 0 // -0 and 0 are the same place
    hash.update(Buffer.from(numbers.buffer)).update(t.f + t.pose)
    if (i % 40 === 39) marks.push(t.n.slice(0, 3))
  })
  return { ticks: ticks.length, hash: hash.digest('hex').slice(0, 16), marks }
}

module.exports = { digest }
