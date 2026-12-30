/** The same key as on the rest of the website, so the choice carries over. */
const STORAGE_KEY = 'rah-lang';

export type Language = 'en' | 'es';

const TEXTS = {
  en: {
    title: 'Test zone: sand, soil, snow and sea',
    loading: 'Preparing the zone…',
    settings: 'Settings',
    drops: 'Water particles',
    grains: 'Loose grains',
    detail: 'Detail',
    amount: 'Particles',
    full: 'All',
    half: 'Half',
    area: 'Detailed area',
    small: 'Small',
    large: 'Large',
    huge: 'Extra large',
    edge: 'Edge of the area',
    smooth: 'Smooth',
    steps: 'In steps',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    ultra: 'Ultra',
    waves: 'Waves',
    reset: 'Start again',
    excavator: 'Excavator',
    truck: 'Truck',
    drive: 'Drive',
    onLand: 'On land',
    atSea: 'At sea',
    afloat: 'On the water',
    bulldozer: 'Bulldozer',
    loader: 'Wheel loader',
    roller: 'Road roller',
    buggy: 'Dune buggy',
    barge: 'Cargo boat',
    hopper: 'Hopper barge',
    dinghy: 'Dinghy',
    workboat: 'Workboat',
    fireboat: 'Fireboat',
    freighter: 'Freighter',
    container: 'Container ship',
    frigate: 'F110 frigate',
    bladeUp: 'Blade up',
    bladeDown: 'Blade down',
    armsUp: 'Arms up',
    armsDown: 'Arms down',
    bucket: 'Bucket',
    speed: 'Speed',
    wheels: 'Wheels',
    aimUp: 'Aim up',
    aimDown: 'Aim down',
    aimLeft: 'Aim left',
    aimRight: 'Aim right',
    spray: 'Spray',
    cargo: 'On the boat',
    truckCargo: 'On the truck',
    boomUp: 'Boom up',
    boomDown: 'Boom down',
    stickIn: 'Stick in',
    stickOut: 'Stick out',
    curl: 'Curl',
    dump: 'Dump',
    swingLeft: 'Swing left',
    swingRight: 'Swing right',
    ahead: 'Forward',
    back: 'Back',
    left: 'Turn left',
    right: 'Turn right',
    tip: 'Tip the bed',
    lower: 'Lower the bed',
    goTo: 'Go to',
    sand: 'Sand',
    dirt: 'Soil',
    gravel: 'Gravel',
    clay: 'Clay',
    mud: 'Mud',
    snow: 'Snow',
    beach: 'Beach',
    lake: 'Lake',
    quay: 'Quay',
    startLine: 'Start line',
    jumps: 'Jumps',
    washboard: 'Washboard',
    humps: 'Humps',
    rocks: 'Rocks',
    dunes: 'Dunes',
    hill: 'Hill',
    ford: 'Ford',
    works: 'Building site',
    lap: 'Lap',
    best: 'Best lap',
    overview: 'Whole zone',
    home: '← Raúl Arcos',
    spectator: 'Just watch',
    follow: 'Follow',
    taken: 'taken',
    resetAll: 'Start again for everyone',
    invite: 'Copy link',
    copied: 'Link copied',
    notCopied: 'Copy it from the address bar',
    connecting: 'Connecting…',
    alone: 'Nobody else here yet',
    people: 'people here',
    lost: 'No connection. Playing alone',
    fullRoom: 'This room is full. Playing alone',
    unsupported: 'This needs WebGPU. Try a recent version of Chrome, Edge or Safari.',
    failed: 'The simulation could not start:',
    hint: 'Dig wherever you like, even a canal from the sea. Drag to look around, scroll to zoom.',
  },
  es: {
    title: 'Zona de pruebas: arena, tierra, nieve y mar',
    loading: 'Preparando la zona…',
    settings: 'Ajustes',
    drops: 'Partículas de agua',
    grains: 'Granos sueltos',
    detail: 'Detalle',
    amount: 'Partículas',
    full: 'Todas',
    half: 'La mitad',
    area: 'Zona detallada',
    small: 'Pequeña',
    large: 'Grande',
    huge: 'Muy grande',
    edge: 'Borde de la zona',
    smooth: 'Suave',
    steps: 'A saltos',
    low: 'Bajo',
    medium: 'Medio',
    high: 'Alto',
    ultra: 'Ultra',
    waves: 'Olas',
    reset: 'Empezar de nuevo',
    excavator: 'Excavadora',
    truck: 'Camión',
    drive: 'Conducir',
    onLand: 'En tierra',
    atSea: 'En el mar',
    afloat: 'En el agua',
    bulldozer: 'Bulldozer',
    loader: 'Pala cargadora',
    roller: 'Apisonadora',
    buggy: 'Buggy de dunas',
    barge: 'Barco de carga',
    hopper: 'Gabarra grande',
    dinghy: 'Bote',
    workboat: 'Barco de trabajo',
    fireboat: 'Barco contraincendios',
    freighter: 'Carguero',
    container: 'Portacontenedores',
    frigate: 'Fragata F110',
    bladeUp: 'Subir hoja',
    bladeDown: 'Bajar hoja',
    armsUp: 'Subir brazos',
    armsDown: 'Bajar brazos',
    bucket: 'Cazo',
    speed: 'Velocidad',
    wheels: 'Ruedas',
    aimUp: 'Subir chorro',
    aimDown: 'Bajar chorro',
    aimLeft: 'Girar chorro a la izq.',
    aimRight: 'Girar chorro a la dcha.',
    spray: 'Lanzar agua',
    cargo: 'En el barco',
    truckCargo: 'En el camión',
    boomUp: 'Subir pluma',
    boomDown: 'Bajar pluma',
    stickIn: 'Recoger brazo',
    stickOut: 'Estirar brazo',
    curl: 'Cerrar cazo',
    dump: 'Vaciar cazo',
    swingLeft: 'Girar a la izq.',
    swingRight: 'Girar a la dcha.',
    ahead: 'Avanzar',
    back: 'Atrás',
    left: 'Izquierda',
    right: 'Derecha',
    tip: 'Volcar la caja',
    lower: 'Bajar la caja',
    goTo: 'Ir a',
    sand: 'Arena',
    dirt: 'Tierra',
    gravel: 'Grava',
    clay: 'Arcilla',
    mud: 'Barro',
    snow: 'Nieve',
    beach: 'Playa',
    lake: 'Lago',
    quay: 'Muelle',
    startLine: 'Salida',
    jumps: 'Saltos',
    washboard: 'Ondulaciones',
    humps: 'Cruce de puentes',
    rocks: 'Rocas',
    dunes: 'Dunas',
    hill: 'Colina',
    ford: 'Vado',
    works: 'Obra',
    lap: 'Vuelta',
    best: 'Mejor vuelta',
    overview: 'Toda la zona',
    home: '← Raúl Arcos',
    spectator: 'Solo mirar',
    follow: 'Seguir a',
    taken: 'ocupado',
    resetAll: 'Empezar de nuevo para todos',
    invite: 'Copiar enlace',
    copied: 'Enlace copiado',
    notCopied: 'Cópialo de la barra de direcciones',
    connecting: 'Conectando…',
    alone: 'Todavía no hay nadie más',
    people: 'personas aquí',
    lost: 'Sin conexión. Juegas solo',
    fullRoom: 'La sala está llena. Juegas solo',
    unsupported: 'Esto necesita WebGPU. Prueba con una versión reciente de Chrome, Edge o Safari.',
    failed: 'La simulación no pudo arrancar:',
    hint: 'Excava donde quieras, hasta un canal desde el mar. Arrastra para mirar y usa la rueda para acercarte.',
  },
} as const;

export type TextName = keyof (typeof TEXTS)['en'];
type Texts = Readonly<Record<TextName, string>>;
const texts: Record<Language, Texts> = { ...TEXTS };

/** For another page with the same controls. */
export function changeTexts(changes: Readonly<Record<Language, Partial<Texts>>>): void {
  texts.en = { ...texts.en, ...changes.en };
  texts.es = { ...texts.es, ...changes.es };
}

function stored(): Language {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'es' ? 'es' : 'en';
  } catch {
    return 'en';
  }
}

export let language: Language = stored();

export const text = (name: keyof Texts): string => texts[language][name];

/** Fills in every `[data-text]` of the page. */
export function showTexts(): void {
  const current: Readonly<Record<string, string>> = texts[language];
  document.documentElement.lang = language;
  document.title = text('title');
  for (const element of document.querySelectorAll<HTMLElement>('[data-text]')) {
    element.textContent = current[element.dataset.text!] ?? '';
  }
  for (const group of document.querySelectorAll<HTMLOptGroupElement>('[data-label]')) {
    group.label = current[group.dataset.label!] ?? '';
  }
}

export function switchLanguage(): void {
  language = language === 'en' ? 'es' : 'en';
  try {
    localStorage.setItem(STORAGE_KEY, language);
  } catch {
    // Private windows can refuse, and then the choice lasts for this visit.
  }
  showTexts();
}
