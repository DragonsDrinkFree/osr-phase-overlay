import { MODULE_ID, SETTINGS, PHASE_TYPES, FLAGS, NETWORK, DEFAULT_DOCK_STATE } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { collectDeclarationActions, stepAppliesTo } from "../engine/chain-utils.mjs";
import { subscribeRender, unsubscribeRender } from "../utils.mjs";
import { toggleDeclarationsForCurrentUser } from "../player/declarations-flow.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Top-of-screen banner showing the current combat phase and a peek of upcoming phases.
 * Frameless, non-modal, GM-controlled. Modeled on Foundry's SceneNavigation.
 */
export class PhaseOverlay extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "osr-phase-overlay",
    classes: ["osr-phase-overlay"],
    tag: "nav",
    window: { frame: false, positioned: false },
    actions: {
      advance:              PhaseOverlay.#onAdvance,
      back:                 PhaseOverlay.#onBack,
      prevRound:            PhaseOverlay.#onPrevRound,
      nextRound:            PhaseOverlay.#onNextRound,
      toggleDeclarations:   PhaseOverlay.#onToggleDeclarations,
      startCombat:          PhaseOverlay.#onStartCombat,
      endCombat:            PhaseOverlay.#onEndCombat,
      toggleInterrupt:      PhaseOverlay.#onToggleInterrupt,
      completePhase:        PhaseOverlay.#onCompletePhase
    }
  };

  static PARTS = {
    banner: {
      root: true,
      template: `modules/${MODULE_ID}/templates/overlay.hbs`
    }
  };

  /** @type {number|null} Hook id for engine state changes */
  #stateChangedHookId = null;

  /** @type {AbortController|null} */
  #macroAbort = null;

  /** @type {AbortController|null} */
  #interruptAbort = null;

  /** @type {boolean} Survives across the re-renders that setInterrupted triggers. */
  #interruptDropdownOpen = false;

  /** @type {string|null} Combatant id whose token is currently highlighted from the dropdown */
  #highlightedInterruptId = null;

  /** @type {AbortController|null} Button/dropdown listeners, reset every render. */
  #dockAbort = null;

  /** @type {AbortController|null} document-level pointermove/pointerup for the in-progress drag gesture. */
  #dragAbort = null;

  /** @type {boolean} Survives re-render, mirrors #interruptDropdownOpen's pattern. */
  #dockDropdownOpen = false;

  /** @type {boolean} True only while a drag gesture is actively moving the overlay — guards
   *  #applyDockState() so a re-render mid-drag doesn't snap the element back to the last-
   *  persisted position and fight the live pointer drag. */
  #isDragging = false;

  /** @type {number} px of pointer movement before a press counts as a drag, not a click. */
  static #DRAG_THRESHOLD = 5;

  /** @override */
  async _prepareContext(_options) {
    const combat = phaseEngine.combat;
    const state = phaseEngine.state;
    const expansion = phaseEngine.expansion;
    const stepIndex = state?.stepIndex ?? 0;
    const declarations = state?.declarations ?? {};
    const initiativeOrder = state?.initiativeOrder ?? [];

    const chain = phaseEngine.chain;
    const interruptables = this.#computeInterruptables(
      chain, declarations, state?.interrupts ?? {}, combat, expansion, stepIndex);
    const items = this.#buildWindowedView(expansion, stepIndex, initiativeOrder, state, combat, declarations);

    const currentStep = expansion[stepIndex] ?? null;
    const currentPhaseId = currentStep?.nodeId ?? null;
    const dockState = this.#getDockState();
    const complete = this.#computePhaseCompletion(combat, currentStep, state);

    return {
      isGM: game.user.isGM,
      hasCombat: !!combat,
      combatStarted: !!combat?.started,
      hasSteps: items.length > 0,
      steps: items,
      canGoBack:   expansion.length > 0 && stepIndex > 0,
      canAdvance:  expansion.length > 0,
      canPrevRound: !!combat && (combat.round ?? 1) > 1,
      canNextRound: !!combat,
      round:        combat?.round ?? 1,
      macros:       this.#buildMacroList(currentPhaseId),
      currentPhaseName: currentStep ? game.i18n.localize(currentStep.label ?? "") : null,
      interruptables,
      complete,
      dock: {
        docked:     dockState.docked,
        locked:     dockState.locked,
        vertical:   dockState.orientation === "vertical",
        draggable:  !dockState.docked && !dockState.locked
      }
    };
  }

  /**
   * Whether the current (non-GM) user should see the "Complete Phase" checkmark, and whether
   * they've already clicked it. Visible only when the current occurrence belongs to a group
   * (contextGroupId != null — never true during Declarations/Initiative) and this client owns
   * at least one member of that group.
   */
  #computePhaseCompletion(combat, current, state) {
    if ( !combat || game.user.isGM || !current
         || (current.contextGroupId == null && current.contextCombatantId == null) ) {
      return { visible: false, completed: false };
    }
    const members = current.contextCombatantId != null
      ? [combat.combatants.get(current.contextCombatantId)].filter(Boolean)
      : [...(combat.groups?.get(current.contextGroupId)?.members ?? [])];
    const ownsMember = members.some(c => c.actor?.isOwner);
    if ( !ownsMember ) return { visible: false, completed: false };
    return { visible: true, completed: !!state?.completions?.[game.user.id] };
  }

  /** Read the per-user dock state, defensively falling back to defaults. */
  #getDockState() {
    try {
      return foundry.utils.mergeObject(
        foundry.utils.deepClone(DEFAULT_DOCK_STATE),
        game.settings.get(MODULE_ID, SETTINGS.DOCK_STATE) ?? {},
        { inplace: false }
      );
    } catch ( _err ) {
      return foundry.utils.deepClone(DEFAULT_DOCK_STATE);
    }
  }

  /**
   * Build the visible step list for the overlay strip.
   *
   * Shows all steps in expansion order. Group-scoped steps are hidden until
   * initiative is rolled. Skipped future steps are always hidden.
   */
  #buildWindowedView(expansion, stepIndex, initiativeOrder, state, combat, declarations) {
    const items = [];

    // Exclude empty groups from display — they appear in the assign dropdown but nowhere else.
    const visibleOrder = initiativeOrder.filter(id =>
      (combat?.groups?.get(id)?.members?.size ?? 0) > 0
    );
    const individualOrder = (state?.individualInitiative ?? []).map(e => e.combatantId);
    const initiativeRolled = visibleOrder.length > 0 || individualOrder.length > 0;

    const pushStep = (step, i) => {
      const status = i < stepIndex ? "past" : i === stepIndex ? "current" : "future";
      const ctx = this.#contextFor(step, combat, visibleOrder, individualOrder);
      const hasGroup = ctx.rank >= 0;
      items.push({
        ...step,
        isGroupSeparator: false,
        status,
        contextGroupName: step.preInitiative ? "???" : ctx.name,
        hasGroup,
        groupIndex: hasGroup ? ctx.rank : null,
        groupColor: ctx.color,
        declarationsStatus: step.type === PHASE_TYPES.DECLARATION
          ? this.#computeDeclarationStatus(combat, declarations) : null,
        initiativeResults: step.type === PHASE_TYPES.INITIATIVE
          ? this.#computeInitiativeResults(combat, state) : null,
        isDeclarationInteractive: step.type === PHASE_TYPES.DECLARATION && status === "current"
      });
    };

    // Apply visibility filters and bucket into past / current / future
    const pastSteps = [], futureSteps = [];
    let currentStep = null, currentIdx = -1;
    const seenPreInitNodeIds = new Set();

    for (let i = 0; i < expansion.length; i++) {
      const step = expansion[i];
      const status = i < stepIndex ? "past" : i === stepIndex ? "current" : "future";
      // Group-scoped steps before initiative is rolled:
      // show one de-duplicated placeholder per child phase labelled "???" instead of hiding them all.
      if (step.parentId !== null && !initiativeRolled) {
        if (status === "future" && !seenPreInitNodeIds.has(step.nodeId)) {
          seenPreInitNodeIds.add(step.nodeId);
          futureSteps.push({ step: { ...step, contextGroupId: null, contextCombatantId: null, preInitiative: true }, i });
        }
        continue;
      }
      if (status === "future" && step.skipped) continue;
      if      (status === "past")    pastSteps.push({ step, i });
      else if (status === "current") { currentStep = step; currentIdx = i; }
      else                           futureSteps.push({ step, i });
    }

    // Position 1 — past summary (only when something has been resolved)
    if (pastSteps.length > 0) {
      items.push({
        isPastSummary:    true,
        isGroupSeparator: false,
        status:           "past",
        pastPhases: pastSteps.map(({ step }) => ({
          label:            step.label,
          icon:             step.icon ?? null,
          contextGroupName: this.#contextFor(step, combat, visibleOrder, individualOrder).name
        }))
      });
    }

    // Position 2 — current
    if (currentStep) pushStep(currentStep, currentIdx);

    // Positions 3–6 — up to 4 upcoming phases
    for (const { step, i } of futureSteps.slice(0, 4)) pushStep(step, i);

    // Pad to 6 fixed slots so the overlay stays a constant width.
    // Only when real phases are visible — preserves the "No Combat" fallback when expansion is empty.
    const hasRealItems = pastSteps.length > 0 || currentStep !== null || futureSteps.length > 0;
    if (hasRealItems) {
      while (items.length < 6) {
        items.push({ isPlaceholder: true });
      }
    }

    return items;
  }

  /**
   * Display context for a step's owner: the combatant (Individual sections) or group it belongs to.
   * `rank` is its position in the relevant initiative order, or -1 for global steps.
   */
  #contextFor(step, combat, visibleOrder, individualOrder) {
    if ( step.contextCombatantId ) {
      const c = combat?.combatants?.get(step.contextCombatantId);
      const groupId = c?._source.group;
      return {
        name:  c?.visible ? c.name : "???",
        color: groupId ? (combat.groups?.get(groupId)?.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null) : null,
        rank:  individualOrder.indexOf(step.contextCombatantId)
      };
    }
    if ( step.contextGroupId ) {
      const group = combat?.groups?.get(step.contextGroupId);
      return {
        name:  group?.name ?? null,
        color: group?.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null,
        rank:  visibleOrder.indexOf(step.contextGroupId)
      };
    }
    return { name: null, color: null, rank: -1 };
  }

  #computeInitiativeResults(combat, state) {
    const individual = state?.individualInitiative ?? [];
    if ( individual.length ) {
      return individual
        .map(e => ({ entry: e, combatant: combat?.combatants?.get(e.combatantId) }))
        .filter(({ combatant }) => combatant?.visible)
        .map(({ entry, combatant }) => ({ id: combatant.id, name: combatant.name, initiative: entry.value }));
    }
    if ( !combat?.groups ) return null;
    const order = state?.initiativeOrder ?? [];
    if ( order.length === 0 ) return null;
return order
      .filter(groupId => (combat.groups.get(groupId)?.members?.size ?? 0) > 0)
      .map(groupId => {
        const group = combat.groups.get(groupId);
        return { id: groupId, name: group?.name ?? groupId, initiative: group?.initiative ?? "?" };
      });
  }

  #computeDeclarationStatus(combat, declarations) {
    if ( !combat ) return null;
    const pcs = [];
    let hasGM = false;
    let allNPCsDeclared = true;
    for ( const c of combat.combatants ) {
      if ( c.actor?.hasPlayerOwner ) {
        pcs.push({ id: c.id, name: c.name, isPC: true, isGMRow: false, declared: c.id in declarations });
      } else {
        hasGM = true;
        if ( !(c.id in declarations) ) allNPCsDeclared = false;
      }
    }
    const list = [...pcs];
    if ( hasGM ) list.push({ id: "__gm__", name: game.i18n.localize("OSRPHASE.Overlay.GMCombatants"), isPC: false, isGMRow: true, declared: allNPCsDeclared });
    return list;
  }

  /**
   * Build a flat, globally-scoped list of every currently-relevant interruptable
   * declared action across the whole round (not tied to any one phase card). An
   * entry is included if its resolving occurrence hasn't happened yet, or it's
   * already interrupted (so the GM can still un-interrupt it after the fact).
   */
  #computeInterruptables(chain, declarations, interrupts, combat, expansion, stepIndex) {
    const list = [];
    if ( !combat ) return list;

    // Index expansion occurrences per node once, matching combatant/group context
    // (mirrors the resolving-index logic in canvas/token-highlights.mjs) so a phase
    // that repeats per-group or per-combatant resolves against the correct occurrence.
    const occurrencesByNode = new Map();
    for ( let i = 0; i < expansion.length; i++ ) {
      const step = expansion[i];
      let occ = occurrencesByNode.get(step.nodeId);
      if ( !occ ) occurrencesByNode.set(step.nodeId, occ = []);
      occ.push({ index: i, step });
    }
    const resolvingOccurrenceFor = (phaseId, combatant) => {
      for ( const occ of occurrencesByNode.get(phaseId) ?? [] ) {
        if ( stepAppliesTo(occ.step, combatant) ) return occ;
      }
      return null;
    };

    for ( const action of collectDeclarationActions(chain) ) {
      if ( !action.interruptable || !action.unlocksPhase ) continue;
      for ( const combatant of combat.combatants ) {
        const declared = declarations[combatant.id];
        if ( !Array.isArray(declared) || !declared.includes(action.id) ) continue;

        const occurrence = resolvingOccurrenceFor(action.unlocksPhase, combatant);
        if ( !occurrence ) continue;

        const interrupted = !!interrupts[combatant.id];
        if ( occurrence.index < stepIndex && !interrupted ) continue; // already resolved

        list.push({
          id: combatant.id,
          name: combatant.name,
          interrupted,
          actionLabel: game.i18n.localize(action.label ?? "")
        });
      }
    }
    return list;
  }

  #buildMacroList(currentPhaseId) {
    let entries;
    try { entries = game.settings.get(MODULE_ID, SETTINGS.COMBAT_MACROS) ?? []; }
    catch ( _err ) { entries = []; }

    const phase = [], global = [];
    for ( const entry of entries ) {
      const macro = game.macros?.get(entry.macroId);
      if ( !macro ) continue;
      const item = { id: macro.id, name: macro.name, img: macro.img };
      if ( entry.phaseId ) {
        if ( entry.phaseId === currentPhaseId ) phase.push(item);
      } else {
        global.push(item);
      }
    }
    return { phase, global };
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    if ( this.#stateChangedHookId === null ) {
      this.#stateChangedHookId = subscribeRender(this);
    }
    this.#applyVisibility();
    this.#applyDockState();
    this.#wireMacroButton();
    this.#wireInterruptButton();
    this.#wireDockButton();
  }

  #applyDockState() {
    if ( !this.element || this.#isDragging ) return;
    const state = this.#getDockState();
    const el = this.element;

    el.classList.toggle("osr-phase-overlay--undocked", !state.docked);
    el.classList.toggle("osr-phase-overlay--vertical", state.orientation === "vertical");
    el.classList.toggle("osr-phase-overlay--locked", !!state.locked);

    if ( !state.docked && state.x !== null && state.y !== null ) {
      el.style.left = `${state.x}px`;
      el.style.top  = `${state.y}px`;
    } else {
      el.style.left = "";
      el.style.top  = "";
    }
  }

  #wireMacroButton() {
    this.#macroAbort?.abort();
    this.#macroAbort = new AbortController();
    const { signal } = this.#macroAbort;

    const btn = this.element?.querySelector(".osr-phase-overlay__macro-btn");
    const dropdown = this.element?.querySelector(".osr-phase-overlay__macro-dropdown");
    if ( !btn || !dropdown ) return;

    btn.addEventListener("click", e => {
      e.stopPropagation();
      const open = dropdown.classList.toggle("is-open");
      btn.classList.toggle("is-open", open);
    }, { signal });

    for ( const item of dropdown.querySelectorAll(".osr-phase-overlay__macro-item") ) {
      item.addEventListener("click", e => {
        e.stopPropagation();
        dropdown.classList.remove("is-open");
        btn.classList.remove("is-open");
        game.macros?.get(item.dataset.macroId)?.execute();
      }, { signal });
    }

    document.addEventListener("click", () => {
      dropdown.classList.remove("is-open");
      btn.classList.remove("is-open");
    }, { signal });
  }

  #wireInterruptButton() {
    this.#interruptAbort?.abort();
    this.#interruptAbort = new AbortController();
    const { signal } = this.#interruptAbort;

    const btn = this.element?.querySelector(".osr-phase-overlay__interrupt-badge");
    const dropdown = this.element?.querySelector(".osr-phase-overlay__interrupt-dropdown");
    if ( !btn || !dropdown ) { this.#interruptDropdownOpen = false; return; }

    // Restore open state across the re-render that toggling an interrupt triggers
    // (setInterrupted -> #emit -> STATE_CHANGED -> debounced app.render(), which
    // rebuilds this markup from scratch with no is-open class).
    if ( this.#interruptDropdownOpen ) {
      dropdown.classList.add("is-open");
      btn.classList.add("is-open");
    }

    btn.addEventListener("click", e => {
      e.stopPropagation();
      const open = dropdown.classList.toggle("is-open");
      btn.classList.toggle("is-open", open);
      this.#interruptDropdownOpen = open;
    }, { signal });

    // Unlike the macro dropdown (which closes on item click), clicking a toggle-X
    // should NOT close the dropdown — the GM may want to toggle several combatants
    // in one interaction. toggleInterrupt is dispatched via ApplicationV2's own
    // action system (not a listener we control here), so only close on clicks that
    // are genuinely outside both the badge and the dropdown.
    document.addEventListener("click", e => {
      if ( btn.contains(e.target) || dropdown.contains(e.target) ) return;
      dropdown.classList.remove("is-open");
      btn.classList.remove("is-open");
      this.#interruptDropdownOpen = false;
    }, { signal });

    for ( const row of dropdown.querySelectorAll(".osr-phase-overlay__interrupt-row") ) {
      const id = row.dataset.combatantId;
      row.addEventListener("mouseenter", e => this.#setInterruptTokenHover(id, true, e), { signal });
      row.addEventListener("mouseleave", e => this.#setInterruptTokenHover(id, false, e), { signal });
    }
  }

  /** Mirrors core CombatTracker's row-hover-highlights-token behavior for interrupt rows. */
  #setInterruptTokenHover(combatantId, active, event) {
    if ( active ) this.#highlightedInterruptId = combatantId;
    else if ( this.#highlightedInterruptId === combatantId ) this.#highlightedInterruptId = null;

    const token = phaseEngine.combat?.combatants.get(combatantId)?.token?.object;
    if ( !token ) return;
    if ( active ) {
      if ( token.visible && token._canHover(game.user, event) ) token._onHoverIn(event, { hoverOutOthers: true });
    } else {
      token._onHoverOut(event);
    }
  }

  #wireDockButton() {
    this.#dockAbort?.abort();
    this.#dockAbort = new AbortController();
    const { signal } = this.#dockAbort;

    const wrap = this.element?.querySelector(".osr-phase-overlay__dock-wrap");
    const btn = wrap?.querySelector(".osr-phase-overlay__dock-btn");
    const dropdown = wrap?.querySelector(".osr-phase-overlay__dock-dropdown");
    if ( !btn ) return;

    // Restore open state across the re-render toggling lock/orientation triggers.
    if ( this.#dockDropdownOpen && dropdown ) {
      dropdown.classList.add("is-open");
      btn.classList.add("is-open");
    }

    btn.addEventListener("pointerdown", e => this.#onDockPointerDown(e), { signal });

    dropdown?.querySelector('[data-dock-action="undock"]')
      ?.addEventListener("click", e => { e.stopPropagation(); this.#onUndock(); this.#closeDockDropdown(); }, { signal });
    dropdown?.querySelector('[data-dock-action="lock"]')
      ?.addEventListener("click", e => { e.stopPropagation(); this.#onToggleLock(); this.#closeDockDropdown(); }, { signal });
    dropdown?.querySelector('[data-dock-action="orientation"]')
      ?.addEventListener("click", e => { e.stopPropagation(); this.#onToggleOrientation(); this.#closeDockDropdown(); }, { signal });
    dropdown?.querySelector('[data-dock-action="reset"]')
      ?.addEventListener("click", e => { e.stopPropagation(); this.#onResetPosition(); this.#closeDockDropdown(); }, { signal });

    document.addEventListener("click", e => {
      if ( wrap?.contains(e.target) ) return;
      this.#closeDockDropdown();
    }, { signal });
  }

  /**
   * Single-handle click/drag/menu state machine for the anchor button:
   *  - docked, or undocked+locked → click always toggles the menu (dragging is
   *    only possible once undocked and unlocked)
   *  - undocked+unlocked, movement past the threshold → drag-reposition
   *  - undocked+unlocked, click with no movement → toggle the menu
   */
  #onDockPointerDown(event) {
    if ( event.button !== 0 ) return;
    event.stopPropagation();

    const state = this.#getDockState();
    const canDrag = !state.docked && !state.locked;

    if ( !canDrag ) {
      document.addEventListener("pointerup", () => this.#handleDockClick(), { once: true });
      return;
    }

    const startX = event.clientX, startY = event.clientY;
    const rect = this.element.getBoundingClientRect();
    let moved = false;

    this.#dragAbort?.abort();
    this.#dragAbort = new AbortController();
    const { signal } = this.#dragAbort;

    document.addEventListener("pointermove", e => {
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if ( !moved ) {
        if ( Math.hypot(dx, dy) < PhaseOverlay.#DRAG_THRESHOLD ) return;
        moved = true;
        this.#isDragging = true;
      }
      this.element.style.left = `${rect.left + dx}px`;
      this.element.style.top  = `${rect.top + dy}px`;
    }, { signal });

    document.addEventListener("pointerup", async () => {
      this.#dragAbort?.abort();
      this.#dragAbort = null;

      if ( moved ) {
        const finalRect = this.element.getBoundingClientRect();
        this.#isDragging = false;
        await game.settings.set(MODULE_ID, SETTINGS.DOCK_STATE,
          { ...this.#getDockState(), x: finalRect.left, y: finalRect.top });
      } else {
        this.#handleDockClick();
      }
    }, { signal, once: true });
  }

  #handleDockClick() {
    this.#toggleDockDropdown();
  }

  #toggleDockDropdown() {
    const wrap = this.element?.querySelector(".osr-phase-overlay__dock-wrap");
    const btn = wrap?.querySelector(".osr-phase-overlay__dock-btn");
    const dropdown = wrap?.querySelector(".osr-phase-overlay__dock-dropdown");
    if ( !btn || !dropdown ) return;
    const open = dropdown.classList.toggle("is-open");
    btn.classList.toggle("is-open", open);
    this.#dockDropdownOpen = open;
  }

  #closeDockDropdown() {
    const wrap = this.element?.querySelector(".osr-phase-overlay__dock-wrap");
    wrap?.querySelector(".osr-phase-overlay__dock-dropdown")?.classList.remove("is-open");
    wrap?.querySelector(".osr-phase-overlay__dock-btn")?.classList.remove("is-open");
    this.#dockDropdownOpen = false;
  }

  async #onUndock() {
    const state = this.#getDockState();
    // Capture the on-screen rect BEFORE flipping docked:false, so the undock
    // transition has no visual jump — #applyDockState() applies this exact x/y
    // once re-rendered.
    const rect = this.element.getBoundingClientRect();
    await game.settings.set(MODULE_ID, SETTINGS.DOCK_STATE,
      { ...state, docked: false, x: rect.left, y: rect.top });
  }

  async #onResetPosition() {
    await game.settings.set(MODULE_ID, SETTINGS.DOCK_STATE, foundry.utils.deepClone(DEFAULT_DOCK_STATE));
  }

  async #onToggleLock() {
    const state = this.#getDockState();
    await game.settings.set(MODULE_ID, SETTINGS.DOCK_STATE, { ...state, locked: !state.locked });
  }

  async #onToggleOrientation() {
    const state = this.#getDockState();
    const orientation = state.orientation === "vertical" ? "horizontal" : "vertical";
    await game.settings.set(MODULE_ID, SETTINGS.DOCK_STATE, { ...state, orientation });
  }

  /** @override */
  _onClose(options) {
    unsubscribeRender(this.#stateChangedHookId);
    this.#stateChangedHookId = null;
    this.#macroAbort?.abort();
    this.#macroAbort = null;
    this.#interruptAbort?.abort();
    this.#interruptAbort = null;
    this.#interruptDropdownOpen = false;
    this.#dockAbort?.abort();
    this.#dockAbort = null;
    this.#dragAbort?.abort();
    this.#dragAbort = null;
    this.#dockDropdownOpen = false;
    this.#isDragging = false;
    if ( this.#highlightedInterruptId ) {
      this.#setInterruptTokenHover(this.#highlightedInterruptId, false, new Event("mouseleave"));
    }
    super._onClose?.(options);
  }

  #applyVisibility() {
    if ( !this.element ) return;
    const showForPlayers = (() => {
      try { return game.settings.get(MODULE_ID, SETTINGS.SHOW_FOR_PLAYERS) ?? true; }
      catch ( _err ) { return true; }
    })();
    const started = !!phaseEngine.combat?.started;
    const visible = !!phaseEngine.combat && (game.user.isGM || (showForPlayers && started));
    this.element.hidden = !visible;
  }

  /** @type {Function} Debounced so bursts of hook-driven refreshes collapse into one render. */
  #debouncedRefresh = foundry.utils.debounce(() => this.#doRefresh(), 50);

  /**
   * Re-render and refresh visibility. Safe to call when the application has never rendered.
   */
  refresh() {
    this.#debouncedRefresh();
  }

  #doRefresh() {
    if ( this.rendered ) {
      this.render();
    } else if ( phaseEngine.combat ) {
      this.render(true);
    }
  }

  /* --------------------------------------------------- */
  /*  Action Handlers                                    */
  /* --------------------------------------------------- */

  static async #onAdvance(_event, _target) {
    await phaseEngine.advance();
  }

  static async #onBack(_event, _target) {
    await phaseEngine.back();
  }

  static async #onPrevRound(_event, _target) {
    const combat = phaseEngine.combat;
    if ( combat ) await combat.previousRound();
  }

  static async #onNextRound(_event, _target) {
    const combat = phaseEngine.combat;
    if ( combat ) await combat.nextRound();
  }

  static #onToggleDeclarations(_event, _target) {
    toggleDeclarationsForCurrentUser();
  }

  static async #onStartCombat() {
    await phaseEngine.combat?.startCombat();
  }

  static async #onEndCombat() {
    await phaseEngine.combat?.endCombat();
  }

  static async #onToggleInterrupt(_event, target) {
    const id = target.closest("[data-combatant-id]")?.dataset.combatantId;
    if ( !id ) return;
    const current = phaseEngine.state?.interrupts?.[id] ?? false;
    await phaseEngine.setInterrupted(id, !current);
  }

  static async #onCompletePhase() {
    const combat = phaseEngine.combat;
    if ( !combat || game.user.isGM ) return;
    game.socket.emit(NETWORK.CHANNEL, {
      type:      NETWORK.TYPES.PHASE_COMPLETE,
      combatId:  combat.id,
      userId:    game.user.id
    });
  }
}
