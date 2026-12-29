/**
 * Writes `packages/warehouse/extensions/homeos-tech.json`, the HomeOS Planner technology symbols,
 * an extension written as data that ships with the app.
 * Run `pnpm exec tsx extensions/homeos/build.ts` after changing this file; the test
 * `packages/warehouse/test/homeos.test.ts` fails when the two differ.
 *
 * Only what OpenCalque does not already ship is here: sockets, switches, dimmers, lights, light
 * strips, the consumer unit, junction box, network and TV sockets, thermostat, motion and smoke
 * detectors, intercom, extractor fan, radiators, mini-split units, water heater and appliances are
 * the built-in ones.
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { FANS } from './fans'
import { CAMERAS, GLYPHS, pen, type Shape } from './glyphs'
import { MODELS } from './models'
import { SMALL_MODELS } from './small'
import { LANGUAGES, SAME, WORDS } from './translations'

type Param = { key: string; label: string; type: 'number' | 'boolean' | 'string'; default: number | boolean | string; options?: string[]; unit?: 'length' | 'angle'; instance?: boolean; under?: string }
/** Where it goes: fixed on a wall at a height, hung from the ceiling, or standing where it is put. */
type Mount = { wall: number } | 'ceiling' | 'free'

interface Device {
  kind: string
  label: string
  category: string
  keywords: string
  mount: Mount
  /** Width, depth and height, in mm. */
  size: [number, number, number]
  round?: boolean
  /** Its width and depth are parameters, resized on the canvas. */
  resizable?: boolean
  /** It draws power or data, or both: it has a protocol, a power source and network addresses. */
  electronic?: boolean
  protocol?: string
  power?: string
  port?: 'in' | 'out' | 'both'
  /** Goes in a rack: how many units it takes there. */
  rackUnits?: number
  params?: Param[]
  extra?: Shape[]
}

const PROTOCOLS = ['Unknown', 'Wired', 'Wi-Fi', 'Zigbee', 'Z-Wave', 'Matter', 'Thread', 'Bluetooth', 'RF', 'Not applicable']
const POWER = ['Unknown', 'Mains', 'PoE', 'USB', 'Low voltage', 'Battery', 'Not powered']

const text = (key: string, label: string, instance = true): Param => ({ key, label, type: 'string', default: '', ...(instance ? { instance } : {}) })
const choice = (key: string, label: string, options: string[], value = options[0]): Param => ({ key, label, type: 'string', default: value, options })
const count = (key: string, label: string, value: number): Param => ({ key, label, type: 'number', default: value })
const length = (key: string, label: string, value: number): Param => ({ key, label, type: 'number', default: value, unit: 'length' })
const angle = (key: string, label: string, value: number): Param => ({ key, label, type: 'number', default: value, unit: 'angle' })

/** Where a unit's louvres point, degrees: up from level (down below 0), and towards its own +X. The defaults are assumed settings, not ratings. */
const louvres = (up: number): Param[] => [angle('louverUp', 'Louvres up or down', up), angle('louverSide', 'Louvres left or right', 0)]
/** The fans of network gear: what it moves (0: not stated) and which way, its front being +Y. */
const fans = (): Param[] => [count('airflowCfm', 'CFM', 0), choice('airflowDir', 'Airflow direction', ['Front to back', 'Back to front'])]
/** Where it sits in a rack: the unit it starts at (1 the lowest, 0 not in a rack) and how many it takes. */
const racked = (units: number): Param[] => [count('rackU', 'Rack position (U)', 0), count('rackUnits', 'Height in rack (U)', units)]

const yes = (key: string, label: string): Param => ({ key, label, type: 'boolean', default: true })

/**
 * A room fan: on or off, its speed, what it moves at full speed (0: not stated; the flow simulation
 * then assumes a typical figure and says so), its size, and whichever of swinging and tilting that
 * kind of fan does.
 */
function fan(kind: string, label: string, keywords: string, size: [number, number, number], does: { sizes: Param[]; swings?: boolean; tilts?: boolean }): Device {
  return {
    kind, label, keywords, size, category: 'HVAC', mount: 'free', electronic: true, protocol: 'Not applicable', power: 'Mains', port: 'in',
    params: [
      yes('on', 'On'),
      choice('speed', 'Speed', ['Low', 'Medium', 'High'], 'Medium'),
      count('airflowCfm', 'CFM at full speed', 0),
      ...does.sizes,
      ...(does.swings ? [yes('oscillate', 'Oscillate'), { ...angle('oscillationAngle', 'Oscillation angle', 80), under: 'oscillate' }] : []),
      ...(does.tilts ? [angle('tilt', 'Tilt up or down', 0)] : []),
      count('watts', 'Watts', 0),
    ],
  }
}

/** The record every device carries. The name, mounting height and orientation are the object's own. */
function record(device: Device): Param[] {
  return [
    text('assetId', 'Asset ID'),
    text('manufacturer', 'Brand', false),
    text('model', 'Model', false),
    choice('status', 'Status', ['Planned', 'Installed', 'As-built', 'Existing', 'Retired']),
    choice('verification', 'Verified', ['Unknown', 'Measured', 'Owner-reported', 'Estimated']),
    ...(device.electronic
      ? [
          choice('protocol', 'Protocol', PROTOCOLS, device.protocol),
          choice('power', 'Power', POWER, device.power),
          text('network', 'Uplink'),
          text('haEntity', 'HA entity'),
          text('unifiId', 'UniFi ID'),
          text('ipAddress', 'IP address'),
          text('macAddress', 'MAC address'),
        ]
      : []),
    text('serialNumber', 'Serial no.'),
    text('specSource', 'Spec source'),
    text('notes', 'Notes'),
  ]
}

const rect = (x0: number | string, y0: number | string, x1: number | string, y1: number | string, more: Shape = {}): Shape => ({
  path: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  closed: true,
  ...more,
})

/** A camera: where it looks is the way the object is turned, +Y at no rotation. */
function camera(kind: string, label: string, keywords: string, mount: Mount, fov: number, lens: number): Device {
  // `lens` is where the view starts, along the way it looks: the front of its pictogram.
  const ray = (side: 1 | -1) => ({ when: 'showView && fov < 360', dash: [6, 4], strokeWidth: 0.5, path: [[0, lens], [`${side} * cos(90 - min(fov, 359) / 2) * range`, `${lens} + sin(90 - min(fov, 359) / 2) * range`]] })
  return {
    kind,
    label,
    category: 'Surveillance',
    keywords,
    mount,
    size: [300, 300, 120],
    electronic: true,
    protocol: 'Wired',
    power: 'PoE',
    params: [
      { key: 'showView', label: 'Show view', type: 'boolean', default: true },
      { key: 'fov', label: 'View angle', type: 'number', default: fov, unit: 'angle' },
      { key: 'range', label: 'Range', type: 'number', default: 1500, unit: 'length' },
    ],
    extra: [ray(1), ray(-1), { when: 'showView', dash: [6, 4], strokeWidth: 0.5, arc: { cx: 0, cy: lens, r: 'max(0, range)', from: '90 - min(max(fov, 1), 360) / 2', to: '90 + min(max(fov, 1), 360) / 2' } }],
  }
}

const sensor = (kind: string, label: string, keywords: string, mount: Mount, params?: Param[]): Device => ({
  kind, label, category: 'Sensors', keywords, mount, size: [300, 300, 40], round: true, electronic: true, protocol: 'Zigbee', power: 'Battery', port: 'out', params,
})

export const DEVICES: Device[] = [
  { kind: 'tech.keystone', label: 'Keystone jack', category: 'Cabling', keywords: 'ethernet rj45 cat6 coax fiber jack', mount: { wall: 300 }, size: [200, 200, 30], params: [choice('jack', 'Jack', ['RJ45', 'Coax', 'Fiber', 'HDMI', 'Audio'])] },
  { kind: 'tech.wallplate', label: 'Wall plate', category: 'Cabling', keywords: 'faceplate ethernet rj45 data outlet', mount: { wall: 300 }, size: [300, 200, 90], params: [count('ports', 'Ports', 2)] },
  { kind: 'tech.cableentry', label: 'Cable entry', category: 'Cabling', keywords: 'penetration grommet demarc pass through', mount: { wall: 2400 }, size: [220, 220, 60] },
  { kind: 'tech.patchpanel', label: 'Patch panel', category: 'Cabling', keywords: 'rack termination cat6', mount: 'free', size: [480, 150, 44], resizable: true, params: [count('ports', 'Ports', 24), ...racked(1)], rackUnits: 1 },
  { kind: 'tech.conduit', label: 'Conduit', category: 'Cabling', keywords: 'pipe raceway pathway', mount: 'free', size: [1000, 40, 40], resizable: true },
  { kind: 'tech.termbox', label: 'Low-voltage box', category: 'Cabling', keywords: 'junction termination structured media enclosure', mount: { wall: 1500 }, size: [300, 120, 300] },

  { kind: 'tech.router', label: 'Router or gateway', category: 'Networking', keywords: 'firewall udm internet', mount: 'free', size: [440, 280, 44], resizable: true, electronic: true, protocol: 'Wired', power: 'Mains', params: [...racked(1), count('watts', 'Watts', 0), ...fans()], rackUnits: 1 },
  { kind: 'tech.switch', label: 'Network switch', category: 'Networking', keywords: 'ethernet poe hub lan', mount: 'free', size: [440, 250, 44], resizable: true, electronic: true, protocol: 'Wired', power: 'Mains', params: [count('ports', 'Ports', 24), count('poeBudget', 'PoE watts', 0), ...racked(1), count('watts', 'Watts', 0), ...fans()], rackUnits: 1 },
  { kind: 'tech.ap', label: 'Wireless access point', category: 'Networking', keywords: 'ap wifi unifi radio', mount: 'ceiling', size: [240, 240, 45], round: true, electronic: true, protocol: 'Wi-Fi', power: 'PoE' },
  { kind: 'tech.server', label: 'Server', category: 'Networking', keywords: 'computer proxmox host', mount: 'free', size: [450, 700, 88], resizable: true, electronic: true, protocol: 'Wired', power: 'Mains', params: [choice('form', 'Form', ['Rack', 'Tower']), count('watts', 'Watts', 0), ...racked(2), ...fans()], rackUnits: 2 },
  { kind: 'tech.rack', label: 'Equipment rack', category: 'Networking', keywords: 'cabinet network server', mount: 'free', size: [600, 800, 1200], resizable: true, params: [count('units', 'Rack units', 24), choice('style', 'Style', ['Open frame', 'Enclosed cabinet', 'Wall cabinet'])] },
  { kind: 'tech.nas', label: 'NAS', category: 'Networking', keywords: 'storage disks backup', mount: 'free', size: [250, 250, 180], resizable: true, electronic: true, protocol: 'Wired', power: 'Mains', params: [...racked(2), count('watts', 'Watts', 0), ...fans()], rackUnits: 2 },
  { kind: 'tech.modem', label: 'ONT or modem', category: 'Networking', keywords: 'fiber cable dsl internet isp', mount: { wall: 1200 }, size: [300, 120, 200], electronic: true, protocol: 'Wired', power: 'Mains' },
  { kind: 'tech.poe', label: 'PoE injector', category: 'Networking', keywords: 'power over ethernet', mount: 'free', size: [280, 160, 40], electronic: true, protocol: 'Wired', power: 'Mains' },

  camera('tech.camera.fixed', 'Camera, fixed', 'cctv security surveillance protect', { wall: 2400 }, 90, 262),
  camera('tech.camera.dome', 'Camera, dome', 'cctv security surveillance protect', 'ceiling', 110, 45),
  camera('tech.camera.bullet', 'Camera, bullet', 'cctv security surveillance protect outdoor', { wall: 2400 }, 80, 258),
  camera('tech.camera.ptz', 'Camera, PTZ', 'cctv security surveillance pan tilt zoom', 'ceiling', 60, 138),
  { kind: 'tech.nvr', label: 'Video recorder (NVR)', category: 'Surveillance', keywords: 'recorder cctv protect storage', mount: 'free', size: [440, 320, 44], resizable: true, electronic: true, protocol: 'Wired', power: 'Mains', params: [...racked(1), count('watts', 'Watts', 0), ...fans()], rackUnits: 1 },

  { kind: 'tech.bulb', label: 'Smart bulb', category: 'Smart home', keywords: 'lamp light hue', mount: 'ceiling', size: [200, 200, 110], round: true, electronic: true, protocol: 'Zigbee', power: 'Mains', port: 'in' },
  { kind: 'tech.relay', label: 'Smart relay', category: 'Smart home', keywords: 'module shelly contactor circuit', mount: { wall: 1100 }, size: [260, 130, 80], electronic: true, protocol: 'Wi-Fi', power: 'Mains', port: 'both' },
  { kind: 'tech.smartplug', label: 'Smart plug', category: 'Smart home', keywords: 'outlet socket energy', mount: { wall: 300 }, size: [220, 220, 60], electronic: true, protocol: 'Wi-Fi', power: 'Mains', port: 'in' },
  { kind: 'tech.voice', label: 'Voice satellite', category: 'Smart home', keywords: 'smart speaker assistant microphone', mount: 'free', size: [220, 220, 80], round: true, electronic: true, protocol: 'Wi-Fi', power: 'USB' },
  { kind: 'tech.display', label: 'Smart display', category: 'Smart home', keywords: 'tablet dashboard panel screen', mount: { wall: 1400 }, size: [300, 120, 200], electronic: true, protocol: 'Wi-Fi', power: 'USB' },
  { kind: 'tech.hub', label: 'Smart home hub', category: 'Smart home', keywords: 'coordinator zigbee home assistant bridge', mount: 'free', size: [240, 240, 50], electronic: true, protocol: 'Wired', power: 'Mains' },

  sensor('tech.contact', 'Contact sensor', 'door window open reed', { wall: 2000 }),
  sensor('tech.presence', 'Presence sensor (mmWave)', 'radar occupancy', 'ceiling'),
  sensor('tech.climate', 'Climate sensor', 'temperature humidity thermometer', { wall: 1400 }, [choice('measures', 'Measures', ['Temperature and humidity', 'Temperature', 'Humidity'])]),
  sensor('tech.lux', 'Illuminance sensor', 'light lux brightness', { wall: 2000 }),
  sensor('tech.leak', 'Leak sensor', 'water flood', 'free'),
  sensor('tech.co', 'CO or combination detector', 'carbon monoxide smoke alarm', 'ceiling', [choice('detects', 'Detects', ['CO', 'Smoke and CO'])]),
  sensor('tech.vibration', 'Vibration sensor', 'shock tilt', { wall: 1200 }),

  { kind: 'tech.lock', label: 'Smart lock', category: 'Access and alarm', keywords: 'deadbolt door', mount: { wall: 1000 }, size: [240, 120, 120], electronic: true, protocol: 'Z-Wave', power: 'Battery', port: 'in' },
  { kind: 'tech.reader', label: 'Access reader', category: 'Access and alarm', keywords: 'card nfc badge', mount: { wall: 1200 }, size: [200, 100, 120], electronic: true, protocol: 'Wired', power: 'PoE', port: 'out' },
  { kind: 'tech.keypad', label: 'Keypad', category: 'Access and alarm', keywords: 'code alarm pin', mount: { wall: 1300 }, size: [220, 100, 160], electronic: true, power: 'Battery', port: 'out' },
  { kind: 'tech.alarmpanel', label: 'Alarm panel', category: 'Access and alarm', keywords: 'security intrusion control', mount: { wall: 1400 }, size: [320, 120, 250], electronic: true, protocol: 'Wired', power: 'Mains' },
  { kind: 'tech.siren', label: 'Siren', category: 'Access and alarm', keywords: 'alarm sounder strobe', mount: { wall: 2200 }, size: [250, 150, 150], electronic: true, protocol: 'Zigbee', power: 'Mains', port: 'in' },
  { kind: 'tech.actuator', label: 'Door actuator', category: 'Access and alarm', keywords: 'opener strike garage motor', mount: { wall: 2100 }, size: [300, 120, 100], electronic: true, power: 'Mains', port: 'in' },

  { kind: 'tech.circuit', label: 'Dedicated circuit', category: 'Power', keywords: 'breaker marker amp', mount: { wall: 300 }, size: [250, 150, 80], params: [text('circuit', 'Circuit'), count('amps', 'Amps', 20), count('volts', 'Volts', 120)] },
  { kind: 'tech.ups', label: 'UPS', category: 'Power', keywords: 'uninterruptible battery backup', mount: 'free', size: [200, 400, 250], resizable: true, electronic: true, power: 'Mains', params: [count('va', 'VA', 0), ...racked(2), count('watts', 'Watts', 0), ...fans()], rackUnits: 2 },
  { kind: 'tech.pdu', label: 'PDU', category: 'Power', keywords: 'power distribution strip rack', mount: 'free', size: [480, 120, 44], resizable: true, electronic: true, power: 'Mains', params: [count('outlets', 'Outlets', 8), ...racked(1)], rackUnits: 1 },
  { kind: 'tech.battery', label: 'Battery backup', category: 'Power', keywords: 'home battery storage', mount: 'free', size: [600, 250, 900], resizable: true, electronic: true, power: 'Mains', params: [count('kwh', 'kWh', 0)] },

  // Capacity and airflow are two separate figures: one is never worked out from the other. 0 is not known.
  ...(
    [
      ['tech.windowac', 'Window air conditioner', 'ac cooling hvac', { wall: 1200 }, [600, 500, 400]],
      ['tech.portableac', 'Portable air conditioner', 'ac cooling hvac', 'free', [450, 400, 750]],
      ['tech.airhandler', 'Central air handler', 'furnace hvac ahu', 'free', [600, 700, 1400]],
      ['tech.heater', 'Space heater', 'electric heating portable', 'free', [500, 250, 500]],
      ['tech.dehumidifier', 'Dehumidifier', 'humidity damp', 'free', [350, 300, 600]],
    ] as [string, string, string, Mount, [number, number, number]][]
  ).map(([kind, label, keywords, mount, size]): Device => ({
    kind, label, keywords, mount, size, category: 'HVAC', resizable: true, electronic: true, protocol: 'Unknown', power: 'Mains',
    params: [
      count('capacityBtuh', 'BTU/h', 0),
      count('airflowCfm', 'CFM', 0),
      count('watts', 'Watts', 0),
      // 'inside' is how far into the room it sticks from the wall's face; the rest goes through.
      ...(kind === 'tech.windowac' ? [length('inside', 'Depth inside the room', 150), ...louvres(20)] : []),
      ...(kind === 'tech.portableac' ? [choice('exhaust', 'Exhaust', ['Hose to outside', 'Into the room']), ...louvres(30)] : []),
      ...(kind === 'tech.heater' ? louvres(0) : []),
    ],
  })),
  { kind: 'tech.supplyvent', label: 'Supply vent', category: 'HVAC', keywords: 'register diffuser duct', mount: 'ceiling', size: [350, 250, 20], resizable: true, params: [count('airflowCfm', 'CFM', 0), ...louvres(0)] },
  { kind: 'tech.returnvent', label: 'Return vent', category: 'HVAC', keywords: 'grille duct', mount: 'ceiling', size: [500, 350, 20], resizable: true, params: [count('airflowCfm', 'CFM', 0)] },
  { kind: 'tech.ceilingfan', label: 'Ceiling fan', category: 'HVAC', keywords: 'blades air', mount: 'ceiling', size: [1300, 1300, 300], round: true, electronic: true, power: 'Mains', port: 'in', params: [count('airflowCfm', 'CFM', 0)] },
  // Room fans stand where they are put, on the floor or, given a height above it, on a desk or a sill.
  fan('tech.fan.pedestal', 'Pedestal fan', 'standing oscillating air cooling', [448, 448, 1250], { sizes: [length('height', 'Height', 1250), length('diameter', 'Blade diameter', 400)], swings: true, tilts: true }),
  fan('tech.fan.desk', 'Desk fan', 'table oscillating air cooling', [336, 336, 460], { sizes: [length('height', 'Height', 460), length('diameter', 'Blade diameter', 300)], swings: true, tilts: true }),
  fan('tech.fan.tower', 'Tower fan', 'column oscillating air cooling', [300, 300, 1000], { sizes: [length('height', 'Height', 1000)], swings: true }),
  fan('tech.fan.box', 'Box fan', 'square window floor air cooling', [500, 220, 530], { sizes: [length('size', 'Size', 500)], tilts: true }),
]

/** Small devices: drawn as a 300 mm symbol, as the built-in electrical ones are, whatever their size. */
const SMALL = new Set('keystone wallplate cableentry termbox ap modem bulb relay smartplug display lock reader keypad alarmpanel siren actuator circuit'.split(' '))
/** What is drawn without a frame round it. */
const BARE = new Set(['bulb'])

/** An object of the extension, from a device. */
function object(device: Device): Record<string, unknown> {
  const { mount, size: [width, depth, height] } = device
  const name = device.kind.replace('tech.', '')
  const onWall = typeof mount === 'object'
  const [w, d]: (number | string)[] = device.resizable ? ['w', 'd'] : [width, depth]
  const half = (v: number | string, sign = 1) => (typeof v === 'number' ? (sign * v) / 2 : `${sign < 0 ? '-' : ''}${v} / 2`)
  const [left, right] = [half(w, -1), half(w)]
  // On a wall its back is at Y 0; elsewhere it is centred.
  const [near, far] = onWall ? [0, d] : [half(d, -1), half(d)]
  const middle = onWall ? half(d) : 0

  // The plan: a symbol of its own size, which for a small device is not the size of the thing.
  const small = SMALL.has(name)
  const round = device.round === true
  // A window unit's back is on the room's face at Y 0, its body from behind it to 'inside' in front.
  const through = device.kind === 'tech.windowac'
  const symbolMiddle = through ? 'inside - d / 2' : small ? (onWall ? 150 : 0) : middle
  const [halfW, halfD]: (number | string)[] = small || name in CAMERAS ? [150, 150] : [half(w), half(d)]
  const p = pen(halfW, halfD, symbolMiddle)
  const symbolBack = through ? 'min(0, inside - d)' : onWall ? 0 : small || name in CAMERAS ? -150 : near
  const symbolFront = through ? 'max(0, inside)' : small || name in CAMERAS ? (onWall ? 300 : 150) : far
  const symbolSides = small || name in CAMERAS ? [-150, 150] : [left, right]
  const frame: Shape = round
    ? { ellipse: { cx: 0, cy: symbolMiddle, rx: halfW, ry: halfD } }
    : rect(symbolSides[0], symbolBack, symbolSides[1], symbolFront)
  // A camera is drawn by its own outline, in the 300 mm before its back.
  const cameraPen = pen(150, 150, onWall ? 150 : 0)
  const draw: Shape[] = CAMERAS[name]
    ? [...CAMERAS[name](cameraPen), ...(onWall ? [{ path: [[-90, 0], [90, 0]] }, { path: [[0, 0], [0, 25]] }] : []), ...(device.extra ?? [])]
    : [...(BARE.has(name) ? [] : [frame]), ...(GLYPHS[name]?.(p) ?? []), ...(device.extra ?? [])]

  // In 3D: the thing at its real size. A wall one centred on its height (measured from 40 mm under it).
  const body = through ? rect(left, 'min(0, inside - d)', right, 'max(0, inside)') : rect(left, near, right, far)
  // In a rack it is as tall as the units it takes.
  const tall: number | string = device.rackUnits ? `rackU >= 1 ? max(1, rackUnits) * 44.45 : ${height}` : height
  const solid = round ? { ellipse: { cx: 0, cy: middle, rx: right, ry: half(d) } } : { path: body.path }
  // Its solids are measured from its underside: on a wall, half its height under the height it is fixed at.
  const [bottom, top] = onWall ? [0, height] : mount === 'ceiling' ? [-height, 0] : [0, tall]
  const face = (x0: number | string, x1: number | string) => [onWall ? rect(x0, -height / 2, x1, height / 2) : rect(x0, typeof tall === 'number' ? -tall : `-(${tall})`, x1, 0)]
  const ports = [
    ...(device.port === 'in' || device.port === 'both' ? [{ key: 'in', label: 'Control', carries: 'control', way: 'in' }] : []),
    ...(device.port === 'out' || device.port === 'both' ? [{ key: 'out', label: 'Control', carries: 'control', way: 'out' }] : []),
  ]
  return {
    kind: device.kind,
    label: device.label,
    category: device.category,
    keywords: device.keywords,
    params: [
      ...(device.resizable
        ? [
            { key: 'w', label: 'Width', type: 'number', default: width, unit: 'length' },
            { key: 'd', label: 'Depth', type: 'number', default: depth, unit: 'length' },
          ]
        : []),
      ...(device.params ?? []),
      ...record(device),
    ],
    // No `size`: its handles stand at the insertion point and a width along from it, for what starts there
    // (a door). These are centred on it: a handle at their middle took the drag meant to move them.
    ...(onWall ? { mount: { on: 'wall', height: mount.wall } } : {}),
    ...(mount === 'ceiling' ? { hangs: true } : { height: tall }),
    ...(device.rackUnits ? { racked: { at: 'rackU', units: 'rackUnits', ...(device.resizable ? { depth: 'd' } : {}) } } : {}),
    ...(through ? { through: { width: 'w', from: 'min(0, inside - d)', to: 'max(0, inside)' } } : {}),
    ...(ports.length ? { ports } : {}),
    draw,
    ...(mount === 'ceiling' ? {} : { front: face(left, right), side: through ? face('min(0, inside - d)', 'max(0, inside)') : face(near, far), ...(onWall ? {} : { back: face(left, right) }) }),
    solids: [{ ...(through ? { path: body.path } : solid), bottom, top }],
    ...MODELS[device.kind],
    ...SMALL_MODELS[device.kind],
    ...FANS[device.kind],
  }
}

type Shown = { label: string; category: string; keywords: string; params: Param[]; ports?: { label: string }[] }

/** Each language's texts for everything the objects show. A text with no entry is an error. */
function translations(texts: string[]): Record<string, Record<string, string>> {
  const said = [...new Set(texts)].filter((text) => !SAME.includes(text))
  const missing = said.filter((text) => !Object.hasOwn(WORDS, text))
  if (missing.length) throw new Error(`No translation for: ${missing.join(', ')}`)
  return Object.fromEntries(LANGUAGES.map((language, i) => [language, Object.fromEntries(said.map((text) => [text, WORDS[text][i]]))]))
}

export function build() {
  const name = 'HomeOS technology symbols'
  const description = 'Network, cabling, camera, smart home, sensor, access, power and HVAC symbols with device records.'
  const objects = DEVICES.map(object)
  const texts = (objects as unknown as Shown[]).flatMap((o) => [o.label, o.category, o.keywords, ...o.params.flatMap((p) => [p.label, ...(p.options ?? [])]), ...(o.ports ?? []).map((p) => p.label)])
  return {
    format: 'opencalque-extension',
    formatVersion: 1,
    id: 'homeos.tech',
    name,
    version: '0.3.0',
    author: 'HomeOS Planner',
    description,
    translations: translations([name, description, ...texts]),
    objects,
  }
}

export const OUTPUT = fileURLToPath(new URL('../../packages/warehouse/extensions/homeos-tech.json', import.meta.url))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(OUTPUT, JSON.stringify(build(), null, 1) + '\n')
  console.log(`${DEVICES.length} objects written to ${OUTPUT}`)
}
