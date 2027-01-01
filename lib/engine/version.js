'use strict'
// Client behaviour that changed between 1.16.5 and 26.x, keyed by protocol number
// ("1.21.3" is 768, the same as 1.21.2).

const { TRIG } = require('./mth')

const PV = {
  '1.16.5': 754,
  '1.17': 755,
  '1.18.2': 758,
  '1.19.4': 762,
  '1.20': 763,
  '1.20.2': 764,
  '1.20.5': 766,
  '1.21': 767,
  '1.21.2': 768,
  '1.21.4': 769,
  '1.21.5': 770,
  '1.21.6': 771,
  '1.21.9': 773,
  '1.21.11': 774,
  '26.1': 775,
  '26.2': 776,
  '26.3': 777,
  '26.4': 778
}

function versionFlags (registry) {
  const pv = registry.version.version
  const at = (name) => pv >= PV[name]
  return {
    protocol: pv,
    name: registry.version.minecraftVersion,

    // connection
    configPhase: at('1.20.2'),
    movementFlags: at('1.21.2'),
    tickEnd: at('1.21.2'),
    playerInputPacket: at('1.21.2'),
    shiftInInput: at('1.21.6'),
    clientLoaded: at('1.21.4'),
    posRotBeforeConfirm: pv === PV['1.21.2'],
    relativeTeleportVelocity: at('1.21.2'),
    lpVelocity: at('1.21.9'),
    pointThree: !at('1.18.2'), // position is only reported after moving 0.03 (later 0.0002)

    // input
    inputModel: at('1.21.5') ? 'modern' : 'legacy',
    floatSqrt: !at('1.17'),
    normalizeEpsilon: at('1.21.2') ? Math.fround(1.0e-5) : 1.0e-4,
    trig: at('26.4') ? TRIG.rounded : (at('1.21.11') ? TRIG.double : TRIG.float),
    horizontalThreshold: at('1.21.5'), // tiny horizontal speed is cut by length, not per axis

    // movement
    posFromBoundingBox: !at('1.17'),
    epsilonCollisionFlags: at('1.18.2'),
    keepsXOnCornerCollision: !at('1.18.2'), // 1.14 - 1.18.1 bug
    modernMoveThreshold: at('1.21.2'),
    modernStepUp: at('1.21'),
    supportingBlock: at('1.20'),
    edgeCheck: at('1.21.5') ? 'modern' : (at('1.21') ? 'box' : 'legacy'), // how sneaking looks for a drop
    minorCollision: at('1.18.2'),
    fallDistanceDouble: at('1.21.5'),
    fallDistanceFloatStep: at('1.18.2'), // the distance of one move is rounded to float before it is added
    clientFallDistance: pv !== PV['1.21.4'], // 1.21.4 counts falls on the server only
    fallRay: at('1.18.2') && !at('26.4'), // a long fall through climbable blocks, webs or water forgets its height
    fallRayLimit: at('1.21.9') ? 8 : 0,
    flyingForgetsFallFirst: at('1.21.2'), // flying clears the fall before the move, not after it
    eyeInWaterOffset: !at('1.20.5'), // eyes used to be tested 1/9 of a block lower
    restitution: at('26.2'), // one bounce rule for walls and floors (Entity#restituteMovementAfterCollisions)
    bounceNeedsMoreThanGravity: at('26.3'), // landing at exactly the speed of gravity no longer bounces

    // sprinting
    sprintModel: at('1.21.5') ? 'modern' : 'legacy',
    sprintAllowedWhileFlyingInWater: at('1.21.9'),
    noSprintStartWhileGliding: at('1.19.4'),
    sprintStopsWhenSlow: pv === PV['1.21.4'],
    flightTakeoffJumps: at('1.20.5'),

    // speed
    speedIgnoresSlipperyBelowDefault: at('26.2'), // no speed boost on blocks with friction under 0.6
    gravityAfterMove: at('1.21.2'), // slow falling looks at the speed left after the move
    dragModifiers: at('26.2'), // friction_modifier, air_drag_modifier and bounciness attributes
    flyingSpeedLive: at('1.19.4'),
    airSprintFloatSum: at('1.18.2'),
    attributes2005: at('1.20.5'),
    efficiencyAttributes: at('1.21'), // movement_efficiency / water_movement_efficiency
    soulSpeedBoots: pv >= 751 && !at('1.21'),
    jumpDoubleSprintBoost: at('1.20.5'),
    jumpKeepsHigherY: at('1.21.2'),

    // world interaction
    blockEffectsAfterTravel: at('1.21.2'),
    blockEffectsPerAxis: at('1.21.5'),
    bubbleSurfaceByShape: at('1.21.5'), // the top of a bubble column: nothing solid or wet above, before only air
    insideBlockDeflate: at('1.19.4') ? 1.0e-5 : 0.001,
    fluidRecheckInMove: pv !== PV['1.21.4'] && !at('26.4'),
    stepOnAfterTravel: at('1.21.2'),
    fluidInteraction: at('26.1'), // one pass over water and lava, also used by the recheck in move
    fluidCameraHeight: at('26.3'), // eyes under a solid ceiling are inside a source block up to its top
    fluidTrackers: at('26.4'), // currents are summed, eyes count in the same tick, no recheck in move
    jumpOutNeedsInput: at('26.4'), // leaving a fluid over an edge takes a held jump or swimming
    swimmingNeedsFeetInWater: at('1.17'),
    powderSnow: at('1.17'),

    // elytra, riptide, world border
    elytraDoubleCos: at('1.18.2'), // Math.cos instead of the float table for the pitch
    slowFallDistanceCheck: at('1.19.4'),
    borderLerpTicks: at('1.21.9'),
    glideStopsOnClimbable: at('1.21.5'),
    glideNeedsNoLava: at('26.3'),
    glideThroughVines: at('1.21.11'),

    // vehicles
    moveVehicleOnGround: at('1.21.2')
  }
}

module.exports = { versionFlags, PV }
