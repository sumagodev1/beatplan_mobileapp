/**
 * Form engine contract (PHASE6_CONTRACT §3). The engine itself lives in beatplan_back/packages/form-engine and is
 * vendored by `npm run gen:api`; these are the shapes the app (renderer, approvals, caches) depends on.
 * Labels and messages are i18n data ({ en, hi, mr } / error codes), never English text from the engine.
 */
export type FormLabels = Partial<Record<'en' | 'hi' | 'mr', string>>;

/** JSONLogic expression (safe subset, §0). */
export type Logic = unknown;

export const FIELD_TYPES = [
  'text', 'longtext', 'number', 'decimal', 'currency', 'date', 'time', 'datetime', 'dropdown', 'multiselect', 'radio',
  'checkbox', 'photo', 'signature', 'file', 'qr', 'geo', 'rating', 'section', 'repeat', 'calculated', 'lookup',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export type FieldOption = { value: string; labels: FormLabels };

export type FormField = {
  key: string;
  type: FieldType | string;
  labels: FormLabels;
  help?: FormLabels;
  required?: boolean;
  readOnly?: boolean;
  hidden?: boolean;
  default?: unknown;
  min?: number | string;
  max?: number | string;
  minLength?: number;
  maxLength?: number;
  regex?: string;
  step?: number;
  /** Static options, or `master:<listKey>` (tenant master list, pulled offline). */
  options?: FieldOption[] | string;
  visibleIf?: Logic;
  requiredIf?: Logic;
  readOnlyIf?: Logic;
  /** calculated: JSONLogic expression (read-only result). */
  expression?: Logic;
  unique?: boolean;
  /** lookup: master list or entity; `multiple` = multi-select lookup. */
  lookup?: { source: 'master' | 'entity'; key: string; multiple?: boolean };
  /** Dependent list: options filtered by the selected value of this (parent) field. */
  parentField?: string;
  /** multiselect / photo: maximum count. rating: maximum stars (default 5). */
  maxItems?: number;
  /** currency: ISO 4217 code (display only). */
  currency?: string;
  /** repeat: child fields and row bounds. */
  fields?: FormField[];
  minRows?: number;
  maxRows?: number;
  [extra: string]: unknown;
};

export type FormRule = { key: string; expression: Logic; path?: string; message?: string };

export type FormSchema = { schemaVersion: number; fields: FormField[]; sections?: unknown[]; rules?: FormRule[] };

/** Stable error codes (§3). */
export type FormErrorCode = 'REQUIRED' | 'MIN' | 'MAX' | 'PATTERN' | 'TYPE' | 'OPTION' | 'UNIQUE' | 'RULE' | (string & {});
export type FormError = { path: string; code: FormErrorCode; params?: Record<string, unknown> };

/** Option sets the caller resolved for `master:<listKey>` / lookup fields (value = master code). */
export type MasterOption = { value: string; labels: FormLabels; parent?: string | null };

export type EngineContext = {
  /** Local date (YYYY-MM-DD) for `today` / date rules. */
  today?: string;
  /** Master lists by key (for OPTION checks of master-backed fields). Missing list → not checked here. */
  masters?: Record<string, MasterOption[]>;
  [extra: string]: unknown;
};

export type EvaluateResult = {
  visible: Record<string, boolean>;
  required: Record<string, boolean>;
  readOnly: Record<string, boolean>;
  calculated: Record<string, unknown>;
  errors: FormError[];
};

export type FormValues = Record<string, unknown>;
