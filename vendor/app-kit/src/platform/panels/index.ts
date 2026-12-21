/** Server side of the `panel` extension point: page view, picker, "add new", editor data (pure core: `../../panels`). */
export * from "./service";
export * from "./editor";
export { getMany as getPanelObjects, getObject as getPanelObject, listObjects, GET_CONCURRENCY, GET_MANY_MAX } from "./remote";
