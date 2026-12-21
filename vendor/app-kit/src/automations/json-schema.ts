/**
 * The JSON Schema subset as the automation engine uses it: the shared module (`../json-schema`) with the engine's own
 * placeholder grammar (`{{path | formatter}}`, template.ts) as the default for dynamic mode and hint extraction.
 */
import {
  hintedIds as hintedIdsWith,
  validateJsonSchema as validateWith,
  type JsonSchema,
  type PlaceholderSyntax,
  type SchemaIssue,
  type ValidateOptions,
} from "../json-schema";
import { isDynamic, isWholePlaceholder } from "./template";

export * from "../json-schema";

/** `{{path | formatter}}` exactly as the template engine parses it. */
export const TEMPLATE_PLACEHOLDERS: PlaceholderSyntax = { isDynamic, isWhole: isWholePlaceholder };

export function validateJsonSchema(schema: JsonSchema, value: unknown, opts: ValidateOptions = {}): SchemaIssue[] {
  return validateWith(schema, value, { placeholders: TEMPLATE_PLACEHOLDERS, ...opts });
}

export function hintedIds(schema: JsonSchema | undefined, input: unknown, placeholders: PlaceholderSyntax = TEMPLATE_PLACEHOLDERS) {
  return hintedIdsWith(schema, input, placeholders);
}
