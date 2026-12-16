/**
 * Where-object evaluator.
 *
 * A where-object is a structured JSON predicate. The format is small,
 * additive, and YAML/JSON-native — there is no DSL or parser. The same
 * predicate travels from author YAML, through transports, to backends
 * (which translate to their native query language) or to this evaluator
 * (which walks the object against a record).
 *
 * ⭐ ONE LANGUAGE, ONE MEANING PER OPERATOR, on every lane. A compiled site
 * evaluates a query here; a host that answers queries evaluates the same
 * language at the source. The set below is the language ruled on 2026-09-13
 * [Diego] for a stored query and a question alike, so a query answers the same
 * wherever it is asked. ⛔ Until then this evaluator had `like` and `nin` and none
 * of `contains`, `starts_with`, `ends_with`, and it read `exists`, comparisons on
 * a list and an empty `and` differently (measured).
 *
 * Shape:
 *
 *   {
 *     // Top-level keys are field names; values are the values to match.
 *     // Implicit AND across keys.
 *     department: 'biology',
 *     tenured: true,
 *
 *     // For non-equality, the value is an operator object.
 *     start_year: { gte: 2010 },
 *     rank: { in: ['associate', 'full'] },
 *     title: { starts_with: 'the' },
 *
 *     // Explicit composition keys at any nesting level.
 *     and: [{ tenured: true }, { rank: 'full' }],
 *     or:  [{ rank: 'full' }, { years_in_role: { gte: 10 } }],
 *     not: { department: 'emeritus' },
 *   }
 *
 * Operators (in operator-object form):
 *
 *   eq            Equal (also implicit when the value is bare).
 *   ne            Not equal.
 *   gt/gte        Greater than / greater than or equal.
 *   lt/lte        Less than / less than or equal.
 *   in            Equal to one of the listed values.
 *   not_in        Equal to none of the listed values.
 *   exists        `true`: the field has a value — not missing, null, "" or [].
 *                 `false`: it has none.
 *   contains      On a list, holds an item equal to the value; on a text, holds
 *                 the value as a piece of it (plain text, case and accents aside).
 *   starts_with   A text that starts with the value (plain text, case and accents aside).
 *   ends_with     A text that ends with the value (plain text, case and accents aside).
 *
 * ⭐ CASE AND ACCENTS ASIDE: the three text operators compare `folded` texts, so
 * `contains: dali` finds "Teatre-Museu Dalí", `DALÍ` finds "Dali" and `giessen`
 * finds "Gießen". An item of a list still matches whole and exactly, and `eq`
 * compares exactly. (Accents since 2026-12-15, when a host that answers queries set
 * them aside too. A server that runs no JS reproduces what the test vectors generated
 * from this evaluator ask; past them, a host may answer more than a static site.)
 *
 * Composition keys:
 *
 *   and     A non-empty list of sub-predicates; all must match.
 *   or      A non-empty list of sub-predicates; at least one must match.
 *   not     One sub-predicate; must not match.
 *
 * ⭐ A LIST FIELD (`tags: ['news', 'rust']`) holds a condition when ANY member
 * satisfies it: `tags: news` has `news`, `ne: news` does not have it, `not_in`
 * has none of the values, a comparison holds for some member. Values stay typed:
 * `'3'` does not equal `3`. A field a record has no value for satisfies `ne`,
 * `not_in` and `exists: false`, and nothing else.
 *
 * ⛔ A WHERE OUTSIDE THE LANGUAGE SELECTS NO RECORDS — an unknown or retired
 * operator (`like`, `nin`, `under`), an empty `and` / `or`, a text operator with an
 * argument that is empty or nothing but accents. It never falls back to a wider
 * answer. `whereOutsideLanguage` says why, so a producer can refuse the declaration
 * where the author wrote it.
 *
 * Dotted paths descend into nested objects: `tenure.start: { gte: 2015 }` — never one with
 * an empty step, nor one starting at a `$` field (`field-path.js`). ⭐ A
 * path that meets a list descends into each item, and the values it reaches are
 * read as a list field — so `education.degree: PhD` matches a record any of whose
 * `education` entries has that degree. (Kept on this lane by ruling 2026-09-13
 * [Diego]; a host's records service may not answer them.)
 */

import { fieldPathProblem } from './field-path.js'

const OPERATORS = new Set([
  'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'exists', 'contains', 'starts_with', 'ends_with',
])

/** Retired spellings, each with the sentence that names its replacement. */
const RETIRED_OPERATORS = {
  nin: '`nin` is spelled `not_in`',
  like: '`like` is retired — use `starts_with`, `ends_with` or `contains`',
  under: '`under` is retired — a folder branch is `scope:`',
}

/**
 * Why a where-object is outside the language, or null when it is inside.
 *
 * @param {*} where
 * @returns {string|null} the first problem found, as a sentence
 */
export function whereOutsideLanguage(where) {
  if (where == null) return null
  if (typeof where !== 'object' || Array.isArray(where)) return 'a where is an object of conditions'
  for (const [key, value] of Object.entries(where)) {
    const problem = clauseProblem(key, value)
    if (problem) return problem
  }
  return null
}

/**
 * Evaluate a where-object against a single record.
 *
 * @param {Object} where - The where-object predicate.
 * @param {Object} record - The record to test.
 * @returns {boolean} true if the record matches; false for a where outside the language.
 */
export function evaluate(where, record) {
  if (where == null) return true
  if (whereOutsideLanguage(where)) return false
  return test(where, record)
}

/**
 * Filter an array of records by a where-object predicate.
 *
 * @param {Object} where - The where-object predicate.
 * @param {Array<Object>} records - The records to filter.
 * @returns {Array<Object>} Records in source order for which the predicate is true;
 *   none for a where outside the language.
 */
export function match(where, records) {
  if (!Array.isArray(records)) return []
  if (where == null) return records.slice()
  if (whereOutsideLanguage(where)) return []
  return records.filter((r) => test(where, r))
}

// ─── Internals ────────────────────────────────────────────────────

function clauseProblem(key, value) {
  if (key === 'and' || key === 'or') {
    if (!Array.isArray(value) || value.length === 0) return `\`${key}\` takes a non-empty list of conditions`
    for (const sub of value) {
      const problem = sub && typeof sub === 'object' && !Array.isArray(sub)
        ? whereOutsideLanguage(sub)
        : `each item of \`${key}\` is an object of conditions`
      if (problem) return problem
    }
    return null
  }
  if (key === 'not') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return '`not` takes one object of conditions'
    return whereOutsideLanguage(value)
  }
  // A field clause: a bare value, null, or an operator object — under a key that is a
  // field or a path the language admits (`field-path.js`).
  const pathProblem = fieldPathProblem(key)
  if (pathProblem) return pathProblem
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const ops = Object.keys(value)
  if (ops.length === 0) return `the condition on \`${key}\` is empty`
  for (const op of ops) {
    if (RETIRED_OPERATORS[op]) return RETIRED_OPERATORS[op]
    if (!OPERATORS.has(op)) return `\`${op}\` (on \`${key}\`) is not an operator`
    const arg = value[op]
    if ((op === 'in' || op === 'not_in') && !Array.isArray(arg)) return `\`${op}\` takes a list of values`
    if (op === 'exists' && typeof arg !== 'boolean') return '`exists` takes true or false'
    if ((op === 'starts_with' || op === 'ends_with') && (typeof arg !== 'string' || folded(arg) === '')) {
      return `\`${op}\` takes text that is neither empty nor only accents`
    }
    if (op === 'contains' && typeof arg === 'string' && folded(arg) === '') {
      return '`contains` takes a value that is not empty text, nor only accents'
    }
  }
  return null
}

function test(where, record) {
  if (record == null || typeof record !== 'object') return false
  for (const key of Object.keys(where)) {
    if (!testClause(key, where[key], record)) return false
  }
  return true
}

function testClause(key, value, record) {
  if (key === 'and') return value.every((sub) => test(sub, record))
  if (key === 'or') return value.some((sub) => test(sub, record))
  if (key === 'not') return !test(value, record)

  const fieldValue = getPath(record, key)
  if (value === null) return fieldValue === null || fieldValue === undefined
  if (typeof value === 'object' && !Array.isArray(value)) {
    for (const op of Object.keys(value)) {
      if (!testOperator(op, value[op], fieldValue)) return false
    }
    return true
  }
  // Bare value: implicit equality.
  return equals(fieldValue, value)
}

function testOperator(op, arg, fieldValue) {
  switch (op) {
    case 'eq':
      return equals(fieldValue, arg)
    case 'ne':
      return !equals(fieldValue, arg)
    case 'gt':
      return someMember(fieldValue, (v) => comparable(v, arg) && v > arg)
    case 'gte':
      return someMember(fieldValue, (v) => comparable(v, arg) && v >= arg)
    case 'lt':
      return someMember(fieldValue, (v) => comparable(v, arg) && v < arg)
    case 'lte':
      return someMember(fieldValue, (v) => comparable(v, arg) && v <= arg)
    case 'in':
      return arg.some((a) => equals(fieldValue, a))
    case 'not_in':
      return !arg.some((a) => equals(fieldValue, a))
    case 'exists':
      return hasValue(fieldValue) === arg
    case 'contains':
      if (Array.isArray(fieldValue)) return fieldValue.some((v) => v === arg)
      if (typeof fieldValue === 'string' && typeof arg === 'string') {
        return folded(fieldValue).includes(folded(arg))
      }
      return false
    case 'starts_with': {
      const start = folded(arg)
      return someMember(fieldValue, (v) => typeof v === 'string' && folded(v).startsWith(start))
    }
    case 'ends_with': {
      const end = folded(arg)
      return someMember(fieldValue, (v) => typeof v === 'string' && folded(v).endsWith(end))
    }
    default:
      return false
  }
}

/**
 * A text with case and accents set aside: what the text operators compare. An accent with no
 * letter under it, such as `¨` or `΄`, is set aside whole, and `´`, typed for an apostrophe in
 * `d´Aro`, reads as one, as does the Greek oxia, which is `´` to Unicode. Then decomposed by compatibility, so an accent is a combining mark of
 * its own (`é` is `e` and an acute) and a ligature or a symbol the letters it stands for (`ﬁ`
 * is `fi`, `㎒` is `MHz`); lowercased,
 * each letter alone, so a sigma reads as `σ` wherever it falls in a word; the combining
 * diacritical marks dropped; and the letters with no decomposition that stand for plain
 * letters read as them (`ß` ss, `æ` ae, `ł` l, `ɗ` d), as typographic apostrophes, quotes and
 * dashes read as the ones typed (`d’Orsay` is `d'orsay`). The marks of other scripts, such as
 * a Devanagari vowel sign, are letters of their text and stay, and what is left is composed
 * again, so a Korean syllable never matches part of another. The order is the language's:
 * a server reproduces it.
 */
function folded(text) {
  return text
    .replace(SPACING_ACCENTS, (c) => ('\u00b4\u1ffd'.includes(c) ? "'" : ''))
    .normalize('NFKD')
    .toLowerCase() // the one mapping that reads a neighbour, a final sigma, is undone below
    .replace(ACCENTS, '')
    .replace(PLAIN, (c) => PLAIN_FORMS[c])
    .normalize('NFC')
}

/**
 * The spacing accents: what decomposes by compatibility to a space and the marks below, an accent
 * or a line drawn with no letter under it.
 */
const SPACING_ACCENTS = /[\u00a8\u00af\u00b4\u00b8\u02d8-\u02dd\u037a\u0384\u0385\u1fbd\u1fbf-\u1fc1\u1fcd-\u1fcf\u1fdd-\u1fdf\u1fed\u1fee\u1ffd\u1ffe\u2017\u203e\ufe49-\ufe4c\uffe3]/g

/** The combining diacritical marks: the block, its extended and supplement blocks, and the half marks. */
const ACCENTS = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\ufe20-\ufe2f]/g

/** What reads as plain letters or typed punctuation, once decomposed and lowercased. */
const PLAIN_FORMS = {
  ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', ł: 'l', þ: 'th', ı: 'i', ħ: 'h', ŧ: 't',
  ɓ: 'b', ɗ: 'd', ƙ: 'k', ƴ: 'y', ŋ: 'n', ɖ: 'd', ƒ: 'f', ɨ: 'i', ƀ: 'b', ȼ: 'c', ƶ: 'z', ς: 'σ',
}
for (const c of '\u2018\u2019\u201b\u201a\u02bc\u02bb') PLAIN_FORMS[c] = "'"
for (const c of '\u201c\u201d\u201e\u201f') PLAIN_FORMS[c] = '"'
for (const c of '\u2010\u2011\u2012\u2013\u2014\u2015\u2212') PLAIN_FORMS[c] = '-'
const PLAIN = new RegExp(`[${Object.keys(PLAIN_FORMS).join('')}]`, 'g')

/** Equality, typed; a list field equals a value when any member does. */
function equals(fieldValue, arg) {
  if (Array.isArray(fieldValue)) return fieldValue.some((v) => v === arg)
  return fieldValue === arg
}

/** A condition on a value, or on any member when the field holds a list. */
function someMember(fieldValue, predicate) {
  if (Array.isArray(fieldValue)) return fieldValue.some(predicate)
  return predicate(fieldValue)
}

/** Numbers with numbers, text with text (ISO dates compare as text); nothing else. */
function comparable(a, b) {
  if (a == null || b == null) return false
  return typeof a === typeof b && typeof a !== 'object'
}

/** Not missing, null, "" or []. `0` and `false` are values. */
function hasValue(v) {
  if (v === undefined || v === null || v === '') return false
  if (Array.isArray(v) && v.length === 0) return false
  return true
}

/**
 * The value at a (possibly dotted) path. A path that meets a list before it ends
 * descends into each item, and returns the values it reached as one list.
 */
function getPath(record, path) {
  if (typeof path !== 'string') return undefined
  if (path.indexOf('.') === -1) return record[path]
  let current = [record]
  let throughList = false
  for (const segment of path.split('.')) {
    const next = []
    for (const node of current) {
      if (node == null || typeof node !== 'object') continue
      if (Array.isArray(node)) {
        throughList = true
        for (const item of node) {
          if (item != null && typeof item === 'object' && !Array.isArray(item)) next.push(item[segment])
        }
      } else {
        next.push(node[segment])
      }
    }
    current = next
  }
  if (!throughList) return current[0]
  const reached = []
  for (const v of current) {
    if (v === undefined) continue
    if (Array.isArray(v)) reached.push(...v)
    else reached.push(v)
  }
  return reached
}
