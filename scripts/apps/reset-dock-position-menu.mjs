import { MODULE_ID, SETTINGS, DEFAULT_DOCK_STATE } from "../const.mjs";

const { ApplicationV2 } = foundry.applications.api;

/**
 * Not a real window — clicking "Reset Dock Position" in Settings should just prompt for
 * confirmation and reset the current user's own dock state. Renders no DOM and closes
 * itself immediately after the confirm flow resolves.
 */
export class ResetDockPositionMenu extends ApplicationV2 {

  static DEFAULT_OPTIONS = {
    id: "osr-reset-dock-position-menu",
    window: { frame: false, positioned: false }
  };

  /** @override — no HTML to build */
  async _renderHTML(_context, _options) { return null; }

  /** @override — no content to mount */
  _replaceHTML(_result, _content, _options) {}

  /** @override */
  async _onFirstRender(context, options) {
    await super._onFirstRender?.(context, options);

    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window:  { title: game.i18n.localize("OSRPHASE.Settings.ResetDockMenu.Name") },
      content: `<p>${game.i18n.localize("OSRPHASE.Settings.ResetDockMenu.Confirm")}</p>`
    });

    if ( confirmed ) {
      await game.settings.set(MODULE_ID, SETTINGS.DOCK_STATE, foundry.utils.deepClone(DEFAULT_DOCK_STATE));
      ui.notifications?.info(game.i18n.localize("OSRPHASE.Settings.ResetDockMenu.Done"));
    }

    this.close();
  }
}
