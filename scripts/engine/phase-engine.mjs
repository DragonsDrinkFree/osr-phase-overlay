import { MODULE_ID, SETTINGS, PHASE_TYPES, HOOKS, NETWORK } from "../const.mjs";
import { InitiativeRollDialog } from "../apps/initiative-roll-dialog.mjs";
import { getEngineState, setEngineState, clearEngineState } from "../lib/flags.mjs";
import { expandChain } from "./phase-chain.mjs";
import { DEFAULT_BX_CHAIN } from "./default-chain.mjs";

export class PhaseEngine {
  /** @type {Combat|null} */
  #combat = null;

  /** True while we are inside a group initiative roll — suppresses onGroupChange rebuild. */
  #rollingInitiative = false;
  get isRollingInitiative() { return this.#rollingInitiative; }

  bind(combat) { this.#combat = combat ?? null; }
  unbind()     { this.#combat = null; }

  get combat() { return this.#combat; }

  get chain() {
    try {
      const stored = game.settings.get(MODULE_ID, SETTINGS.PHASE_CHAIN);
      if ( Array.isArray(stored) && stored.length ) return stored;
    } catch ( _err ) { /* settings not registered yet */ }
    return foundry.utils.deepClone(DEFAULT_BX_CHAIN);
  }

  get state() { return getEngineState(this.#combat); }

  /**
   * Switch the engine to a different combat, initialising state if necessary.
   * Emits STATE_CHANGED so the overlay and any other listeners refresh.
   * Safe to call for both GMs and players; non-GMs skip the write path.
   */
  async switchCombat(combat) {
    this.bind(combat ?? null);
    if ( !combat ) { this.#emit(); return; }
    if ( !game.user.isGM ) { this.#emit(); return; }
    if ( !combat.started ) { this.#emit(); return; }
    if ( !this.state ) {
      await setEngineState(combat, this.#makeInitialState(combat));
    }
    await this.rebuildExpansion(); // emits STATE_CHANGED at the end
  }

  async initializeForCombat(combat) {
    this.bind(combat);
    if ( !getEngineState(combat) ) {
      await setEngineState(combat, this.#makeInitialState(combat));
    }
    await this.rebuildExpansion();
  }

  #makeInitialState(combat) {
    return {
      round: combat?.round ?? 1,
      stepIndex: 0,
      expansion: [],
      declarations: {},
      interrupts: {},
      initiativeOrder: [],
      lastInitiativeRollers: {},
      history: []
    };
  }

  async rebuildExpansion() {
    if ( !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    state.expansion = expandChain(this.chain, this.#combat, state);
    if ( state.stepIndex >= state.expansion.length ) {
      state.stepIndex = Math.max(0, state.expansion.length - 1);
    }
    // Auto-advance past skipped steps if we happened to land on one
    while ( state.expansion[state.stepIndex]?.skipped && state.stepIndex < state.expansion.length - 1 ) {
      state.stepIndex++;
    }
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  current() {
    const state = this.state;
    if ( !state || !state.expansion?.length ) return null;
    return state.expansion[state.stepIndex] ?? null;
  }

  peek(n) {
    const state = this.state;
    if ( !state || !state.expansion?.length ) return [];
    const from = state.stepIndex + 1;
    return state.expansion.slice(from, from + Math.max(0, n|0));
  }

  async advance() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    let idx = state.stepIndex + 1;
    while ( idx < state.expansion.length && state.expansion[idx]?.skipped ) idx++;
    if ( idx >= state.expansion.length ) {
      if ( typeof this.#combat.nextRound === "function" ) await this.#combat.nextRound();
      return;
    }
    state.stepIndex = idx;

    if ( state.expansion[idx]?.type === PHASE_TYPES.INITIATIVE ) {
      const mode = game.settings.get(MODULE_ID, SETTINGS.INITIATIVE_MODE);
      if ( mode === "random-pool" ) {
        // Starts async rolling; saves state + emits internally; may return before all rolls are in.
        await this.#initiateRandomPoolRolling(state);
        return;
      }
      // automatic (default): roll all groups immediately and advance
      await this.#rollInitiativeInto(state);
      state.expansion = expandChain(this.chain, this.#combat, state);
      let nextIdx = idx + 1;
      while ( nextIdx < state.expansion.length && state.expansion[nextIdx]?.skipped ) nextIdx++;
      state.stepIndex = nextIdx < state.expansion.length ? nextIdx
        : Math.max(0, state.expansion.length - 1);
    }

    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async back() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    let idx = state.stepIndex - 1;
    while ( idx >= 0 && state.expansion[idx]?.skipped ) idx--;
    if ( idx < 0 ) return;
    state.stepIndex = idx;
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  /**
   * Record a declaration for a combatant. Passing actionId `null`/`undefined` marks the
   * combatant as having declared with no actions (the "No Declaration" baseline) — the
   * map entry is still created, which is what gates auto-advance.
   */
  async recordDeclaration(combatantId, actionId) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    state.declarations[combatantId] = actionId != null ? [actionId] : [];
    state.expansion = expandChain(this.chain, this.#combat, state);
    await setEngineState(this.#combat, state);
    this.#emit();
    Hooks.callAll(HOOKS.DECLARATION, { combatantId, actionId, engine: this });
    await this.#maybeAutoAdvanceFromDeclaration();
  }

  async clearDeclaration(combatantId, actionId) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    const arr = state.declarations[combatantId];
    if ( !Array.isArray(arr) ) return;
    state.declarations[combatantId] = arr.filter(a => a !== actionId);
    state.expansion = expandChain(this.chain, this.#combat, state);
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async setInterrupted(combatantId, interrupted) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    state.interrupts ??= {};
    if ( interrupted ) state.interrupts[combatantId] = true;
    else delete state.interrupts[combatantId];
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async rollInitiative() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    await this.#rollInitiativeInto(state);
    state.expansion = expandChain(this.chain, this.#combat, state);
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  /**
   * Public entry-point called by the socket handler when a player submits their initiative roll.
   */
  async receiveInitiativeResult({ groupId, value, combatId, userId }) {
    if ( !game.user.isGM || this.#combat?.id !== combatId ) return;
    const state = this.state;
    if ( !state ) return;

    const group = this.#combat.groups?.get(groupId);
    const sender = game.users.get(userId);
    if ( !group || !sender ) return;
    const valid = [...(group.members ?? [])].some(c => c.actor?.testUserPermission(sender, "OWNER"));
    if ( !valid ) return;

    state.initiativeRollBuffer ??= {};
    state.initiativeRollBuffer[groupId] = value;
    await group.update({ initiative: value });

    state.pendingInitiativeGroups = (state.pendingInitiativeGroups ?? []).filter(id => id !== groupId);
    await setEngineState(this.#combat, state);
    this.#emit();

    if ( state.pendingInitiativeGroups.length === 0 ) {
      await this.#finalizeInitiativeOrder(state);
    }
  }

  /** Starts random-pool initiative rolling for all groups. */
  async #initiateRandomPoolRolling(state) {
    const node = this.chain.find(n => n.type === PHASE_TYPES.INITIATIVE);
    const formula = node?.formula ?? "1d6";
    const gmAutoRoll = game.settings.get(MODULE_ID, SETTINGS.GM_AUTO_ROLL);

    const groups = Array.from(this.#combat.groups ?? []).filter(g => (g.members?.size ?? 0) > 0);
    if ( groups.length === 0 ) return;

    state.pendingInitiativeGroups = [];
    state.initiativeRollBuffer = {};

    for ( const group of groups ) {
      const members = [...(group.members ?? [])];
      const pcMembers = members.filter(c => c.actor?.hasPlayerOwner);
      const lastRoller = state.lastInitiativeRollers?.[group.id] ?? null;
      const candidate = pcMembers.length > 0 ? this.#pickRandomPlayer(pcMembers, lastRoller) : null;

      if ( candidate ) {
        state.lastInitiativeRollers ??= {};
        state.lastInitiativeRollers[group.id] = candidate.id;
        state.pendingInitiativeGroups.push(group.id);
        game.socket.emit(NETWORK.CHANNEL, {
          type:         NETWORK.TYPES.INITIATIVE_REQUEST,
          targetUserId: candidate.id,
          combatId:     this.#combat.id,
          groupId:      group.id,
          groupName:    group.name,
          formula
        });
      } else if ( gmAutoRoll ) {
        await this.#rollSingleGroup(group, state.initiativeRollBuffer, formula);
      } else {
        // Add to pending BEFORE opening the dialog. If a player result arrives via socket
        // while the GM is being prompted, receiveInitiativeResult will see this group still
        // pending and won't call #finalizeInitiativeOrder prematurely.
        state.pendingInitiativeGroups.push(group.id);
        const groupId = group.id;
        this.#promptGMToRoll(group, formula).then(async value => {
          // Read state fresh from the flag — it may have been updated by player rolls
          // that arrived while the GM was being prompted.
          const st = this.state;
          if ( !st || !this.#combat ) return;
          if ( value != null ) {
            st.initiativeRollBuffer ??= {};
            st.initiativeRollBuffer[groupId] = value;
            await group.update({ initiative: value });
          }
          // Remove from pending whether the GM rolled or dismissed the dialog.
          st.pendingInitiativeGroups = (st.pendingInitiativeGroups ?? []).filter(id => id !== groupId);
          if ( st.pendingInitiativeGroups.length === 0 ) {
            await this.#finalizeInitiativeOrder(st);
          } else {
            await setEngineState(this.#combat, st);
            this.#emit();
          }
        });
      }
    }

    if ( state.pendingInitiativeGroups.length === 0 ) {
      await this.#finalizeInitiativeOrder(state);
    } else {
      await setEngineState(this.#combat, state);
      this.#emit();
    }
  }

  /** Sorts the roll buffer and advances the engine past the initiative step. */
  async #finalizeInitiativeOrder(state) {
    const node = this.chain.find(n => n.type === PHASE_TYPES.INITIATIVE);
    const sortDesc = node?.sortDesc ?? true;
    const buffer = state.initiativeRollBuffer ?? {};

    const entries = Object.entries(buffer).map(([groupId, value]) => ({ groupId, value }));
    entries.sort((a, b) => sortDesc ? b.value - a.value : a.value - b.value);
    state.initiativeOrder = entries.map(r => r.groupId);
    state.pendingInitiativeGroups = [];
    state.initiativeRollBuffer = {};

    state.expansion = expandChain(this.chain, this.#combat, state);
    let nextIdx = state.stepIndex + 1;
    while ( nextIdx < state.expansion.length && state.expansion[nextIdx]?.skipped ) nextIdx++;
    state.stepIndex = nextIdx < state.expansion.length ? nextIdx
      : Math.max(0, state.expansion.length - 1);

    await setEngineState(this.#combat, state);
    this.#emit();
  }

  /** Rolls a single group, posting to chat, using the `#rollingInitiative` guard. */
  async #rollSingleGroup(group, rollBuffer, formula) {
    this.#rollingInitiative = true;
    try {
      const roll = await new Roll(formula).evaluate();
      rollBuffer[group.id] = roll.total;
      await group.update({ initiative: roll.total });
      await roll.toMessage({
        flavor: game.i18n.format("OSRPHASE.Tracker.InitiativeRoll", { name: group.name })
      });
    } finally {
      this.#rollingInitiative = false;
    }
  }

  /** Opens the roll dialog on the GM's own screen; resolves with the roll total (or null if dismissed). */
  #promptGMToRoll(group, formula) {
    return new Promise(resolve => {
      const dialog = new InitiativeRollDialog({
        groupId:   group.id,
        groupName: group.name,
        formula,
        combatId:  this.#combat.id,
        isGM:      true,
        onRoll:    resolve
      });
      dialog.render(true);
    });
  }

  /** Returns a random active non-GM player who owns a combatant in the given list.
   *  Excludes the player who rolled last round when alternatives exist. */
  #pickRandomPlayer(pcMembers, excludeUserId = null) {
    const seen = new Set();
    const candidates = [];
    for ( const combatant of pcMembers ) {
      for ( const user of game.users ) {
        if ( user.isGM || !user.active || seen.has(user.id) ) continue;
        if ( combatant.actor?.testUserPermission(user, "OWNER") ) {
          seen.add(user.id);
          candidates.push(user);
        }
      }
    }
    if ( candidates.length === 0 ) return null;
    const pool = candidates.length > 1 && excludeUserId
      ? candidates.filter(u => u.id !== excludeUserId)
      : candidates;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  /**
   * Rolls initiative dice per CombatantGroup and writes results into `state.initiativeOrder`.
   * Sets `CombatantGroup.initiative` on each group so Foundry's native field stays in sync.
   * Guards `#rollingInitiative` so the onGroupChange hook skips its rebuild during the roll.
   */
  async #rollInitiativeInto(state) {
    const node = this.chain.find(n => n.type === PHASE_TYPES.INITIATIVE);
    const formula = node?.formula ?? "1d6";
    const sortDesc = node?.sortDesc ?? true;

    const allGroups = this.#combat.groups ? Array.from(this.#combat.groups) : [];
    const groups = allGroups.filter(g => (g.members?.size ?? 0) > 0);
    if ( groups.length === 0 ) {
      ui.notifications?.warn(`${MODULE_ID}: No combatant groups with members — skipping initiative roll.`);
      return;
    }

    const rolls = [];
    this.#rollingInitiative = true;
    try {
      for ( const g of groups ) {
        const roll = await new Roll(formula).evaluate();
        rolls.push({ groupId: g.id, value: roll.total });
        await g.update({ initiative: roll.total });
        await roll.toMessage({
          flavor: game.i18n.format("OSRPHASE.Tracker.InitiativeRoll", { name: g.name })
        });
      }
    } finally {
      this.#rollingInitiative = false;
    }

    rolls.sort((a, b) => sortDesc ? b.value - a.value : a.value - b.value);
    state.initiativeOrder = rolls.map(r => r.groupId);
  }

  async onCombatRound(newRound) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    state.history.push({ round: state.round, declarations: state.declarations });
    if ( state.history.length > 10 ) state.history.shift();
    state.round = newRound ?? this.#combat.round ?? state.round + 1;
    state.stepIndex = 0;
    state.declarations = {};
    state.interrupts = {};
    state.initiativeOrder = [];
    state.expansion = expandChain(this.chain, this.#combat, state);
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async teardown() {
    const combat = this.#combat;
    this.unbind();
    if ( combat && game.user.isGM ) {
      try {
        await clearEngineState(combat);
      } catch (_err) {
        // combat may already be deleted; flag clear is best-effort
      }
    }
    this.#emit();
  }

  /**
   * Forward-compat shim: libWrapper around Combat#nextTurn will branch on this in a later pass.
   * Returns true only when the current step is initiative-scoped and should consume a real turn.
   */
  handlesForFoundryNextTurn() {
    const step = this.current();
    return step?.type === PHASE_TYPES.INITIATIVE;
  }

  /**
   * True if at least one player-owned combatant exists and every one has a declaration entry
   * (including the empty-array "No Declaration" baseline).
   */
  allPlayerCombatantsDeclared() {
    const combat = this.#combat;
    const state = this.state;
    if ( !combat || !state ) return false;
    let hasAnyPlayer = false;
    for ( const c of combat.combatants ) {
      if ( !c.actor?.hasPlayerOwner ) continue;
      hasAnyPlayer = true;
      if ( !(c.id in state.declarations) ) return false;
    }
    return hasAnyPlayer;
  }

  /** True if every non-player combatant has a declaration entry, or there are none. */
  allNPCsDeclared() {
    const combat = this.#combat;
    const state = this.state;
    if ( !combat || !state ) return true;
    for ( const c of combat.combatants ) {
      if ( c.actor?.hasPlayerOwner ) continue;
      if ( !(c.id in state.declarations) ) return false;
    }
    return true;
  }

  async #maybeAutoAdvanceFromDeclaration() {
    const current = this.current();
    if ( current?.type !== PHASE_TYPES.DECLARATION ) return;
    if ( !this.allPlayerCombatantsDeclared() ) return;
    if ( !this.allNPCsDeclared() ) return;
    await this.advance();
  }

  #emit() {
    Hooks.callAll(HOOKS.STATE_CHANGED, this);
  }
}

export const phaseEngine = new PhaseEngine();
