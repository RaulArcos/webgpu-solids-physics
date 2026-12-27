/** The same key as on the rest of the website, so the choice carries over. */
const STORAGE_KEY = 'rah-lang';

export type Language = 'en' | 'es';

const TEXTS = {
  en: {
    title: 'The island: sea, roads and heavy machines',
    loading: 'Raising the island…',
    settings: 'Settings',
    drops: 'Water particles',
    grains: 'Sand and soil',
    detail: 'Detail',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    ultra: 'Ultra',
    waves: 'Waves',
    reset: 'Start again',
    excavator: 'Excavator',
    truck: 'Truck',
    boat: 'Boat',
    bucket: 'Bucket',
    speed: 'Speed',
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
    loadBoat: 'Load the boat',
    loadTruck: 'Load the truck',
    tour: 'Drive around the island',
    harbour: 'Harbour',
    quarry: 'Quarry',
    beach: 'Beach',
    flood: 'Open the ditch',
    overview: 'Whole island',
    home: '← Raúl Arcos',
    unsupported: 'This needs WebGPU. Try a recent version of Chrome, Edge or Safari.',
    failed: 'The simulation could not start:',
    hint: 'Load the truck, drive it to the pit in the town and tip it out. Drag to look around, scroll to zoom.',
  },
  es: {
    title: 'La isla: mar, carreteras y máquinas pesadas',
    loading: 'Levantando la isla…',
    settings: 'Ajustes',
    drops: 'Partículas de agua',
    grains: 'Arena y tierra',
    detail: 'Detalle',
    low: 'Bajo',
    medium: 'Medio',
    high: 'Alto',
    ultra: 'Ultra',
    waves: 'Olas',
    reset: 'Empezar de nuevo',
    excavator: 'Excavadora',
    truck: 'Camión',
    boat: 'Barco',
    bucket: 'Cazo',
    speed: 'Velocidad',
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
    loadBoat: 'Cargar el barco',
    loadTruck: 'Cargar el camión',
    tour: 'Dar la vuelta a la isla',
    harbour: 'Puerto',
    quarry: 'Cantera',
    beach: 'Playa',
    flood: 'Abrir la zanja',
    overview: 'Toda la isla',
    home: '← Raúl Arcos',
    unsupported: 'Esto necesita WebGPU. Prueba con una versión reciente de Chrome, Edge o Safari.',
    failed: 'La simulación no pudo arrancar:',
    hint: 'Carga el camión, llévalo al hoyo del pueblo y vuélcalo. Arrastra para mirar y usa la rueda para acercarte.',
  },
} as const;

function stored(): Language {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'es' ? 'es' : 'en';
  } catch {
    return 'en';
  }
}

export let language: Language = stored();

export const text = (name: keyof (typeof TEXTS)['en']): string => TEXTS[language][name];

/** Fills in every `[data-text]` of the page. */
export function showTexts(): void {
  const texts: Readonly<Record<string, string>> = TEXTS[language];
  document.documentElement.lang = language;
  document.title = TEXTS[language].title;
  for (const element of document.querySelectorAll<HTMLElement>('[data-text]')) {
    element.textContent = texts[element.dataset.text!] ?? '';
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
