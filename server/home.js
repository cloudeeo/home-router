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
// A clause that names only a room continues the previous command on lights or heating:
// - "e spegni quella in salotto": a pronoun and its own verb, so the clause runs as it is
// - "e in salotto", "e in camera al 30 per cento": no verb, so the previous command is repeated for that room
// Any other clause without a device ("e chiudi le tapparelle della camera") is ignored.
export function splitCommands(text, device) {
  const single = [{ device, text }]
  if (device === 'reminder') return single
  const found = []
  for (const raw of plain(text).split(CLAUSE_SPLIT)) {
    const part = raw.trim()
    const d = Object.keys(DEVICE_WORDS).find((k) => DEVICE_WORDS[k].test(part))
    if (d) {
      found.push({ device: d, text: part })
      continue
    }
    const prev = found.at(-1)
    const r = ROOMS.find((k) => ROOM_WORDS[k].test(part))
    if (!prev || !r || !ROOM_DEVICES.includes(prev.device)) continue
    if (PRONOUN.test(part)) found.push({ device: prev.device, text: part })
    else if (!VERB.test(part)) found.push({ device: prev.device, text: inRoom(prev.text, part.match(ROOM_WORDS[r])[0], part, prev.device) })
  }
  return found.length >= 2 ? found : single
}

// Devices that have rooms, and the words that mark a clause as continuing the previous command
const ROOM_DEVICES = ['lights', 'heating']
const PRONOUN = /\b(quell[aeio]|those|that one|the ones?|celle|celles|celui|ceux)\b/
const VERB = /\b(accendi|spegni|alza|abbassa|apri|chiudi|avvia|ferma|metti|imposta|regola|turn|switch|set|dim|open|close|lock|unlock|start|stop|allume|eteins|ouvre|ferme|monte|baisse|lance|arrete|mets|regle)\b/

// The previous clause for another room: "accendi la luce in cucina" + "e in salotto al 30 per cento" ->
// "accendi la luce in salotto 30 per cento". The new clause's value replaces the previous one; a bare number
// ("e a 18 in camera") gets the device's unit.
const VALUE = /\b\d{1,3}(?:[.,]\d)?\s*(?:%|percent|per ?cento|pour ?cent|°|degrees?|gradi|degres?)?/
function inRoom(prevText, roomWord, part, device) {
  const prevRoom = ROOMS.find((k) => ROOM_WORDS[k].test(prevText))
  const base = prevRoom ? prevText.replace(new RegExp(ROOM_WORDS[prevRoom].source, 'g'), roomWord) : `${prevText} in ${roomWord}`
  const value = part.match(VALUE)?.[0].trim()
  if (!value) return base
  const unit = /\d$/.test(value) ? (device === 'heating' ? ' gradi' : ' per cento') : ''
  return `${base.replace(VALUE, '').trim()} ${value}${unit}`
}

// The clause of a compound request (split at commas and at "and" in English, Italian, French) that matches re
// and not skip; the whole text when none does
function clauseAbout(lower, re, skip = null) {
  return lower.split(CLAUSE_SPLIT).find((part) => re.test(part) && !skip?.test(part)) ?? lower
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
