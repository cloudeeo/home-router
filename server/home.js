// A simulated smart home. Laya picks the device; simple rules read the operation and the numbers.
// Nothing here talks to real hardware: in a real setup this is where Home Assistant would be called.

const ROOMS = ['living room', 'kitchen', 'bedroom', 'bathroom', 'office', 'hall']

export const home = {
  lights: Object.fromEntries(ROOMS.map((r) => [r, { on: r === 'living room', level: r === 'living room' ? 80 : 0 }])),
  heating: Object.fromEntries(ROOMS.map((r) => [r, { on: true, target: 20 }])),
  garage: { open: false },
  door: { locked: true },
  vacuum: { running: false },
  reminders: [],
}

// Room names in English, Italian and French (voice requests arrive in all three)
const ROOM_WORDS = {
  'living room': /\b(living room|lounge|soggiorno|salotto|salone|salon|s[ée]jour)\b/,
  kitchen: /\b(kitchen|cucina|cuisine)\b/,
  bedroom: /\b(bedroom|camera da letto|camera|chambre)\b/,
  bathroom: /\b(bathroom|bagno|salle de bains?)\b/,
  office: /\b(office|study|studio|ufficio|bureau)\b/,
  hall: /\b(hall|hallway|ingresso|corridoio|entr[ée]e|couloir)\b/,
}

// Lower case without accents, so "éteins" and "più" match plain \b word boundaries
const plain = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

function room(text, fallback = 'living room') {
  const lower = plain(text)
  return ROOMS.find((r) => ROOM_WORDS[r].test(lower)) || fallback
}

const has = (text, re) => re.test(plain(text))

// Returns { ok, summary } and updates the home state
export function applyCommand(device, text) {
  const lower = plain(text)
  const pctMatch = lower.match(/(\d{1,3})\s*(%|percent|per ?cento|pour ?cent)/)
  const degMatch = lower.match(/(\d{1,2}(?:[.,]\d)?)\s*(°|degrees?|gradi|degr[ée]s?)/)

  switch (device) {
    case 'lights': {
      const r = room(text)
      const light = home.lights[r]
      if (pctMatch) {
        light.level = Math.max(0, Math.min(100, Number(pctMatch[1])))
        light.on = light.level > 0
      } else if (has(lower, /\b(off|out|spegni|spento|spenta|[ée]teins|[ée]teindre)\b/)) {
        light.on = false
        light.level = 0
      } else {
        light.on = true
        light.level = light.level || 100
      }
      return { ok: true, facts: { kind: 'lights', room: r, on: light.on, level: light.level }, summary: light.on ? `${cap(r)} lights at ${light.level}%` : `${cap(r)} lights off` }
    }
    case 'heating': {
      const r = room(text, 'living room')
      const h = home.heating[r]
      if (degMatch) {
        h.on = true
        h.target = Number(degMatch[1].replace(',', '.'))
      } else if (has(lower, /\b(off|spegni|spento|[ée]teins|[ée]teindre|coupe)\b/)) {
        h.on = false
      } else if (has(lower, /\b(up|warmer|alza|aumenta|pi[uù] caldo|monte|augmente)\b/)) {
        h.on = true
        h.target += 1
      } else if (has(lower, /\b(down|cooler|abbassa|diminuisci|baisse|diminue)\b/)) {
        h.target -= 1
      } else {
        h.on = true
      }
      return { ok: true, facts: { kind: 'heating', room: r, on: h.on, target: h.target }, summary: h.on ? `${cap(r)} heating set to ${h.target}°C` : `${cap(r)} heating off` }
    }
    case 'garage':
      // Only the part of the request about the garage: in "Apri la porta del garage e chiudi le tapparelle"
      // the "chiudi" is for the shutters
      home.garage.open = !has(clauseAbout(lower, /\bgarage\b/), /\b(close|chiudi|ferme)\b/)
      return { ok: true, facts: { kind: 'garage', open: home.garage.open }, summary: home.garage.open ? 'Garage door open' : 'Garage door closed' }
    case 'door':
      // "porta" alone is the front door; a clause about the garage door is skipped
      home.door.locked = !has(clauseAbout(lower, DOOR_WORDS, /\bgarage\b/), /\b(unlock|sblocca|apri|d[ée]verrouille|ouvre)\b/)
      return { ok: true, facts: { kind: 'door', locked: home.door.locked }, summary: home.door.locked ? 'Front door locked' : 'Front door unlocked' }
    case 'vacuum':
      home.vacuum.running = !has(clauseAbout(lower, VACUUM_WORDS), /\b(stop|pause|ferma|arr[êe]te)\b/)
      return { ok: true, facts: { kind: 'vacuum', running: home.vacuum.running }, summary: home.vacuum.running ? 'Robot vacuum started' : 'Robot vacuum stopped' }
    case 'reminder': {
      const timer = lower.match(/(\d+)\s*(minutes?|mins?|hours?|minuti|ore|heures?)/)
      const label = timer && /timer/.test(lower) ? `Timer: ${timer[1]} ${timer[2]}` : text.replace(/^(please\s+)?(remind me to|set a reminder to|ricordami di|rappelle-moi d[e']\s*)\s*/i, '')
      home.reminders.unshift({ label: cap(label), created: new Date().toISOString() })
      home.reminders = home.reminders.slice(0, 5)
      return { ok: true, facts: { kind: 'reminder', label }, summary: `Saved: ${cap(label)}` }
    }
    default:
      return { ok: false, summary: 'I could not tell which device you meant' }
  }
}

const DOOR_WORDS = /\b(door|lock|unlock|porta|ingresso|serratura|blocca|sblocca|porte|serrure|verrouille|d[ée]verrouille)\b/
const VACUUM_WORDS = /\b(vacuum|robot|aspirapolvere|aspiratore|aspirateur)\b/

// Words that name each device, on text without accents. Reminders are never split: "Ricordami di spegnere la luce
// e chiudere il garage" is one reminder, not two commands.
const DEVICE_WORDS = {
  garage: /\bgarage\b/,
  door: DOOR_WORDS,
  lights: /\b(lights?|lamps?|luce|luci|lampada|lampadario|lumieres?|lampes?)\b/,
  heating: /\b(heating|thermostat|radiators?|riscaldamento|termostato|termosifoni|caloriferi|chauffage|radiateurs?)\b/,
  vacuum: VACUUM_WORDS,
}
const CLAUSE_SPLIT = /[,;]|\b(?:and|then|e|ed|poi|et|puis)\b/

// Splits "accendi la luce in cucina e abbassa il riscaldamento a 19 gradi" into one command per device.
// Returns [{ device, text }]: the router's single device and the whole text unless at least two clauses each
// name a device (garage before door, so "la porta del garage" is the garage).
export function splitCommands(text, device) {
  const single = [{ device, text }]
  if (device === 'reminder') return single
  const found = []
  for (const part of plain(text).split(CLAUSE_SPLIT)) {
    const d = Object.keys(DEVICE_WORDS).find((k) => DEVICE_WORDS[k].test(part))
    if (d) found.push({ device: d, text: part.trim() })
  }
  return found.length >= 2 ? found : single
}

// The clause of a compound request (split at commas and at "and" in English, Italian, French) that matches re
// and not skip; the whole text when none does
function clauseAbout(lower, re, skip = null) {
  return lower.split(CLAUSE_SPLIT).find((part) => re.test(part) && !skip?.test(part)) ?? lower
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
