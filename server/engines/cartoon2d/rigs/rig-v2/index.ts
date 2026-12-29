import fs from 'node:fs';
import path from 'node:path';
import {
  CHARACTER_BODY_PARTS,
  ALL_CHARACTER_VIEWS,
  ALL_MOUTH_VISEMES,
  ALL_CHARACTER_EXPRESSIONS,
  normalizeCharacterAppearance,
  computeCharacterIdentityHash,
  RIG_V2_TEMPLATE_ID,
  RIG_V2_TEMPLATE_VERSION,
  sanitizeHexColor,
  deriveShadeHex,
} from './characterRigSchema.ts';
import type { CharacterPackManifest } from './characterRigSchema.ts';
import type { CharacterDesign, CharacterViewAngle, MouthViseme } from '../../types.ts';

export {
  CHARACTER_BODY_PARTS,
  ALL_CHARACTER_VIEWS,
  ALL_CHARACTER_EXPRESSIONS,
  ALL_MOUTH_VISEMES,
  normalizeCharacterAppearance,
  computeCharacterIdentityHash,
  resolveCharacterPartAsset,
  resolveCharacterVisemeAsset,
  getViewDrawOrder,
  deriveShadeHex,
  sanitizeHexColor,
  isUsableAssetPathOrUrl,
  RIG_V2_TEMPLATE_ID,
  RIG_V2_TEMPLATE_VERSION,
} from './characterRigSchema.ts';

function facePath(shape: string, view: CharacterViewAngle): string {
  if (view === 'profile') return 'M205 58 C315 42 376 118 365 224 C360 286 328 370 254 430 C214 398 190 340 180 270 C165 168 164 94 205 58Z';
  if (view === 'back') return 'M150 82 Q256 15 362 82 L348 350 Q256 450 164 350Z';
  switch (shape) {
    case 'round': return 'M256 48 C365 48 420 142 402 260 C389 360 325 430 256 438 C187 430 123 360 110 260 C92 142 147 48 256 48Z';
    case 'square': return 'M165 58 Q256 24 347 58 L395 158 L380 330 Q340 420 256 432 Q172 420 132 330 L117 158Z';
    case 'heart': return 'M256 425 C220 397 112 304 112 190 C112 88 205 40 256 110 C307 40 400 88 400 190 C400 304 292 397 256 425Z';
    case 'long': return 'M256 35 C355 35 390 120 376 250 C365 360 315 452 256 460 C197 452 147 360 136 250 C122 120 157 35 256 35Z';
    default: return 'M256 42 C355 42 402 118 390 245 C380 350 318 425 256 438 C194 425 132 350 122 245 C110 118 157 42 256 42Z';
  }
}

function hairPaths(style: string, view: CharacterViewAngle): { back: string; front: string } {
  if (view === 'back') return {
    back: 'M108 245 C72 90 166 24 260 28 C372 28 444 116 404 270 L390 420 Q256 500 122 420Z',
    front: 'M108 245 C72 90 166 24 260 28 C372 28 444 116 404 270 L390 420 Q256 500 122 420Z',
  };
  const styles: Record<string, {back:string;front:string}> = {
    short_spiky: {back:'M112 235 Q82 62 214 42 Q300 4 390 80 Q448 155 396 260 L370 178 Q335 120 292 144 L260 92 L225 150 Q176 116 145 190Z',front:'M116 210 Q100 70 208 44 L188 122 L250 70 L264 126 L330 62 Q408 98 400 220 L360 174 Q320 205 286 160 L246 190 L210 150 L164 210Z'},
    bob: {back:'M112 235 Q88 54 256 36 Q424 54 400 235 L388 370 Q256 435 124 370Z',front:'M112 212 Q105 55 256 38 Q408 55 400 212 Q350 154 300 160 Q220 135 165 210Z'},
    long_wavy: {back:'M108 210 Q78 45 256 30 Q438 45 404 210 L430 440 Q360 480 340 410 Q280 490 240 420 Q180 490 140 420 L82 445Z',front:'M110 205 Q96 45 256 30 Q416 45 402 205 Q340 155 292 170 Q210 130 160 208Z'},
    ponytail: {back:'M112 220 Q95 45 256 34 Q410 50 396 215 L380 320 Q445 360 408 450 Q350 470 342 390 L345 280Z',front:'M112 205 Q100 48 256 35 Q408 48 400 205 Q350 150 302 165 Q218 135 160 205Z'},
    curly: {back:'M105 240 C65 120 135 25 215 55 C250 -5 330 15 350 60 C430 40 450 150 405 230 L390 355 Q256 430 122 355Z',front:'M105 205 C75 100 145 25 215 58 C250 -5 330 18 350 60 C425 45 445 145 405 215 Q350 170 300 182 Q215 140 160 215Z'},
    bun: {back:'M110 235 Q85 60 256 38 Q420 60 400 235 L380 365 Q256 420 132 365Z M210 60 C190 -8 322 -8 302 60Z',front:'M110 210 Q100 52 256 38 Q412 52 402 210 Q340 158 295 170 Q215 132 160 210Z'},
    side_part: {back:'M110 230 Q80 52 256 32 Q425 50 402 230 L382 365 Q256 420 130 365Z',front:'M110 208 Q95 45 256 32 Q410 42 402 210 Q360 145 300 145 Q230 158 185 218 Q160 180 110 208Z'},
    bald: {back:'',front:''},
  };
  return styles[style] ?? styles.side_part;
}

function svg(part: string, view: CharacterViewAngle, design: CharacterDesign): string {
  const ap = normalizeCharacterAppearance(design);
  const skin = sanitizeHexColor(design.palette?.skinHex, '#A66F48');
  const hair = sanitizeHexColor(design.palette?.hairHex, '#211A18');
  const shirt = sanitizeHexColor(design.palette?.shirtHex, '#2563EB');
  const pants = sanitizeHexColor(design.palette?.pantsHex, '#334155');
  const accent = sanitizeHexColor(design.palette?.accentHex, '#F59E0B');
  const shoe = sanitizeHexColor(ap.shoeColorHex, '#1F2937');
  const shadow = deriveShadeHex(skin, 0.78);
  const light = deriveShadeHex(skin, 1.16);
  const shirtShade = deriveShadeHex(shirt, 0.78);
  const shirtLight = deriveShadeHex(shirt, 1.18);
  const pantsShade = deriveShadeHex(pants, 0.76);
  const hairLight = deriveShadeHex(hair, 1.3);
  const hairShape = hairPaths(ap.hairStyle, view);
  const side = view === 'profile';
  const back = view === 'back';
  let art = '';

  switch (part) {
    case 'head':
    case 'face':
      art = `
        <path d="${facePath(ap.faceShape, view)}" fill="url(#skin)" stroke="${shadow}" stroke-width="8" stroke-linejoin="round"/>
        ${!back ? `<path d="M135 245 Q118 280 155 318 Q178 326 188 292 M377 245 Q394 280 357 318 Q334 326 324 292" fill="${skin}" stroke="${shadow}" stroke-width="7"/>` : ''}
        <path d="M155 300 Q170 385 256 405 Q342 385 357 300" fill="none" stroke="${light}" stroke-width="10" opacity=".42"/>
        ${!back ? `<ellipse cx="178" cy="286" rx="27" ry="13" fill="#E98B83" opacity=".18"/><ellipse cx="334" cy="286" rx="27" ry="13" fill="#E98B83" opacity=".18"/>` : ''}
        ${back ? `<path d="M178 105 Q256 52 334 105 L350 335 Q256 415 162 335Z" fill="url(#hair)" opacity=".24"/>` : ''}
      `;
      break;
    case 'hair_back':
      art = hairShape.back ? `<path d="${hairShape.back}" fill="url(#hair)" stroke="${deriveShadeHex(hair,.72)}" stroke-width="10" stroke-linejoin="round"/><path d="M150 110 Q205 45 260 55" fill="none" stroke="${hairLight}" stroke-width="12" opacity=".55"/>` : '';
      break;
    case 'hair_front':
      art = hairShape.front ? `<path d="${hairShape.front}" fill="url(#hair)" stroke="${deriveShadeHex(hair,.72)}" stroke-width="9" stroke-linejoin="round"/><path d="M165 90 Q230 38 300 70" fill="none" stroke="${hairLight}" stroke-width="10" opacity=".52"/><path d="M205 165 Q190 190 178 215 M300 155 Q320 180 334 205" fill="none" stroke="${hairLight}" stroke-width="6" opacity=".45"/>` : '';
      break;
    case 'eyes': {
      const eyeShapeSvg = (cx: number): string => {
        const left = cx - 48;
        const right = cx + 48;
        if (ap.eyeShape === 'round') {
          return '<ellipse cx="' + cx + '" cy="207" rx="39" ry="48" fill="#FFFDF8" stroke="#513A31" stroke-width="7"/>';
        }
        if (ap.eyeShape === 'wide') {
          return '<path d="M' + left + ' 205Q' + cx + ' 135 ' + right + ' 205Q' + cx + ' 270 ' + left + ' 205Z" fill="#FFFDF8" stroke="#513A31" stroke-width="7"/>';
        }
        if (ap.eyeShape === 'sharp') {
          return '<path d="M' + left + ' 207Q' + (cx - 8) + ' 160 ' + right + ' 198Q' + (cx + 10) + ' 235 ' + left + ' 207Z" fill="#FFFDF8" stroke="#513A31" stroke-width="7"/>';
        }
        if (ap.eyeShape === 'droopy') {
          return '<path d="M' + left + ' 202Q' + cx + ' 165 ' + right + ' 214Q' + cx + ' 255 ' + left + ' 202Z" fill="#FFFDF8" stroke="#513A31" stroke-width="7"/>';
        }
        return '<path d="M' + left + ' 205Q' + cx + ' 160 ' + right + ' 205Q' + cx + ' 252 ' + left + ' 205Z" fill="#FFFDF8" stroke="#513A31" stroke-width="7"/>';
      };
      art = back ? '' : eyeShapeSvg(side ? 315 : 180) + (side ? '' : eyeShapeSvg(333));
      break;
    }
    case 'eyelids':
      art = back ? '' : '<path d="M128 205 Q180 160 228 205 M282 205 Q330 160 378 205" fill="none" stroke="#513A31" stroke-width="8" stroke-linecap="round"/>';
      break;
    case 'eyebrows': {
      const brow = ap.eyebrowShape === 'straight'
        ? 'M132 158L224 158 M282 158L374 158'
        : ap.eyebrowShape === 'raised_thin'
          ? 'M132 166Q178 118 224 150 M282 150Q330 118 374 166'
          : ap.eyebrowShape === 'thick_angled'
            ? 'M132 166L224 140 M282 140L374 166'
            : 'M132 160Q178 132 224 160 M282 160Q330 132 374 160';
      art = back ? '' : '<path d="' + brow + '" fill="none" stroke="' + hair + '" stroke-width="' + (ap.eyebrowShape === 'thick_angled' ? 16 : 10) + '" stroke-linecap="round"/>';
      break;
    }
    case 'nose':
      art = back ? '' : `<path d="${side ? 'M285 215 Q355 260 315 292' : 'M256 220 Q235 265 256 278 Q270 286 285 275'}" fill="none" stroke="${shadow}" stroke-width="9" stroke-linecap="round"/><ellipse cx="${side ? 315 : 266}" cy="282" rx="10" ry="6" fill="${shadow}" opacity=".45"/>`;
      break;
    case 'mouth':
      art = back ? '' : '<path d="M210 330 Q256 350 302 330" fill="none" stroke="#8F3E45" stroke-width="9" stroke-linecap="round"/>';
      break;
    case 'neck':
      art = `<path d="M185 65 Q256 105 327 65 L310 430 Q256 480 202 430Z" fill="url(#skin)" stroke="${shadow}" stroke-width="8"/><path d="M210 110 Q256 145 302 110" fill="none" stroke="${light}" stroke-width="8" opacity=".4"/>`;
      break;
    case 'torso':
      art = `<path d="M256 35 Q310 32 356 80 L445 165 L390 245 L360 220 L355 470 Q256 505 157 470 L152 220 L122 245 L67 165 L156 80 Q202 32 256 35Z" fill="url(#shirt)" stroke="${shirtShade}" stroke-width="11" stroke-linejoin="round"/><path d="M160 110 Q256 145 352 110 M180 160 Q256 190 332 160" fill="none" stroke="${shirtLight}" stroke-width="12" opacity=".38"/><path d="M256 155V440" stroke="${shirtShade}" stroke-width="5" opacity=".28"/>`;
      break;
    case 'clothing':
      if (ap.clothingStyle === 'kurta_pajama') {
        art = `<path d="M215 68 L256 125 L297 68 L326 430 Q256 462 186 430Z" fill="none" stroke="${accent}" stroke-width="12"/><path d="M256 126V405" stroke="${accent}" stroke-width="8" stroke-dasharray="5 18"/><path d="M185 415 Q256 445 327 415" fill="none" stroke="${shirtLight}" stroke-width="10"/>`;
      } else if (ap.clothingStyle === 'dress') {
        art = `<path d="M205 68 L256 125 L307 68 L326 245 Q256 285 186 245Z" fill="${shirtLight}" stroke="${shirtShade}" stroke-width="9"/><path d="M186 235 Q256 275 326 235 L395 470 Q256 515 117 470Z" fill="url(#shirt)" stroke="${shirtShade}" stroke-width="11"/><path d="M185 285 Q256 315 327 285 M160 420 Q256 455 352 420" fill="none" stroke="${accent}" stroke-width="9"/><path d="M256 125V260" stroke="${accent}" stroke-width="7"/>`;
      } else if (ap.clothingStyle === 'hoodie') {
        art = `<path d="M188 130 Q160 55 256 35 Q352 55 324 130" fill="none" stroke="${shirtShade}" stroke-width="22"/><path d="M205 75 Q256 110 307 75" fill="none" stroke="${shirtLight}" stroke-width="10"/><path d="M200 125 L256 170 L312 125" fill="none" stroke="${shirtLight}" stroke-width="10"/><path d="M256 170V390" stroke="${shirtShade}" stroke-width="7"/><path d="M180 330 Q256 300 332 330 L325 390H187Z" fill="${shirtShade}" opacity=".45"/><path d="M225 175L218 260 M287 175L294 260" stroke="${accent}" stroke-width="7" stroke-linecap="round"/>`;
      } else if (ap.clothingStyle === 'jacket_pants') {
        art = `<path d="M205 68 L256 135 L307 68 L340 420H172Z" fill="${shirtShade}" stroke="${shirtShade}" stroke-width="9"/><path d="M205 75L256 135L230 245L190 180Z M307 75L256 135L282 245L322 180Z" fill="${shirtLight}" stroke="${shirt}" stroke-width="7"/><path d="M256 135V420" stroke="${accent}" stroke-width="8"/><path d="M178 365Q256 390 334 365" fill="none" stroke="${shirtLight}" stroke-width="9"/>`;
      } else if (ap.clothingStyle === 'school_uniform') {
        art = `<path d="M205 65 L256 135 L307 65" fill="none" stroke="#F8FAFC" stroke-width="18"/><path d="M256 132 L235 220 L256 250 L277 220Z" fill="${accent}" stroke="${shirtShade}" stroke-width="6"/><path d="M170 390H342" stroke="${shirtLight}" stroke-width="9" opacity=".6"/>`;
      } else {
        art = `<path d="M205 68 L256 130 L307 68" fill="none" stroke="${accent}" stroke-width="13"/><path d="M256 130V400" stroke="${shirtShade}" stroke-width="6" opacity=".4"/><circle cx="256" cy="190" r="7" fill="${accent}"/><circle cx="256" cy="245" r="7" fill="${accent}"/><path d="M165 390 Q256 425 347 390" fill="none" stroke="${shirtLight}" stroke-width="9" opacity=".6"/>`;
      }
      break;
    case 'pelvis':
      art = `<path d="M105 70 Q256 20 407 70 L370 430 Q256 480 142 430Z" fill="url(#pants)" stroke="${pantsShade}" stroke-width="12"/><path d="M256 80V430 M145 210 Q195 230 235 210 M277 210 Q325 230 367 210" fill="none" stroke="${deriveShadeHex(pants,1.22)}" stroke-width="8" opacity=".5"/><path d="M130 92H382" stroke="${accent}" stroke-width="18"/>`;
      break;
    case 'left_upper_arm':
    case 'right_upper_arm':
    case 'left_forearm':
    case 'right_forearm': {
      const sleeve = part.includes('upper_arm');
      art = `<path d="M256 38 C190 38 166 108 184 190 L205 465 Q256 495 307 465 L328 190 C346 108 322 38 256 38Z" fill="${sleeve ? "url(#shirt)" : "url(#skin)"}" stroke="${sleeve ? shirtShade : shadow}" stroke-width="11" stroke-linejoin="round"/><path d="M216 92 Q192 220 226 420 M296 92 Q320 220 286 420" fill="none" stroke="${sleeve ? shirtLight : light}" stroke-width="12" opacity=".45"/><path d="M205 445 Q256 470 307 445" fill="none" stroke="${sleeve ? shirtShade : shadow}" stroke-width="8" opacity=".55"/>`;
      break;
    }
    case 'left_thigh':
    case 'right_thigh':
    case 'left_shin':
    case 'right_shin': {
      const upper = part.includes('thigh');
      art = `<path d="M145 35 Q256 8 367 35 L340 475 Q256 505 172 475Z" fill="url(#pants)" stroke="${pantsShade}" stroke-width="12"/><path d="M190 80 Q220 240 198 425" fill="none" stroke="${deriveShadeHex(pants,1.2)}" stroke-width="13" opacity=".42"/><path d="M${upper ? 150 : 172} ${upper ? 455 : 55} Q256 ${upper ? 490 : 90} ${upper ? 362 : 340} ${upper ? 455 : 55}" fill="none" stroke="${pantsShade}" stroke-width="9"/>`;
      break;
    }
    case 'left_hand':
    case 'right_hand':
      art = `<path d="M170 180 Q145 120 180 85 Q210 70 220 135 L226 55 Q250 30 266 62 L270 140 L292 70 Q318 60 325 88 L305 170 Q350 110 370 145 Q378 175 330 240 L290 340 Q250 390 200 340 L160 265Z" fill="url(#skin)" stroke="${shadow}" stroke-width="10" stroke-linejoin="round"/><path d="M205 230 Q250 270 305 230" fill="none" stroke="${light}" stroke-width="9"/>`;
      break;
    case 'left_foot':
    case 'right_foot':
      if (ap.shoeStyle === 'sandals') {
        art = `<path d="M120 170Q245 190 360 145L420 265Q425 330 350 355H125Q65 320 80 255Z" fill="${shoe}" stroke="#382F28" stroke-width="12"/><path d="M160 175L220 290L275 175 M250 180L305 290L350 180" fill="none" stroke="#C49A6C" stroke-width="24" stroke-linecap="round"/><path d="M110 315Q245 350 390 305" fill="none" stroke="#E8D8C5" stroke-width="12"/>`;
      } else if (ap.shoeStyle === 'boots') {
        art = `<path d="M155 70H340L365 255Q430 270 420 340Q410 375 340 375H120Q70 345 100 285L150 250Z" fill="${shoe}" stroke="#18212A" stroke-width="13"/><path d="M155 90H340" stroke="#D6C5A5" stroke-width="15"/><path d="M210 160L285 255M285 160L210 255" stroke="#E5E7EB" stroke-width="10"/><path d="M110 330Q255 360 420 325" fill="none" stroke="#111827" stroke-width="18"/>`;
      } else if (ap.shoeStyle === 'loafers') {
        art = `<path d="M115 190Q220 205 360 150L425 260Q435 330 355 355H115Q55 320 80 255Z" fill="${shoe}" stroke="#242B32" stroke-width="12"/><path d="M170 225Q250 250 335 215" fill="none" stroke="#B9A58D" stroke-width="12"/><path d="M105 315Q245 345 410 305" fill="none" stroke="#111827" stroke-width="15"/>`;
      } else {
        art = `<path d="M115 180 Q220 210 360 150 L425 260 Q440 330 360 360 L110 360 Q55 320 80 260Z" fill="${shoe}" stroke="#1F2937" stroke-width="12"/><path d="M115 275 Q245 310 410 260" fill="none" stroke="#F8FAFC" stroke-width="16"/><path d="M185 210L250 285 M245 190L300 270" stroke="#F8FAFC" stroke-width="10" opacity=".8"/>`;
      }
      break;
    case 'accessories': {
      const items = ap.accessories ?? [];
      art = [
        items.includes('glasses') ? '<g fill="none" stroke="#292524" stroke-width="12"><rect x="115" y="178" width="105" height="70" rx="24"/><rect x="292" y="178" width="105" height="70" rx="24"/><path d="M220 205H292"/></g>' : '',
        items.includes('hat') ? '<path d="M105 105Q256 5 407 105L430 145H82Z" fill="#8B5E3C" stroke="#4B3428" stroke-width="12"/>' : '',
        items.includes('scarf') ? `<path d="M170 420Q256 465 342 420L365 510H155Z" fill="${accent}" stroke="${deriveShadeHex(accent,.75)}" stroke-width="10"/>` : '',
        items.includes('headband') ? `<path d="M120 135Q256 55 392 135" fill="none" stroke="${accent}" stroke-width="20"/>` : '',
        items.includes('earrings') ? '<g fill="#FDE68A" stroke="#A16207" stroke-width="6"><circle cx="125" cy="270" r="15"/><circle cx="387" cy="270" r="15"/></g>' : '',
        items.includes('watch') ? '<rect x="185" y="360" width="142" height="82" rx="22" fill="#64748B" stroke="#1F2937" stroke-width="10"/><rect x="205" y="375" width="102" height="50" rx="10" fill="#93C5FD"/>' : '',
        items.includes('backpack') ? '<path d="M95 140Q256 65 417 140L445 450H67Z" fill="#B45309" stroke="#713F12" stroke-width="12"/>' : '',
      ].join('');
      break;
    }
    default:
      art = `<path d="M130 80Q256 20 382 80L350 440H162Z" fill="${shirt}" stroke="${shirtShade}" stroke-width="10"/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><linearGradient id="skin" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${light}"/><stop offset=".55" stop-color="${skin}"/><stop offset="1" stop-color="${shadow}"/></linearGradient><linearGradient id="shirt" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${shirtLight}"/><stop offset=".55" stop-color="${shirt}"/><stop offset="1" stop-color="${shirtShade}"/></linearGradient><linearGradient id="hair" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${hairLight}"/><stop offset=".55" stop-color="${hair}"/><stop offset="1" stop-color="${deriveShadeHex(hair,.72)}"/></linearGradient><linearGradient id="pants" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${deriveShadeHex(pants,1.18)}"/><stop offset=".58" stop-color="${pants}"/><stop offset="1" stop-color="${pantsShade}"/></linearGradient></defs><g id="${part}" data-view="${view}" data-style="${ap.clothingStyle}">${art}</g></svg>`;
}

function visemeSvg(viseme: MouthViseme): string {
  const mouth: Record<MouthViseme, string> = {
    closed: '<path d="M26 62Q64 72 102 62" fill="none" stroke="#7F1D1D" stroke-width="10" stroke-linecap="round"/>',
    mbp: '<path d="M28 60Q64 66 100 60" fill="none" stroke="#7F1D1D" stroke-width="14" stroke-linecap="round"/>',
    fv: '<path d="M28 56Q64 44 100 56L94 77Q64 86 34 77Z" fill="#7F1D1D"/><path d="M34 56H94" stroke="#FFF7ED" stroke-width="12"/>',
    oo: '<ellipse cx="64" cy="65" rx="22" ry="29" fill="#7F1D1D"/><ellipse cx="64" cy="65" rx="10" ry="17" fill="#2B1010"/>',
    oh: '<ellipse cx="64" cy="66" rx="30" ry="38" fill="#7F1D1D"/><ellipse cx="64" cy="66" rx="19" ry="27" fill="#2B1010"/><path d="M43 84Q64 95 85 84" fill="#FCA5A5"/>',
    ee: '<path d="M20 48Q64 30 108 48L102 80Q64 94 26 80Z" fill="#7F1D1D"/><path d="M28 50Q64 40 100 50L96 63H32Z" fill="#FFF7ED"/><path d="M32 68H96" stroke="#FFF7ED" stroke-width="7"/>',
    wide: '<path d="M15 45Q64 25 113 45L105 88Q64 108 23 88Z" fill="#2B1010"/><path d="M25 47Q64 35 103 47L99 62H29Z" fill="#FFF7ED"/><path d="M38 88Q64 72 90 88" fill="#FCA5A5"/>',
    ah: '<path d="M22 42Q64 20 106 42L98 95Q64 120 30 95Z" fill="#2B1010"/><path d="M29 44Q64 31 99 44L95 58H33Z" fill="#FFF7ED"/><ellipse cx="64" cy="91" rx="25" ry="15" fill="#FCA5A5"/>',
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">${mouth[viseme]}</svg>`;
}

export function materializeCharacterAssetPack(input: {
  design: CharacterDesign;
  cacheRootDir: string;
  activeView?: string;
}): { manifest: CharacterPackManifest; rigAssetPack: CharacterPackManifest; packHash: string } {
  const { design, cacheRootDir } = input;
  const appearance = normalizeCharacterAppearance(design);
  const hair = sanitizeHexColor(design.palette?.hairHex, '#211A18');
  const hash = computeCharacterIdentityHash(design);
  const root = path.join(cacheRootDir, 'characters', design.id, hash);
  const views = {} as CharacterPackManifest['views'];
  const assetHashes: Record<string, string> = {};
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    assetHashes[path.relative(root, file)] = hash;
    return file;
  };

  for (const view of ALL_CHARACTER_VIEWS) {
    const parts = {} as Record<string, string>;
    for (const part of CHARACTER_BODY_PARTS) {
      parts[part] = write(path.join(root, 'views', view, `${part}.svg`), svg(part, view, design));
    }
    views[view] = parts as typeof views[typeof view];
  }

  const visemes = {} as CharacterPackManifest['visemes'];
  for (const viseme of ALL_MOUTH_VISEMES) {
    visemes[viseme] = write(path.join(root, 'visemes', `${viseme}.svg`), visemeSvg(viseme));
  }

  const expressions = {} as CharacterPackManifest['expressions'];
  for (const expression of ALL_CHARACTER_EXPRESSIONS) {
    const expressionRoot = path.join(root, 'expressions', expression);
    const browCurve = expression === 'angry'
      ? 'M20 42 L55 54 M73 54 L108 42'
      : expression === 'sad' || expression === 'afraid'
        ? 'M20 54 L55 42 M73 42 L108 54'
        : 'M20 48 Q38 34 55 48 M73 48 Q90 34 108 48';
    const mouthPath = expression === 'happy' || expression === 'excited'
      ? 'M35 70 Q64 112 93 70'
      : expression === 'sad' || expression === 'afraid'
        ? 'M35 95 Q64 62 93 95'
        : expression === 'surprised'
          ? 'M64 65 C45 65 43 104 64 104 C85 104 83 65 64 65 Z'
          : 'M39 82 Q64 86 89 82';
    const eyePath = expression === 'surprised' || expression === 'afraid'
      ? '<ellipse cx="38" cy="58" rx="10" ry="13" fill="#292524"/><ellipse cx="90" cy="58" rx="10" ry="13" fill="#292524"/>'
      : '<path d="M27 61 Q38 52 49 61 M79 61 Q90 52 101 61" fill="none" stroke="#292524" stroke-width="5" stroke-linecap="round"/>';
    expressions[expression] = {
      eyebrows: write(path.join(expressionRoot, 'eyebrows.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><path d="${browCurve}" fill="none" stroke="${hair}" stroke-width="7" stroke-linecap="round"/></svg>`),
      eyelids: write(path.join(expressionRoot, 'eyelids.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">${eyePath}</svg>`),
      mouth: write(path.join(expressionRoot, 'mouth.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><path d="${mouthPath}" fill="${expression === 'surprised' ? '#5B2020' : 'none'}" stroke="#5B2020" stroke-width="6" stroke-linecap="round"/></svg>`),
    };
  }

  const manifest: CharacterPackManifest = {
    schemaVersion: 1,
    templateId: RIG_V2_TEMPLATE_ID,
    version: RIG_V2_TEMPLATE_VERSION,
    characterId: design.id,
    characterProfileId: design.characterProfileId ?? null,
    packId: `${design.id}-${hash}`,
    packHash: hash,
    appearance,
    palette: design.palette,
    views,
    expressions,
    visemes,
    assetHashes,
    generatedAt: new Date().toISOString(),
  } as CharacterPackManifest;

  return { manifest, rigAssetPack: manifest, packHash: manifest.packHash };
}