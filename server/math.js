// Direct answers for spoken arithmetic: "quanto fa diciassette per ventitré?", "combien font 12 fois 8 ?",
// "what is 15 percent of 80?". A 4B LLM gets these wrong (Qwen3 4B and Qwen3.5 4B both failed 17×23 in the Jarvis
// comparison of 11 December 2026), while the server computes them exactly and at once.
//
// Supported: + - × ÷, "X per cento di Y", squared, cubed, square root, numbers as digits or words in Italian,
// French and English (decimals with virgola / virgule / point). The whole request must be arithmetic: anything else
// ("metti un timer di 12 minuti") returns null and goes to the router as before.
//
// For voice the reply spells the numbers out: Supertonic reads "391" as "il 91", "trecentonovantuno" correctly.

const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’]/g, ' ')

// --- Question words, removed before parsing -------------------------------------------------------------------

const LEAD = [
  /^(hey |ok |ehi )?jarvis,?\s*/,
  /^(mi )?(sai dire|dici|dimmi) /,
  /^(quanto (fa|fanno|e|viene|vengono)|quant e|calcola(mi)?|fammi il conto di|fai) /,
  /^(combien (font|fait|ca fait|donne)|ca fait combien|calcule|dis moi combien (font|fait)) /,
  /^(what is|what s|whats|how much is|how much are|calculate|compute|work out) /,
]
const TRAIL = /\s*(\?|!|\.|,)*\s*$/

// --- Operators, rewritten as symbols ----------------------------------------------------------------------------

const OPS = [
  [/\b(per ?cento|pour ?cent|per ?cent|percent)\s+(di|del|dei|della|delle|de|des|du|of)\b/g, ' %of '],
  [/%\s*(di|del|dei|della|delle|de|des|du|of)\b/g, ' %of '],
  [/\b(radice quadrata|radice|racine carree|racine|square root|root)\s+(di|del|de|du|of)\b/g, ' sqrt '],
  [/\b(al quadrato|au carre|squared)\b/g, ' ^2 '],
  [/\b(al cubo|au cube|cubed)\b/g, ' ^3 '],
  [/\b(diviso per|diviso|divided by|divise par|over)\b/g, ' / '],
  [/[÷/:]/g, ' / '],
  [/\b(moltiplicato per|multiplied by|multiplie par|times|fois|per|x)\b/g, ' * '],
  [/[×*]/g, ' * '],
  [/\b(piu|plus)\b/g, ' + '],
  [/\+/g, ' + '],
  [/\b(meno|moins|minus)\b/g, ' - '],
]

// --- Number words -----------------------------------------------------------------------------------------------

// Italian writes a number as one word ("trecentonovantuno"): split it greedily into these parts.
// Values: a number to add, or { mul } for cento / mila / milione.
const IT_PARTS = Object.entries({
  zero: 0, uno: 1, una: 1, un: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9,
  dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19,
  venti: 20, vent: 20, trenta: 30, trent: 30, quaranta: 40, quarant: 40, cinquanta: 50, cinquant: 50,
  sessanta: 60, sessant: 60, settanta: 70, settant: 70, ottanta: 80, ottant: 80, novanta: 90, novant: 90,
  cento: { mul: 100 }, cent: { mul: 100 }, mille: { mul: 1000 }, mila: { mul: 1000 },
  milione: { mul: 1e6 }, milioni: { mul: 1e6 }, miliardo: { mul: 1e9 }, miliardi: { mul: 1e9 },
}).sort((a, b) => b[0].length - a[0].length)

// French and English number words, one per token ("dix sept", "twenty three")
const WORDS = {
  // French
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12,
  treize: 13, quatorze: 14, quinze: 15, seize: 16, vingt: 20, vingts: 20, trente: 30, quarante: 40, cinquante: 50,
  soixante: 60, cent: { mul: 100 }, cents: { mul: 100 }, mille: { mul: 1000 }, million: { mul: 1e6 }, millions: { mul: 1e6 },
  // English
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: { mul: 100 },
  thousand: { mul: 1000 }, billion: { mul: 1e9 },
}
const DECIMAL_POINT = new Set(['virgola', 'virgule', 'point'])
const NUMBER_JOINERS = new Set(['e', 'et', 'and']) // "mille e tre", "vingt et un", "one hundred and five"

function italianWord(w, i = 0) {
  if (i === w.length) return []
  // Longest part first, with backtracking: "trecentotto" is tre + cent + otto, not tre + cento + "tto"
  for (const [k, v] of IT_PARTS) {
    if (!w.startsWith(k, i)) continue
    const rest = italianWord(w, i + k.length)
    if (rest) return [v, ...rest]
  }
  return null
}

// One token -> list of parts, or null when the token is not a number
function numberParts(tok, lang) {
  if (/^\d+([.,]\d+)*$/.test(tok)) {
    // 1.234 and 1,234 are thousands; 2,5 (it, fr) and 2.5 (en) are decimals
    let s = tok
    if (/^\d{1,3}([.,]\d{3})+$/.test(s) && !(lang === 'en' && /^\d+\.\d{3}$/.test(s))) s = s.replace(/[.,]/g, '')
    s = s.replace(',', '.')
    return Number.isFinite(Number(s)) ? [Number(s)] : null
  }
  if (tok in WORDS) return [WORDS[tok]]
  return italianWord(tok)
}

// Groups consecutive number tokens into one value ("un milione duecentomila", "quatre vingt dix")
function readNumber(tokens, i, lang) {
  let total = 0
  let current = 0
  let decimals = null
  let any = false
  let prev = null
  for (; i < tokens.length; i++) {
    const tok = tokens[i]
    if (any && NUMBER_JOINERS.has(tok) && i + 1 < tokens.length && numberParts(tokens[i + 1], lang)) continue
    if (any && decimals === null && DECIMAL_POINT.has(tok)) {
      decimals = ''
      continue
    }
    const parts = numberParts(tok, lang)
    if (!parts) break
    if (decimals !== null) {
      // "virgola trentatré" -> .33, "virgola zero cinque" -> .05
      decimals += parts.reduce((a, p) => (typeof p === 'number' ? a + p : a), 0)
      any = true
      continue
    }
    for (const p of parts) {
      if (typeof p === 'number') {
        // quatre-vingt(s): 4 × 20
        if (p === 20 && prev === 4 && tok.startsWith('vingt')) current += 76
        else current += p
        prev = p
      } else if (p.mul === 100) {
        current = (current || 1) * 100
      } else {
        total += (current || 1) * p.mul
        current = 0
      }
    }
    any = true
  }
  if (!any) return null
  let value = total + current
  if (decimals) value = Number(`${value}.${decimals}`)
  return { value, next: i }
}

// --- Parser -----------------------------------------------------------------------------------------------------

function tokenize(q, lang) {
  // French hyphens join number words ("dix-sept"); a hyphen between digits or spaces is a minus
  let s = q.replace(/([a-z])-([a-z])/g, '$1 $2').replace(/(\d)\s*x\s*(\d)/g, '$1 * $2')
  s = s.replace(/(\d)\s*%/g, '$1 % ')
  for (const [re, sym] of OPS) s = s.replace(re, sym)
  s = s.replace(/(^|\s)-(\s|\d)/g, '$1 - $2').replace(/(\d)-(\d)/g, '$1 - $2')
  const raw = s.split(/\s+/).filter(Boolean)
  // Articles before a number or a root: "il 17%", "la radice", "the square root"
  const tokens = raw.filter((t) => !/^(il|lo|la|l|le|the|of)$/.test(t))
  const out = []
  for (let i = 0; i < tokens.length; ) {
    const t = tokens[i]
    if (['+', '-', '*', '/', '%of', 'sqrt', '^2', '^3'].includes(t)) {
      out.push({ op: t })
      i++
      continue
    }
    const n = readNumber(tokens, i, lang)
    if (!n) return null
    out.push({ num: n.value })
    i = n.next
  }
  return out
}

// expr := term (('+'|'-') term)* ; term := factor (('*'|'/'|'%of') factor)* ; factor := ['-'] ['sqrt'] num ['^2'|'^3']
function parse(tokens) {
  let i = 0
  const peek = () => tokens[i]
  function factor() {
    let neg = false
    let root = false
    if (peek()?.op === '-') {
      neg = true
      i++
    }
    if (peek()?.op === 'sqrt') {
      root = true
      i++
    }
    const t = tokens[i++]
    if (!t || t.num === undefined) throw new Error('number expected')
    let node = { num: t.num }
    if (root) node = { op: 'sqrt', a: node }
    if (peek()?.op === '^2' || peek()?.op === '^3') node = { op: tokens[i++].op, a: node }
    return neg ? { op: 'neg', a: node } : node
  }
  function term() {
    let node = factor()
    while (['*', '/', '%of'].includes(peek()?.op)) {
      const op = tokens[i++].op
      node = { op, a: node, b: factor() }
    }
    return node
  }
  function expr() {
    let node = term()
    while (['+', '-'].includes(peek()?.op)) {
      const op = tokens[i++].op
      node = { op, a: node, b: term() }
    }
    return node
  }
  const tree = expr()
  if (i !== tokens.length) throw new Error('trailing tokens')
  return tree
}

function evaluate(n) {
  if (n.num !== undefined) return n.num
  const a = evaluate(n.a)
  const b = n.b ? evaluate(n.b) : null
  switch (n.op) {
    case '+': return a + b
    case '-': return a - b
    case '*': return a * b
    case '/': return a / b
    case '%of': return (a * b) / 100
    case 'sqrt': return Math.sqrt(a)
    case '^2': return a * a
    case '^3': return a * a * a
    case 'neg': return -a
  }
  return NaN
}

const hasOperation = (n) => n.num === undefined

// --- Language ---------------------------------------------------------------------------------------------------

const LANG_HINTS = [
  ['fr', /\b(combien|fois|moins|divise|font|fait|calcule|racine|carre|cube|pour cent|virgule)\b|\b(dix|vingt|trente|quarante|cinquante|soixante|deux|trois|quatre|cinq|huit|neuf)\b/],
  ['en', /\b(what|how much|times|minus|divided|multiplied|squared|cubed|square root|percent|point|calculate)\b|\b(one|two|three|four|five|seven|eight|nine|ten|twenty|thirty|hundred|thousand)\b/],
  ['it', /\b(quanto|fa|per|piu|meno|diviso|moltiplicato|radice|quadrato|cubo|virgola|calcola)\b/],
]

// --- Numbers as words -------------------------------------------------------------------------------------------

const IT_UNITS = ['zero', 'uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci', 'undici', 'dodici', 'tredici', 'quattordici', 'quindici', 'sedici', 'diciassette', 'diciotto', 'diciannove']
const IT_TENS = ['', '', 'venti', 'trenta', 'quaranta', 'cinquanta', 'sessanta', 'settanta', 'ottanta', 'novanta']

function itBelow1000(n) {
  const h = Math.floor(n / 100)
  const r = n % 100
  let s = h === 0 ? '' : h === 1 ? 'cento' : IT_UNITS[h] + 'cento'
  let rest = ''
  if (r < 20) rest = r ? IT_UNITS[r] : ''
  else {
    const u = r % 10
    let t = IT_TENS[Math.floor(r / 10)]
    if (u === 1 || u === 8) t = t.slice(0, -1) // ventuno, trentotto
    rest = t + (u ? IT_UNITS[u] : '')
  }
  if (s && /^o/.test(rest)) s = s.slice(0, -1) // centotto, centottanta
  return s + rest
}

function itWords(n) {
  if (n === 0) return 'zero'
  const parts = []
  const mil = Math.floor(n / 1e6)
  const th = Math.floor((n % 1e6) / 1000)
  const r = n % 1000
  if (mil) parts.push(mil === 1 ? 'un milione' : `${itWords(mil)} milioni`)
  let tail = ''
  if (th) tail += th === 1 ? 'mille' : `${itBelow1000(th)}mila`
  if (r) tail += itBelow1000(r)
  // A final "tre" in a compound is "tré": ventitré, centotré (not "tre" alone)
  if (tail.length > 3 && tail.endsWith('tre')) tail = tail.slice(0, -3) + 'tré'
  if (tail) parts.push(tail)
  return parts.join(' ')
}

const FR_UNITS = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf']
const FR_TENS = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante']

function frBelow100(n) {
  if (n < 20) return FR_UNITS[n]
  const t = Math.floor(n / 10)
  const u = n % 10
  if (t === 7) return u === 1 ? 'soixante et onze' : `soixante-${FR_UNITS[10 + u]}`
  if (t === 8) return u === 0 ? 'quatre-vingts' : `quatre-vingt-${FR_UNITS[u]}`
  if (t === 9) return `quatre-vingt-${FR_UNITS[10 + u]}`
  if (u === 0) return FR_TENS[t]
  if (u === 1) return `${FR_TENS[t]} et un`
  return `${FR_TENS[t]}-${FR_UNITS[u]}`
}

function frBelow1000(n, final) {
  const h = Math.floor(n / 100)
  const r = n % 100
  let s = h === 0 ? '' : h === 1 ? 'cent' : `${FR_UNITS[h]} cent${r === 0 && final ? 's' : ''}`
  if (r) s += (s ? ' ' : '') + (r === 80 && !final ? 'quatre-vingt' : frBelow100(r))
  return s
}

function frWords(n) {
  if (n === 0) return 'zéro'
  const parts = []
  const mil = Math.floor(n / 1e6)
  const th = Math.floor((n % 1e6) / 1000)
  const r = n % 1000
  if (mil) parts.push(mil === 1 ? 'un million' : `${frWords(mil)} millions`)
  if (th) parts.push(th === 1 ? 'mille' : `${frBelow1000(th, false)} mille`)
  if (r) parts.push(frBelow1000(r, true))
  return parts.join(' ')
}

const EN_UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function enBelow1000(n) {
  const h = Math.floor(n / 100)
  const r = n % 100
  let s = h ? `${EN_UNITS[h]} hundred` : ''
  if (r) {
    const w = r < 20 ? EN_UNITS[r] : EN_TENS[Math.floor(r / 10)] + (r % 10 ? `-${EN_UNITS[r % 10]}` : '')
    s += (s ? ' and ' : '') + w
  }
  return s
}

function enWords(n) {
  if (n === 0) return 'zero'
  const parts = []
  const mil = Math.floor(n / 1e6)
  const th = Math.floor((n % 1e6) / 1000)
  const r = n % 1000
  if (mil) parts.push(`${enWords(mil)} million`)
  if (th) parts.push(`${enBelow1000(th)} thousand`)
  if (r) parts.push((parts.length && r < 100 ? 'and ' : '') + enBelow1000(r))
  return parts.join(' ')
}

const INT_WORDS = { it: itWords, fr: frWords, en: enWords }
const DIGIT_WORDS = { it: IT_UNITS, fr: FR_UNITS, en: EN_UNITS }
const WORD = {
  it: { minus: 'meno', point: 'virgola', about: 'circa', '+': 'più', '-': 'meno', '*': 'per', '/': 'diviso', '%of': (a, b) => `il ${a} per cento di ${b}`, sqrt: (a) => `la radice quadrata di ${a}`, '^2': (a) => `${a} al quadrato`, '^3': (a) => `${a} al cubo` },
  fr: { minus: 'moins', point: 'virgule', about: 'environ', '+': 'plus', '-': 'moins', '*': 'fois', '/': 'divisé par', '%of': (a, b) => `${a} pour cent de ${b}`, sqrt: (a) => `la racine carrée de ${a}`, '^2': (a) => `${a} au carré`, '^3': (a) => `${a} au cube` },
  en: { minus: 'minus', point: 'point', about: 'about', '+': 'plus', '-': 'minus', '*': 'times', '/': 'divided by', '%of': (a, b) => `${a} percent of ${b}`, sqrt: (a) => `the square root of ${a}`, '^2': (a) => `${a} squared`, '^3': (a) => `${a} cubed` },
}
const LOCALE = { it: 'it-IT', fr: 'fr-FR', en: 'en-GB' }

// A number for the reply: spelled out for voice, digits otherwise. Two decimals at most.
function say(x, lang, voice) {
  const v = Math.round(x * 100) / 100
  if (!voice) return v.toLocaleString(LOCALE[lang], { maximumFractionDigits: 2 })
  const neg = v < 0
  const [int, dec] = Math.abs(v).toFixed(2).replace(/\.?0+$/, '').split('.')
  let s = INT_WORDS[lang](Number(int))
  if (dec) {
    // English reads decimals digit by digit; Italian and French as a number unless it starts with zero
    const decWords = lang === 'en' || dec.startsWith('0') ? [...dec].map((d) => DIGIT_WORDS[lang][d]).join(' ') : INT_WORDS[lang](Number(dec))
    s += ` ${WORD[lang].point} ${decWords}`
  }
  return neg ? `${WORD[lang].minus} ${s}` : s
}

function echo(n, lang, voice) {
  const w = WORD[lang]
  if (n.num !== undefined) return say(n.num, lang, voice)
  if (n.op === 'neg') return `${w.minus} ${echo(n.a, lang, voice)}`
  if (typeof w[n.op] === 'function') return w[n.op](echo(n.a, lang, voice), n.b ? echo(n.b, lang, voice) : undefined)
  return `${echo(n.a, lang, voice)} ${w[n.op]} ${echo(n.b, lang, voice)}`
}

function sentence(tree, result, lang, voice) {
  const rounded = Math.round(result * 100) / 100 !== result
  const r = `${rounded ? `${WORD[lang].about} ` : ''}${say(result, lang, voice)}`
  const e = echo(tree, lang, voice)
  const s = lang === 'fr' ? `${e}, ça fait ${r}.` : lang === 'en' ? `${e} is ${r}.` : `${e} fa ${r}.`
  return s.charAt(0).toUpperCase() + s.slice(1)
}

const CANNOT = {
  it: 'Non si può dividere per zero.',
  fr: 'On ne peut pas diviser par zéro.',
  en: "You can't divide by zero.",
}

// Returns the reply, or null when the request is not plain arithmetic.
// opts.lang: the device's language, used when the words do not tell; opts.voice: spell numbers out.
export function mathAnswer(text, opts = {}) {
  let q = plain(text).trim()
  if (q.length > 120) return null
  for (const re of LEAD) q = q.replace(re, '')
  q = q.replace(TRAIL, '')
  const lang = LANG_HINTS.find(([, re]) => re.test(q))?.[0] || (WORD[opts.lang] ? opts.lang : 'it')
  const tokens = tokenize(q, lang)
  if (!tokens || !tokens.length) return null
  let tree
  try {
    tree = parse(tokens)
  } catch {
    return null
  }
  if (!hasOperation(tree)) return null
  const result = evaluate(tree)
  if (Number.isNaN(result)) return null
  if (!Number.isFinite(result)) return CANNOT[lang]
  if (Math.abs(result) >= 1e12) return null
  return sentence(tree, result, lang, Boolean(opts.voice))
}
