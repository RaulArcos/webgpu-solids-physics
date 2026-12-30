/** The same key as on the rest of the website, so the choice carries over. */
const STORAGE_KEY = 'rah-lang';

export type Language = 'en' | 'es';

const TEXTS = {
  en: {
    title: 'The coast: water, sand and an excavator',
    loading: 'Filling the sea…',
    settings: 'Settings',
    drops: 'Water particles',
    grains: 'Sand and soil',
    detail: 'Detail',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    ultra: 'Ultra',
    waves: 'Waves',
    apply: 'Apply',
    reset: 'Start again',
    excavator: 'Excavator',
    boat: 'Cargo boat',
    bucket: 'Bucket',
    speed: 'Speed',
    cargo: 'Cargo on board',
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
    load: 'Load the boat',
    flood: 'Open the ditch',
    overview: 'Whole coast',
    home: '← Raúl Arcos',
    unsupported: 'This needs WebGPU. Try a recent version of Chrome, Edge or Safari.',
    failed: 'The simulation could not start:',
    hint: 'Dig through the sand at the end of the ditch to let the sea in. Drag to look around, scroll to zoom.',
  },
  es: {
    title: 'La costa: agua, arena y una excavadora',
    loading: 'Llenando el mar…',
    settings: 'Ajustes',
    drops: 'Partículas de agua',
    grains: 'Arena y tierra',
    detail: 'Detalle',
    low: 'Bajo',
    medium: 'Medio',
    high: 'Alto',
    ultra: 'Ultra',
    waves: 'Olas',
    apply: 'Aplicar',
    reset: 'Empezar de nuevo',
    excavator: 'Excavadora',
    boat: 'Barco de carga',
    bucket: 'Cazo',
    speed: 'Velocidad',
    cargo: 'Carga a bordo',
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
    load: 'Cargar el barco',
    flood: 'Abrir la zanja',
    overview: 'Toda la costa',
    home: '← Raúl Arcos',
    unsupported: 'Esto necesita WebGPU. Prueba con una versión reciente de Chrome, Edge o Safari.',
    failed: 'La simulación no pudo arrancar:',
    hint: 'Excava la arena al final de la zanja para que entre el mar. Arrastra para mirar y usa la rueda para acercarte.',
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
