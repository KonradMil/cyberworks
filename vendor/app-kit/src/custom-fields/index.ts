/**
 * Custom fields – pure core (no I/O, no app imports). Candidate for extraction into the shared `app-kit` package;
 * apps provide storage (a `jsonb` column per object + a definitions table) and user-facing texts (error codes →
 * their own translations). See types.ts for the model, values.ts for the stored/API value form.
 */
import type { FieldError } from "./types";

export * from "./types";
export * from "./definitions";
export * from "./values";
export * from "./filters";
export * from "./online";

/** English developer-facing message for an error (API `details[].message`); UIs translate `code` themselves. */
export function errorMessage(e: FieldError): string {
  const p = e.params ?? {};
  switch (e.code) {
    case "required":
      return "a value is required";
    case "unknown_field":
      return "unknown or archived custom field";
    case "invalid_type":
      return `expected ${p.expected ?? "another type"}`;
    case "too_long":
      return `at most ${p.max} characters`;
    case "invalid_number":
      return "expected a finite number";
    case "out_of_range":
      return `absolute value at most ${p.max}`;
    case "invalid_date":
      return "expected a calendar date YYYY-MM-DD";
    case "invalid_email":
      return "expected an e-mail address";
    case "invalid_phone":
      return "expected a phone number";
    case "invalid_url":
      return "expected an http(s) URL";
    case "unknown_option":
      return `unknown option id: ${p.option ?? ""}`;
    case "not_an_object":
      return "expected an object of { key: value }";
    case "invalid_key":
      return `key must match [a-z][a-z0-9_]* and have at most ${p.max} characters`;
    case "key_taken":
      return "key already used by another field of this target";
    case "key_immutable":
      return "the key cannot be changed";
    case "type_immutable":
      return "the type cannot be changed";
    case "invalid_field_type":
      return "unknown field type";
    case "limit_reached":
      return `at most ${p.max} fields per target`;
    case "options_required":
      return "a select field needs at least one option";
    case "options_not_allowed":
      return "only select fields have options";
    case "duplicate_option":
      return "duplicate option label";
    case "too_many_options":
      return `at most ${p.max} options`;
    case "invalid_restriction":
      return `expected at most ${p.max} existing service ids`;
    case "restriction_not_allowed":
      return "only booking fields can be limited to services";
  }
}
