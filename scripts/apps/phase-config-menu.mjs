import { MODULE_ID, SETTINGS } from "../const.mjs";
import { DEFAULT_BX_CHAIN } from "../engine/default-chain.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Stub editor for the phase chain. Displays the current chain as read-only JSON and lets
 * the user reset to the B/X default. A full drag-and-drop editor is a deferred follow-up.
 */
export class PhaseConfigMenu extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "osr-phase-config-menu",
    classes: ["osr-phase-config-menu"],
    tag: "form",
    window: {
      title: "OSRPHASE.ConfigMenu.Title",
      contentClasses: ["standard-form"],
      icon: "fa-solid fa-sliders"
    },
    position: { width: 560, height: "auto" },
    actions: {
      reset: PhaseConfigMenu.#onReset,
      close: PhaseConfigMenu.#onClose
    }
  };

  static PARTS = {
    body: {
      root: true,
      template: `modules/${MODULE_ID}/templates/phase-config-menu.hbs`
    }
  };

  /** @override */
  async _prepareContext(_options) {
    let chain;
    try { chain = game.settings.get(MODULE_ID, SETTINGS.PHASE_CHAIN); }
    catch ( _err ) { chain = DEFAULT_BX_CHAIN; }
    return {
      chainJson: JSON.stringify(chain ?? DEFAULT_BX_CHAIN, null, 2)
    };
  }

  static async #onReset(_event, _target) {
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: "OSRPHASE.ConfigMenu.Title" },
      content: `<p>${game.i18n.localize("OSRPHASE.ConfigMenu.ResetConfirm")}</p>`
    });
    if ( !confirmed ) return;
    await game.settings.set(MODULE_ID, SETTINGS.PHASE_CHAIN, foundry.utils.deepClone(DEFAULT_BX_CHAIN));
    this.render();
  }

  static async #onClose(_event, _target) {
    this.close();
  }
}
