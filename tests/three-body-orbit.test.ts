import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDotDisplay, dotRadius } from '../src/run/three-body-display.ts'
import { advanceOrbit, createOrbit, initialBodies, isolatedPair } from '../src/run/three-body-orbit.ts'

function randomStream(seed: number) {
  return () => {
    seed = (Math.imul(1_664_525, seed) + 1_013_904_223) >>> 0
    return seed / 2 ** 32
  }
}

test('Three-body trajectory changes with the random seed and is reproducible for the same seed', () => {
  const sample = (seed: number) => {
    const orbit = createOrbit(randomStream(seed))
    for (let i = 0; i < 900; i++) advanceOrbit(orbit)
    return orbit
  }
  assert.deepEqual(sample(24), sample(24))
  assert.notDeepEqual(sample(24).bodies, sample(97).bodies)
})

test('Trajectory opening stays within view, initial velocity perturbation is bounded, and total momentum is zero', () => {
  for (let seed = 0; seed < 32; seed++) {
    const orbit = createOrbit(randomStream(seed))
    assert.ok(orbit.gravity >= .9 && orbit.gravity <= 1.1)
    assert.ok(Math.abs(orbit.bodies.reduce((sum, body) => sum + body.vx, 0)) < 1e-12)
    assert.ok(Math.abs(orbit.bodies.reduce((sum, body) => sum + body.vy, 0)) < 1e-12)

    orbit.bodies.forEach(({ vx, vy }, index) => {
      assert.ok(Math.abs(vx - initialBodies[index].vx) <= .201)
      assert.ok(Math.abs(vy - initialBodies[index].vy) <= .201)
    })
    for (let i = 0; i < 900; i++) {
      advanceOrbit(orbit)
      assert.ok(orbit.bodies.every(({ x, y }) => Math.hypot(x, y) < 2.6))
    }
  }
})

test('Only a pair that is clearly close and far from the third body is recognized as an isolated binary', () => {
  assert.equal(isolatedPair(initialBodies), undefined)
  const bodies = initialBodies.map((body, index) => ({ ...body, x: [0, .5, 2][index], y: 0 }))
  assert.equal(isolatedPair(bodies), 0)
})

test('When raw positions swap in one frame, displayed positions orbit over time and keep their spacing', () => {
  for (const frameMs of [10, 20, 50]) {
    const project = createDotDisplay()
    const stepMs = Math.min(frameMs, 20)
    project([{ x: 10, y: 9 }, { x: 14, y: 9 }, { x: 21, y: 15 }], 0)
    for (let time = stepMs; time <= 200; time += stepMs) {
      const [a, b] = project([{ x: 14, y: 9 }, { x: 10, y: 9 }, { x: 21, y: 15 }], frameMs)
      const angle = Math.atan2(b.y - a.y, b.x - a.x)
      assert.ok(Math.abs(angle - Math.PI * time / 200) < 1e-9)
      assert.ok(Math.hypot(b.x - a.x, b.y - a.y) - 2 * dotRadius > .6)
    }
  }
})

test('During a close three-body encounter and dropped frames, final displayed positions are rate-limited per frame and spheres do not intersect', () => {
  const orbit = createOrbit(randomStream(166))
  const display = createDotDisplay()
  let previous = display(orbit.bodies.map(({ x, y }) => ({ x: 12 + 7.5 * x, y: 9 + 7.5 * y })), 0)
  let scale = 7.5
  for (let frame = 0; frame < 1_200; frame++) {
    const droppedFrame = frame % 19 === 0
    const steps = droppedFrame ? 13 : 4 + frame % 2
    const elapsed = droppedFrame ? 50 : 1_000 / 60
    for (let i = 0; i < steps; i++) advanceOrbit(orbit)
    scale = Math.min(7.5, scale + .08, ...orbit.bodies.map(({ x, y }) => Math.min(10 / Math.abs(x), 7 / Math.abs(y))))
    const displayed = display(orbit.bodies.map(({ x, y }) => ({ x: 12 + scale * x, y: 9 + scale * y })), elapsed)
    displayed.forEach((point, i) => assert.ok(Math.hypot(point.x - previous[i].x, point.y - previous[i].y) <= .721))
    for (const fraction of [.25, .5, .75, 1]) {
      const positions = displayed.map(({ x, y }, i) => ({
        x: previous[i].x + (x - previous[i].x) * fraction,
        y: previous[i].y + (y - previous[i].y) * fraction,
      }))
      for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
        assert.ok(Math.hypot(positions[a].x - positions[b].x, positions[a].y - positions[b].y) >= 2 * dotRadius + .34)
      }
    }
    previous = displayed
  }
})
