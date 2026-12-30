import { open } from '../testzone/stage';
import { changeTexts } from '../testzone/texts';
import { OFFROAD } from './course';
import { TEXTS } from './texts';

changeTexts(TEXTS);
await open(OFFROAD, { area: 'small' });
