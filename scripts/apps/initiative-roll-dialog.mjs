import { MODULE_ID, NETWORK } from "../const.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class InitiativeRollDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  #groupId;
  #combatantId;
  #groupName;
  #formula;
  #combatId;
  #isGM;
  #onRoll;

  static DEFAULT_OPTIONS = {
    classes: ["osr-initiative-roll-dialog"],
    window: { title: "OSRPHASE.InitRoll.Title", icon: "fa-solid fa-dice-d6" },
    position: { width: 300, height: "auto" },
    actions: { roll: InitiativeRollDialog.#onRollAction }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/initiative-roll-dialog.hbs` }
  };

  /**
   * @param {object} options
   * @param {string|null} options.groupId      Group being rolled for (group initiative)
   * @param {string|null} [options.combatantId] Combatant being rolled for (individual initiative)
   * @param {string} options.groupName         Display name of the group or combatant
   */
  constructor({ groupId, combatantId = null, groupName, formula, combatId, isGM, onRoll = null }) {
    // Unique id per roll target so several prompts (one per NPC, or per owned character) can be open at once.
    super({ id: `osr-initiative-roll-dialog-${combatantId ?? groupId}` });
    this.#groupId     = groupId;
    this.#combatantId = combatantId;
    this.#groupName   = groupName;
    this.#formula     = formula;
    this.#combatId    = combatId;
    this.#isGM        = isGM;
    this.#onRoll      = onRoll;
  }

  async _prepareContext() {
    return { groupName: this.#groupName, formula: this.#formula };
  }

  /** @override */
  _onClose(options) {
    // Resolve promise with null if GM closes without rolling
    this.#onRoll?.(null);
    this.#onRoll = null;
    super._onClose?.(options);
  }

  static async #onRollAction() {
    const roll = await new Roll(this.#formula).evaluate();
    await roll.toMessage({
      flavor: game.i18n.format("OSRPHASE.Tracker.InitiativeRoll", { name: this.#groupName })
    });

    if ( this.#isGM && this.#onRoll ) {
      const cb = this.#onRoll;
      this.#onRoll = null;
      cb(roll.total);
    } else {
      game.socket.emit(NETWORK.CHANNEL, {
        type:        NETWORK.TYPES.INITIATIVE_RESULT,
        groupId:     this.#groupId,
        combatantId: this.#combatantId,
        value:       roll.total,
        combatId:    this.#combatId,
        userId:      game.user.id
      });
    }
    await this.close();
  }
}
