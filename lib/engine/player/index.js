'use strict'
// One client tick of the local player: LocalPlayer#aiStep -> Player#aiStep -> LivingEntity#aiStep -> travel.

const { f32 } = require('../mth')
const pose = require('./pose')
const { readKeys } = require('./input')
const { updateFluids } = require('./fluids')
const { travel, handleJump, jumpFromGround } = require('./travel')
const { applyEffectsAfterTravel } = require('./effects')
const { pushByEntities } = require('./push')
const { onClimbable } = require('./blocks')
const { rocketBoost } = require('./glide')

const F_002 = f32(0.02)
const F_004 = f32(0.04)
const F_1EM5 = f32(1.0e-5)
const LEGACY_AIR_SPRINT = f32(F_002 + 0.005999999865889549)
const AIR_SPRINT = f32(F_002 + f32(0.006))
const STEP = f32(0.6)

const DEFAULT_ENV = {
  attribute: (name, fallback) => fallback,
  movementSpeed: (sprinting) => sprinting ? 0.13 : 0.1,
  effect: () => null,
  bootsEnchant: () => 0,
  bootsItem: () => null,
  food: () => 20,
  usingItem: () => false,
  gameMode: () => 'survival',
  ultraWarm: () => false,
  canGlide: () => false,
  nearbyEntities: () => []
}

class PlayerPhysics {
  constructor (world, V, env = {}) {
    this.world = world
    this.V = V
    this.env = { ...DEFAULT_ENV, ...env }
    const player = this
    this.collisionContext = {
      get bottom () { return player.pos.y },
      get x () { return player.pos.x },
      get z () { return player.pos.z },
      get fallDistance () { return player.fallDistance },
      get walksOnPowderSnow () { return player.V.powderSnow && player.env.bootsItem() === 'leather_boots' },
      get descending () { return player.input.shift }
    }
    this.reset()
  }

  reset () {
    this.pos = { x: 0, y: 0, z: 0 }
    this.vel = { x: 0, y: 0, z: 0 }
    this.yRot = 0
    this.xRot = 0
    this.pose = 'standing'
    this.onGround = false
    this.horizontalCollision = false
    this.minorHorizontalCollision = false
    this.verticalCollision = false
    this.fallDistance = 0
    this.sprinting = false
    this.swimming = false
    this.riding = false
    this.noJumpDelay = 0
    this.jumpTriggerTime = 0
    this.sprintTriggerTime = 0
    this.legacyFlyingSpeed = F_002
    this.stuck = null
    this.wasTouchingWater = false
    this.fluidHeight = { water: 0, lava: 0 }
    this.eyeInWater = false
    this.wasEyeInWater = false
    this.firstTick = true
    this.supportingBlock = null
    this.onGroundNoBlocks = false
    this.movesThisTick = []
    this.tickStart = { x: 0, y: 0, z: 0 }
    this.abilities = { invulnerable: false, flying: false, mayfly: false, instabuild: false, flyingSpeed: f32(0.05), walkingSpeed: f32(0.1) }
    this.input = { left: 0, forward: 0, forwardKey: 0, jumping: false, shift: false, keys: {} }
    this.xxa = 0
    this.zza = 0
    this.events = { abilitiesChanged: false, startFallFlying: false }
    this.fallFlying = false
    this.autoSpin = false
    this.autoSpinTicks = 0
    this.rockets = 0
  }

  // an independent copy for looking ahead: same world and environment, own state
  clone () {
    return new PlayerPhysics(this.world, this.V, this.env).copyFrom(this)
  }

  // copies the state of another player field by field (much cheaper than structuredClone, and lets a
  // look-ahead reuse one copy instead of allocating a new one per prediction)
  copyFrom (o) {
    this.pos = { x: o.pos.x, y: o.pos.y, z: o.pos.z }
    this.vel = { x: o.vel.x, y: o.vel.y, z: o.vel.z }
    this.yRot = o.yRot
    this.xRot = o.xRot
    this.pose = o.pose
    this.onGround = o.onGround
    this.horizontalCollision = o.horizontalCollision
    this.minorHorizontalCollision = o.minorHorizontalCollision
    this.verticalCollision = o.verticalCollision
    this.fallDistance = o.fallDistance
    this.sprinting = o.sprinting
    this.swimming = o.swimming
    this.riding = o.riding
    this.noJumpDelay = o.noJumpDelay
    this.jumpTriggerTime = o.jumpTriggerTime
    this.sprintTriggerTime = o.sprintTriggerTime
    this.legacyFlyingSpeed = o.legacyFlyingSpeed
    this.stuck = o.stuck
    this.wasTouchingWater = o.wasTouchingWater
    this.fluidHeight = { water: o.fluidHeight.water, lava: o.fluidHeight.lava }
    this.eyeInWater = o.eyeInWater
    this.wasEyeInWater = o.wasEyeInWater
    this.firstTick = o.firstTick
    this.supportingBlock = o.supportingBlock && { x: o.supportingBlock.x, y: o.supportingBlock.y, z: o.supportingBlock.z }
    this.onGroundNoBlocks = o.onGroundNoBlocks
    this.movesThisTick = []
    this.tickStart = { x: o.tickStart.x, y: o.tickStart.y, z: o.tickStart.z }
    this.abilities = { ...o.abilities }
    this.input = { ...o.input, keys: { ...o.input.keys } }
    this.xxa = o.xxa
    this.zza = o.zza
    this.events = { ...o.events }
    this.fallFlying = o.fallFlying
    this.autoSpin = o.autoSpin
    this.autoSpinTicks = o.autoSpinTicks
    this.rockets = o.rockets
    for (const key of Object.keys(o)) {
      if (!(key in this)) this[key] = o[key] !== null && typeof o[key] === 'object' ? structuredClone(o[key]) : o[key]
    }
    return this
  }

  height () { return pose.POSES[this.pose].height }
  eyeHeight () { return pose.POSES[this.pose].eye }
  bbAt (x, y, z) { return pose.boxFor(this.pose, x, y, z) }
  bb () { return this.bbAt(this.pos.x, this.pos.y, this.pos.z) }

  maxUpStep () {
    return this.V.attributes2005 ? f32(this.env.attribute('step_height', 0.6)) : STEP
  }

  // the server applies the sprint modifier as soon as it sees START_SPRINTING, so the speed follows it in the same tick
  movementSpeed () { return f32(this.env.movementSpeed(this.sprinting)) }

  isInWater () { return this.wasTouchingWater }
  isInLava () { return (this.V.fluidTrackers || !this.firstTick) && this.fluidHeight.lava > 0 }
  // LocalPlayer answers with what the eyes saw before this tick's fluid update
  isUnderWater () { return this.wasEyeInWater }
  // 26.4 asks for the current state where swimming is allowed
  canSwimWithEyes () { return this.V.fluidTrackers ? this.eyeInWater : this.isUnderWater() }

  hasEnoughImpulseToStartSprint () {
    if (this.V.sprintModel === 'modern' || this.isUnderWater()) return this.input.forward > F_1EM5
    return this.input.forward >= 0.8
  }

  tick (keys) {
    this.world.beginTick(this.collisionContext)
    try {
      this.tickInner(keys)
    } finally {
      this.world.endTick()
    }
  }

  tickInner (keys) {
    this.tickStart.x = this.pos.x
    this.tickStart.y = this.pos.y
    this.tickStart.z = this.pos.z
    this.movesThisTick.length = 0
    this.baseTick()

    if (this.sprintTriggerTime > 0) this.sprintTriggerTime--
    const previousJump = this.input.jumping
    const previousShift = this.input.shift
    const previousImpulse = this.hasEnoughImpulseToStartSprint()
    const slow = pose.isMovingSlowly(this, previousShift)
    readKeys(this, keys, slow)
    pose.pushOutOfBlocks(this)
    if (this.V.sprintModel === 'modern') this.updateSprintingModern(keys, previousShift, previousImpulse, slow)
    else this.updateSprintingLegacy(keys, previousShift, previousImpulse, slow)
    const toggled = this.updateFlightToggle(previousJump)
    this.tryStartFallFlying(previousJump, toggled)
    if (this.isInWater() && this.input.shift && !this.abilities.flying) this.vel.y -= F_004
    if (this.abilities.flying) {
      const direction = (this.input.jumping ? 1 : 0) - (this.input.shift ? 1 : 0)
      if (direction !== 0) this.vel.y += f32(f32(direction * this.abilities.flyingSpeed) * 3)
    }
    if (this.jumpTriggerTime > 0) this.jumpTriggerTime--

    if (this.V.flyingForgetsFallFirst && this.abilities.flying && !this.riding) this.fallDistance = 0
    this.livingAiStep()

    this.legacyFlyingSpeed = this.sprinting ? (this.V.airSprintFloatSum ? AIR_SPRINT : LEGACY_AIR_SPRINT) : F_002
    if (this.onGround && this.abilities.flying && this.env.gameMode() !== 'spectator') {
      this.abilities.flying = false
      this.events.abilitiesChanged = true
    }
    pose.updatePose(this)
    if (this.autoSpinTicks > 0) this.autoSpinTicks--
    // attached firework rockets tick after the player and push it along the look
    if (this.fallFlying) for (let i = 0; i < this.rockets; i++) rocketBoost(this)
  }

  // LocalPlayer#aiStep: a fresh jump press in the air opens the elytra (Player#tryToStartFallFlying)
  tryStartFallFlying (previousJump, toggled) {
    if (!this.input.jumping || previousJump || toggled || this.abilities.flying || this.riding) return
    if (onClimbable(this) || this.onGround || this.fallFlying || this.isInWater()) return
    if (this.V.glideNeedsNoLava && this.isInLava()) return
    if (this.env.effect('levitation') != null || !this.env.canGlide?.()) return
    this.fallFlying = true
    this.events.startFallFlying = true
  }

  // Entity#baseTick
  baseTick () {
    updateFluids(this)
    if (!this.V.fluidTrackers && this.isInLava()) this.fallDistance = this.V.fallDistanceDouble ? this.fallDistance * 0.5 : f32(this.fallDistance * 0.5)
    this.firstTick = false
  }

  livingAiStep () {
    if (this.noJumpDelay > 0) this.noJumpDelay--
    this.cutTinyVelocity()
    this.xxa = this.input.left
    this.zza = this.input.forward
    handleJump(this)
    if (this.env.gameMode() === 'spectator') {
      this.pos.x += this.vel.x; this.pos.y += this.vel.y; this.pos.z += this.vel.z
      return
    }
    travel(this)
    applyEffectsAfterTravel(this)
    pushByEntities(this)
  }

  cutTinyVelocity () {
    const v = this.vel
    if (this.V.horizontalThreshold && !this.riding) {
      if (v.x * v.x + v.z * v.z < 9.0e-6) { v.x = 0; v.z = 0 }
    } else {
      if (Math.abs(v.x) < 0.003) v.x = 0
      if (Math.abs(v.z) < 0.003) v.z = 0
    }
    if (Math.abs(v.y) < 0.003) v.y = 0
  }

  // LocalPlayer#aiStep, 1.21.5+
  updateSprintingModern (keys, previousShift, previousImpulse, slow) {
    const V = this.V
    const underWater = this.isUnderWater()
    if (previousShift) this.sprintTriggerTime = 0
    const fit = this.env.effect('blindness') == null && (this.env.food() > 6 || this.abilities.mayfly)
    const possible = fit && ((V.sprintAllowedWhileFlyingInWater && this.abilities.flying) || !this.isInWater() || underWater)
    const impulse = this.input.forward > F_1EM5
    if (!this.sprinting && impulse && possible && !this.env.usingItem() && ((!this.fallFlying && !slow) || this.canSwimWithEyes())) {
      if (!previousImpulse) {
        if (this.sprintTriggerTime > 0) this.sprinting = true
        else this.sprintTriggerTime = 7
      }
      if (keys.sprint) this.sprinting = true
    }
    if (!this.sprinting) return
    if (this.swimming) {
      if (!fit || !this.isInWater() || (!impulse && !this.onGround && !this.input.shift)) this.sprinting = false
    } else if (!possible || !impulse || (this.horizontalCollision && !this.minorHorizontalCollision)) {
      this.sprinting = false
    }
  }

  // LocalPlayer#aiStep, before 1.21.5
  updateSprintingLegacy (keys, previousShift, previousImpulse, slow) {
    const V = this.V
    const underWater = this.isUnderWater()
    const food = this.env.food() > 6 || this.abilities.mayfly
    const blind = this.env.effect('blindness') != null
    const using = this.env.usingItem()
    if (V.sprintStopsWhenSlow && (this.fallFlying || blind || slow || (using && !this.riding && !underWater))) this.sprinting = false
    if (previousShift) this.sprintTriggerTime = 0

    const impulse = this.hasEnoughImpulseToStartSprint()
    const canStart = !this.sprinting && impulse && food && !using && !blind &&
      !(V.noSprintStartWhileGliding && this.fallFlying) && !(V.sprintStopsWhenSlow && slow && !underWater)
    if (canStart && (this.onGround || underWater) && !previousShift && !previousImpulse) {
      if (this.sprintTriggerTime <= 0 && !keys.sprint) this.sprintTriggerTime = 7
      else this.sprinting = true
    }
    if (canStart && (!this.isInWater() || underWater) && keys.sprint) this.sprinting = true
    if (!this.sprinting) return

    const noForward = !(this.input.forward > F_1EM5) || !food
    if (this.swimming) {
      if ((!this.onGround && !this.input.shift && noForward) || !this.isInWater()) this.sprinting = false
      return
    }
    const wall = this.horizontalCollision && !this.minorHorizontalCollision
    if (noForward || wall || (this.isInWater() && !underWater)) this.sprinting = false
  }

  // double tap jump toggles creative flight
  updateFlightToggle (previousJump) {
    if (!this.abilities.mayfly || this.env.gameMode() === 'spectator') return
    if (previousJump || !this.input.jumping) return
    if (this.jumpTriggerTime === 0) {
      this.jumpTriggerTime = 7
      return
    }
    if (this.swimming) return
    this.abilities.flying = !this.abilities.flying
    if (this.abilities.flying && this.onGround && this.V.flightTakeoffJumps) jumpFromGround(this)
    this.events.abilitiesChanged = true
    this.jumpTriggerTime = 0
    return true
  }
}

module.exports = { PlayerPhysics }
