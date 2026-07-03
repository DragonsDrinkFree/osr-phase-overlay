import { MODULE_ID, FLAGS } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { flattenPhaseNodes } from "../engine/chain-utils.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class GMDeclarationDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @type {string|null} Combatant id whose token is currently highlighted on the canvas */
  #highlightedId = null;

  /** @type {AbortController|null} Cleans up row listeners on re-render/close */
  #abortCtrl = null;

  static DEFAULT_OPTIONS = {
    id: "osr-gm-declaration-dialog",
    tag: "form",
    window: {
      title: "OSRPHASE.GMDeclaration.Title",
      icon: "fa-solid fa-chess-rook"
    },
    position: { width: 440, height: "auto" },
    actions: { confirm: GMDeclarationDialog.#onConfirm }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/gm-declaration-dialog.hbs` }
  };

  /** @override */
  async _prepareContext(_options) {
    const combat = phaseEngine.combat;
    if ( !combat ) return { groups: [], hasNPCs: false };

    // Resolve available actions from the active declaration node
    const current = phaseEngine.current();
    const node = flattenPhaseNodes(phaseEngine.chain).find(n => n.id === current?.nodeId);
    const actionDefs = (node?.actions ?? []).map(a => ({
      id: a.id,
      label: game.i18n.localize(a.label)
    }));

    const declared = phaseEngine.state?.declarations ?? {};
    const groupMap = new Map(); // groupKey → { id, name, color, combatants[] }

    for ( const combatant of combat.combatants ) {
      if ( combatant.actor?.hasPlayerOwner ) continue;

      const groupId  = combatant._source.group ?? null;
      const group    = groupId ? combat.groups?.get(groupId) : null;
      const key      = groupId ?? "__unassigned__";

      if ( !groupMap.has(key) ) {
        groupMap.set(key, {
          id:    key,
          name:  group?.name ?? game.i18n.localize("OSRPHASE.Tracker.Unassigned"),
          color: group?.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null,
          combatants: []
        });
      }

      const existing = declared[combatant.id];
      const selectedAction = Array.isArray(existing) ? (existing[0] ?? "") : "";

      groupMap.get(key).combatants.push({
        id:   combatant.id,
        name: combatant.name,
        img:  combatant.img,
        // Pre-compute isSelected per action to avoid relying on the `eq` HBS helper
        declarationOptions: actionDefs.map(a => ({ ...a, isSelected: selectedAction === a.id }))
      });
    }

    return {
      groups:  [...groupMap.values()],
      hasNPCs: groupMap.size > 0
    };
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    this.#abortCtrl?.abort();
    this.#abortCtrl = new AbortController();
    const { signal } = this.#abortCtrl;
    for ( const row of this.element.querySelectorAll(".gm-decl__row[data-combatant-id]") ) {
      const id = row.dataset.combatantId;
      row.addEventListener("mouseenter", () => this.#setTokenHighlight(id, true), { signal });
      row.addEventListener("mouseleave", () => this.#setTokenHighlight(id, false), { signal });
      row.addEventListener("click", e => {
        if ( e.target.closest("select, button") ) return;
        const tokenId = phaseEngine.combat?.combatants.get(id)?.token?.id;
        const token = tokenId ? canvas.tokens?.get(tokenId) : null;
        if ( !token ) return;
        token.control({ releaseOthers: true });
        canvas.animatePan(token.center);
      }, { signal });
    }
  }

  /** @override */
  _onClose(options) {
    this.#abortCtrl?.abort();
    this.#abortCtrl = null;
    if ( this.#highlightedId ) {
      this.#setTokenHighlight(this.#highlightedId, false);
      this.#highlightedId = null;
    }
    super._onClose?.(options);
  }

  #setTokenHighlight(combatantId, active) {
    if ( active ) this.#highlightedId = combatantId;
    else if ( this.#highlightedId === combatantId ) this.#highlightedId = null;

    // Cross-highlight the tracker row
    const combatant = phaseEngine.combat?.combatants.get(combatantId);
    if ( combatant ) ui.combat?.hoverCombatant(combatant, active);
  }

  static async #onConfirm(_event, _target) {
    if ( !this.element ) return;
    for ( const sel of this.element.querySelectorAll("select[data-combatant-id]") ) {
      const combatantId = sel.dataset.combatantId;
      const actionId    = sel.value || null;   // "" → null = "No Declaration"
      await phaseEngine.recordDeclaration(combatantId, actionId);
    }
    await this.close();
  }
}
