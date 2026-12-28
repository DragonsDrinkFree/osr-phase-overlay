import { MODULE_ID, PHASE_TYPES, FLAGS } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { subscribeRender, unsubscribeRender } from "../utils.mjs";

const CombatTracker = foundry.applications.sidebar.tabs.CombatTracker;

export class OSRCombatTracker extends CombatTracker {

  static DEFAULT_OPTIONS = {
    actions: {
      createGroup:         OSRCombatTracker._onCreateGroup,
      deleteGroup:         OSRCombatTracker._onDeleteGroup,
      rollGroupInitiative: OSRCombatTracker._onRollGroupInitiative,
      startCombat:         OSRCombatTracker._onStartCombat,
      endCombat:           OSRCombatTracker._onEndCombat
    }
  };

  static PARTS = {
    header:  CombatTracker.PARTS.header,
    tracker: {
      template: `modules/${MODULE_ID}/templates/combat-tracker.hbs`,
      scrollable: [""]
    },
    footer: {
      template: `modules/${MODULE_ID}/templates/combat-tracker-footer.hbs`
    }
  };

  /** @type {number|null} */
  #stateChangedHookId = null;

  /** @type {AbortController|null} */
  #pickerAbort = null;

  /** Dropdowns appended to document.body to escape sidebar CSS transform stacking context. */
  #pickerDropdowns = new Map();

  /** @type {string|null} Combatant id whose token is currently highlighted on the canvas */
  #highlightedCombatantId = null;

  /** Thumbnail cache — combatantId → { img, thumb }. Avoids re-generating video
   *  thumbnails on every STATE_CHANGED re-render; invalidated when the source img changes. */
  #thumbCache = new Map();

  /** @type {string|null} Combat id the thumbnail cache was built against */
  #thumbCacheCombatId = null;

  /* -------------------------------------------- */
  /*  Context Preparation                         */
  /* -------------------------------------------- */

  /** @override */
  async _prepareCombatContext(context, options) {
    await super._prepareCombatContext(context, options);
    context.isGM = game.user.isGM;
  }

  /** @override */
  async _prepareTrackerContext(context, options) {
    const combat = this.viewed;
    context.isGM = game.user.isGM;
    context.hasCombat = !!combat;

    if ( !combat ) return;

    if ( this.#thumbCacheCombatId !== combat.id ) {
      this.#thumbCache.clear();
      this.#thumbCacheCombatId = combat.id;
    }

    // Phase info from engine
    const isBound = phaseEngine.combat === combat;
    const engineState = isBound ? phaseEngine.state : null;
    const currentStep = isBound ? phaseEngine.current() : null;
    context.currentPhase = currentStep ? {
      label: game.i18n.localize(currentStep.label ?? ""),
      icon: currentStep.icon ?? null,
      type: currentStep.type
    } : null;

    const declarations = engineState?.declarations ?? {};
    const isDeclarationPhase = currentStep?.type === PHASE_TYPES.DECLARATION;
    const activeGroupId = currentStep?.contextGroupId ?? null;
    // Individual-section context: the acting combatant and this round's per-combatant rolls.
    const round = {
      activeCombatantId: currentStep?.contextCombatantId ?? null,
      individualInit: new Map((engineState?.individualInitiative ?? []).map(e => [e.combatantId, e.value]))
    };

    // Group options for the picker — ALL groups (including empty) so combatants can be assigned to them.
    const allGroupDocs = Array.from(combat.groups ?? []);
    context.groupOptions = [
      { value: "", label: game.i18n.localize("OSRPHASE.Tracker.Unassigned"), color: null },
      ...allGroupDocs.map(g => ({ value: g.id, label: g.name, color: g.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null }))
    ];

    // Group sections — only non-empty groups are displayed.
    // Use group.members (populated during _prepareGroup) rather than comparing c.group directly:
    // _prepareGroup replaces the DocumentIdField string with the resolved CombatantGroup document.
    const groupDocs = allGroupDocs.filter(g => (g.members?.size ?? 0) > 0);
    context.groups = await Promise.all(groupDocs.map(async group => ({
      id: group.id,
      name: group.name,
      initiative: group.initiative ?? null,
      isActive: group.id === activeGroupId,
      canRollInit: game.user.isGM && !!combat.started,
      color: group.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null,
      combatants: await Promise.all(
        [...(group.members ?? [])].map(c => this.#prepareCombatantShape(c, declarations, isDeclarationPhase, round))
      )
    })));

    // Combatants with no group — use _source.group (raw string ID) to avoid the same issue.
    context.unassigned = await Promise.all(
      combat.combatants
        .filter(c => !c._source.group)
        .map(c => this.#prepareCombatantShape(c, declarations, isDeclarationPhase, round))
    );
  }

  async #getThumbnail(combatant) {
    const source = combatant._source.img ?? combatant.img;
    const hit = this.#thumbCache.get(combatant.id);
    if ( hit?.img === source ) return hit.thumb;
    const thumb = await this._getCombatantThumbnail(combatant);
    this.#thumbCache.set(combatant.id, { img: source, thumb });
    return thumb;
  }

  async #prepareCombatantShape(combatant, declarations, isDeclarationPhase, round) {
    const { id, name, isDefeated, hidden, isOwner } = combatant;
    const img = await this.#getThumbnail(combatant);
    const hasDeclared = id in declarations;
    const isPC = !!combatant.actor?.hasPlayerOwner;
    const groupColor = combatant._source.group
      ? (combatant.parent?.groups?.get(combatant._source.group)?.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null)
      : null;

    let declaration = null;
    if ( hasDeclared ) {
      const actions = declarations[id] ?? [];
      declaration = actions.length
        ? actions.map(aid => this.#resolveActionLabel(aid)).join(", ")
        : game.i18n.localize("OSRPHASE.Declaration.None");
    }

    return {
      id, name, img, isDefeated, hidden, isOwner, isPC,
      groupId: combatant._source.group ?? "",
      groupColor,
      declaration,
      hasDeclared,
      isPending: isDeclarationPhase && !hasDeclared && isPC,
      isActive: round.activeCombatantId === id,
      initiative: round.individualInit.get(id) ?? null
    };
  }

  #resolveActionLabel(actionId) {
    for ( const node of phaseEngine.chain ?? [] ) {
      const action = node.actions?.find(a => a.id === actionId);
      if ( action ) return game.i18n.localize(action.label);
    }
    return actionId;
  }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  /**
   * Override to guard against null element and use our combatant selector instead of
   * the native `.combatant[data-combatant-id]` which doesn't exist in our template.
   * @override
   */
  hoverCombatant(combatant, hover) {
    const trackers = [this.element];
    if ( this.popout?.rendered ) trackers.push(this.popout.element);
    for ( const tracker of trackers ) {
      if ( !tracker ) continue;
      const li = tracker.querySelector(`.osr-tracker__combatant[data-combatant-id="${combatant.id}"]`);
      li?.classList.toggle("hover", hover);
    }
  }

  /** @override */
  async _onRender(context, options) {
    // Native CombatTracker._onRender queries for DOM elements that only exist in the
    // vanilla template. Swallow the error so our wiring below always runs.
    try {
      await super._onRender(context, options);
    } catch (_err) { /* expected — native tracker DOM not present */ }

    if ( !this.element ) return;

    if ( this.#stateChangedHookId === null ) {
      this.#stateChangedHookId = subscribeRender(this);
    }

    // Sync engine to whichever combat the tracker is viewing (driven by the tracker header).
    const viewed = this.viewed;
    if ( viewed && viewed !== phaseEngine.combat && game.combats?.has(viewed.id) ) {
      phaseEngine.switchCombat(viewed);
    }

    this.#wirePickers();
  }

  #wirePickers() {
    this.#pickerAbort?.abort();
    this.#pickerAbort = new AbortController();
    const { signal } = this.#pickerAbort;

    // Remove previously body-mounted dropdowns before re-wiring.
    for ( const dropdown of this.#pickerDropdowns.values() ) dropdown.remove();
    this.#pickerDropdowns.clear();

    for ( const picker of this.element.querySelectorAll(".osr-tracker__group-picker") ) {
      const swatch   = picker.querySelector(".osr-tracker__group-swatch");
      const dropdown = picker.querySelector(".osr-tracker__group-picker__dropdown");
      if ( !swatch || !dropdown ) continue;

      // Append to body so position:fixed is relative to the viewport, not the sidebar transform.
      document.body.appendChild(dropdown);
      this.#pickerDropdowns.set(picker, dropdown);

      swatch.addEventListener("click", e => {
        e.stopPropagation();
        const isOpen = dropdown.classList.contains("is-open");
        this.#closeAllPickers();
        if ( !isOpen ) {
          const rect = swatch.getBoundingClientRect();
          dropdown.style.top  = `${rect.bottom + 2}px`;
          dropdown.style.left = `${rect.left}px`;
          dropdown.classList.add("is-open");
        }
      }, { signal });

      for ( const option of dropdown.querySelectorAll(".osr-tracker__group-picker__option") ) {
        option.addEventListener("click", async e => {
          e.stopPropagation();
          const combatantId = picker.dataset.combatantId;
          const groupId     = option.dataset.value || null;
          this.#closeAllPickers();
          if ( combatantId && this.viewed ) {
            await this.viewed.updateEmbeddedDocuments("Combatant", [{ _id: combatantId, group: groupId }]);
          }
        }, { signal });
      }
    }

    document.addEventListener("click", () => this.#closeAllPickers(), { signal });

    for ( const li of this.element.querySelectorAll(".osr-tracker__combatant[data-combatant-id]") ) {
      const id = li.dataset.combatantId;
      li.addEventListener("mouseenter", () => this.#setTokenHighlight(id, true), { signal });
      li.addEventListener("mouseleave", () => this.#setTokenHighlight(id, false), { signal });
      li.addEventListener("click", e => {
        if ( e.target.closest(".osr-tracker__combatant-controls, .osr-tracker__group-picker") ) return;
        this.#selectToken(id);
      }, { signal });
    }
  }

  #selectToken(combatantId) {
    const combatant = this.viewed?.combatants.get(combatantId);
    const tokenId = combatant?.token?.id;
    const token = tokenId ? canvas.tokens?.get(tokenId) : null;
    if ( !token ) return;
    token.control({ releaseOthers: true });
    canvas.animatePan(token.center);
  }

  #setTokenHighlight(combatantId, active) {
    if ( active ) this.#highlightedCombatantId = combatantId;
    else if ( this.#highlightedCombatantId === combatantId ) this.#highlightedCombatantId = null;

    const combatant = this.viewed?.combatants.get(combatantId);

    // Highlight this tracker row
    if ( combatant ) this.hoverCombatant(combatant, active);

    // Cross-highlight the NPC declaration dialog row (NPCs only)
    if ( !combatant?.actor?.hasPlayerOwner ) {
      const gmDlg = foundry.applications.instances.get("osr-gm-declaration-dialog");
      gmDlg?.element
        ?.querySelector(`.gm-decl__row[data-combatant-id="${combatantId}"]`)
        ?.classList.toggle("is-highlighted", active);
    }
  }

  #closeAllPickers() {
    for ( const dropdown of this.#pickerDropdowns.values() ) {
      dropdown.classList.remove("is-open");
    }
  }

  /** @override */
  _onClose(options) {
    unsubscribeRender(this.#stateChangedHookId);
    this.#stateChangedHookId = null;
    if ( this.#highlightedCombatantId ) {
      this.#setTokenHighlight(this.#highlightedCombatantId, false);
      this.#highlightedCombatantId = null;
    }
    this.#pickerAbort?.abort();
    this.#pickerAbort = null;
    for ( const dropdown of this.#pickerDropdowns.values() ) dropdown.remove();
    this.#pickerDropdowns.clear();
    this.#thumbCache.clear();
    this.#thumbCacheCombatId = null;
    super._onClose(options);
  }

  /* -------------------------------------------- */
  /*  Action Handlers                             */
  /* -------------------------------------------- */

  static async _onCreateGroup(_event, _target) {
    const combat = this.viewed;
    if ( !combat ) return;

    const { DialogV2 } = foundry.applications.api;
    let name = null;
    let color = "#888888";

    await DialogV2.wait({
      window: { title: game.i18n.localize("OSRPHASE.Tracker.CreateGroupTitle"), icon: "fa-solid fa-users" },
      content: `<div style="display:flex;flex-direction:column;gap:8px;padding:4px 0">
        <div class="form-group">
          <label>${game.i18n.localize("OSRPHASE.Tracker.GroupNameLabel")}</label>
          <input type="text" name="grp-name" value="${game.i18n.localize("OSRPHASE.Tracker.NewGroup")}" style="width:100%">
        </div>
        <div class="form-group">
          <label>${game.i18n.localize("OSRPHASE.DefaultGroups.ColorLabel")}</label>
          <input type="color" name="grp-color" value="#888888">
        </div>
      </div>`,
      buttons: [{
        action: "create",
        label: game.i18n.localize("OSRPHASE.Tracker.CreateGroupButton"),
        icon: "fa-solid fa-plus",
        default: true,
        callback: (_event, button) => {
          const root = button.closest(".application");
          name  = root?.querySelector("[name=grp-name]")?.value?.trim() || null;
          color = root?.querySelector("[name=grp-color]")?.value ?? "#888888";
        }
      }],
      rejectClose: false
    });

    if ( !name ) return;
    await combat.createEmbeddedDocuments("CombatantGroup", [{
      name,
      flags: { [MODULE_ID]: { [FLAGS.GROUP_COLOR]: color } }
    }]);
  }

  static async _onDeleteGroup(_event, target) {
    const groupId = target.closest("[data-group-id]")?.dataset.groupId;
    if ( !groupId || !this.viewed ) return;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("OSRPHASE.Tracker.DeleteGroupTitle") },
      content: `<p>${game.i18n.localize("OSRPHASE.Tracker.DeleteGroupConfirm")}</p>`
    });
    if ( !confirmed ) return;
    const members = this.viewed.combatants.filter(c => c.group === groupId);
    if ( members.length ) {
      await this.viewed.updateEmbeddedDocuments("Combatant",
        members.map(c => ({ _id: c.id, group: null }))
      );
    }
    await this.viewed.deleteEmbeddedDocuments("CombatantGroup", [groupId]);
  }

  static async _onRollGroupInitiative(_event, target) {
    const groupId = target.closest("[data-group-id]")?.dataset.groupId;
    if ( !groupId || !this.viewed ) return;
    const group = this.viewed.groups.get(groupId);
    if ( !group ) return;

    const initNode = (phaseEngine.chain ?? []).find(n => n.type === PHASE_TYPES.INITIATIVE);
    const formula = initNode?.formula ?? "1d6";

    const roll = await new Roll(formula).evaluate();
    await group.update({ initiative: roll.total });
    await roll.toMessage({
      flavor: game.i18n.format("OSRPHASE.Tracker.InitiativeRoll", { name: group.name })
    });
    if ( phaseEngine.combat === this.viewed ) await phaseEngine.rebuildExpansion();
  }

  static async _onStartCombat(_event, _target) {
    await this.viewed?.startCombat();
  }

  static async _onEndCombat(_event, _target) {
    await this.viewed?.endCombat();
  }
}
