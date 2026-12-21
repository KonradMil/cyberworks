/**
 * Client-safe part of the automation presets mechanism (subpath `@mikroapps/app-kit/platform/automations/presets`):
 * `presetOf`, `ruleSummary`, `scheduleSummary`, the preset types and the Polish automation texts they read. Its import
 * graph is the pure core only (zod) – no drizzle, no `node:` – so editors in client components can use it. The
 * server host (`@mikroapps/app-kit/platform/automations`) exports the same functions.
 */
export { presetOf, ruleSummary, scheduleSummary, type RulePreset, type TriggerPreset } from "./presets";
export { automationTextsPl, mergeAutomationTexts, type AutomationTexts, type AutomationTextsOverride } from "./messages";
