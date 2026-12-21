/**
 * Configuration of an app through the platform API (contract §3.9): saved views and panels as resources and actions
 * under the app's extensions scopes, over the app's own storage (`ViewStore` / `PanelStore`) or the kit's default
 * tables (`savedViewsTable` / `panelsTable` + `drizzleViewStore` / `drizzlePanelStore`).
 *
 *   const views = createViewApi({ app, rights, store, lists, listContext, ownerOf, resourceCtx, actionCtx });
 *   const panels = createPanelApi({ app, rights, store, placements, settingsPath, requires, catalog, perPlacement, … });
 *   createPlatformApi({ resources: [...own, views.resource, panels.resource], actions: [...own, ...views.actions, ...panels.actions] });
 */
export * from "./common";
export * from "./texts";
export * from "./views";
export * from "./panels";
export * from "./store";
