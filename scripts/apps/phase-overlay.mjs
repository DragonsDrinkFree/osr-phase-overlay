import { MODULE_ID, SETTINGS, PHASE_TYPES, FLAGS } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { collectDeclarationActions } from "../engine/chain-utils.mjs";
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
      toggleInterrupt:      PhaseOverlay.#onToggleInterrupt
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

  /** @override */
  async _prepareContext(_options) {
    const combat = phaseEngine.combat;
    const state = phaseEngine.state;
    const expansion = phaseEngine.expansion;
    const stepIndex = state?.stepIndex ?? 0;
    const declarations = state?.declarations ?? {};
    const initiativeOrder = state?.initiativeOrder ?? [];

    const chain = phaseEngine.chain;
    const interruptablesByPhase = this.#computeInterruptablesByPhase(
      chain, declarations, state?.interrupts ?? {}, combat);
    const items = this.#buildWindowedView(expansion, stepIndex, initiativeOrder, state, combat, declarations, interruptablesByPhase);

    const currentStep = expansion[stepIndex] ?? null;
    const currentPhaseId = currentStep?.nodeId ?? null;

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
      currentPhaseName: currentStep ? game.i18n.localize(currentStep.label ?? "") : null
    };
  }

  /**
   * Build the visible step list for the overlay strip.
   *
   * Shows all steps in expansion order. Group-scoped steps are hidden until
   * initiative is rolled. Skipped future steps are always hidden.
   */
  #buildWindowedView(expansion, stepIndex, initiativeOrder, state, combat, declarations, interruptablesByPhase) {
    const items = [];

    // Exclude empty groups from display — they appear in the assign dropdown but nowhere else.
    const visibleOrder = initiativeOrder.filter(id =>
      (combat?.groups?.get(id)?.members?.size ?? 0) > 0
    );

    const pushStep = (step, i) => {
      const status = i < stepIndex ? "past" : i === stepIndex ? "current" : "future";
      const groupRank = step.contextGroupId
        ? visibleOrder.indexOf(step.contextGroupId)
        : -1;
      const hasGroup = groupRank >= 0;
      const groupColor = step.contextGroupId
        ? (combat?.groups?.get(step.contextGroupId)?.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null)
        : null;
      items.push({
        ...step,
        isGroupSeparator: false,
        status,
        contextGroupName: step.preInitiative ? "???"
          : step.contextGroupId ? (combat?.groups?.get(step.contextGroupId)?.name ?? null)
          : null,
        hasGroup,
        groupIndex: hasGroup ? groupRank : null,
        groupColor,
        declarationsStatus: step.type === PHASE_TYPES.DECLARATION
          ? this.#computeDeclarationStatus(combat, declarations) : null,
        initiativeResults: step.type === PHASE_TYPES.INITIATIVE
          ? this.#computeInitiativeResults(combat, state) : null,
        isDeclarationInteractive: step.type === PHASE_TYPES.DECLARATION && status === "current",
        interruptables: status !== "past"
          ? (interruptablesByPhase.get(step.nodeId) ?? []) : []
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
      if (step.parentId !== null && visibleOrder.length === 0) {
        if (status === "future" && !seenPreInitNodeIds.has(step.nodeId)) {
          seenPreInitNodeIds.add(step.nodeId);
          futureSteps.push({ step: { ...step, contextGroupId: null, preInitiative: true }, i });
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
          contextGroupName: step.contextGroupId
            ? (combat?.groups?.get(step.contextGroupId)?.name ?? null)
            : null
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

  #computeInitiativeResults(combat, state) {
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
   * Build a Map of unlocksPhase nodeId → combatants with interruptable declarations
   * resolving in that phase. Computed once per render instead of once per visible step.
   */
  #computeInterruptablesByPhase(chain, declarations, interrupts, combat) {
    const byPhase = new Map();
    if ( !combat ) return byPhase;
    for ( const action of collectDeclarationActions(chain) ) {
      if ( !action.interruptable || !action.unlocksPhase ) continue;
      for ( const combatant of combat.combatants ) {
        const declared = declarations[combatant.id];
        if ( Array.isArray(declared) && declared.includes(action.id) ) {
          let list = byPhase.get(action.unlocksPhase);
          if ( !list ) byPhase.set(action.unlocksPhase, list = []);
          list.push({
            id:          combatant.id,
            name:        combatant.name,
            interrupted: !!interrupts[combatant.id]
          });
        }
      }
    }
    return byPhase;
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
    this.#wireMacroButton();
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

  /** @override */
  _onClose(options) {
    unsubscribeRender(this.#stateChangedHookId);
    this.#stateChangedHookId = null;
    this.#macroAbort?.abort();
    this.#macroAbort = null;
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
}
