import type {
  BackgroundPreset,
  CharacterDesign,
  CharacterExpression,
  LipSyncCue,
  SceneCharacterPlacement,
  SceneSpec,
} from './types.ts';

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexToRgb(hex: string): { r: string; g: string; b: string } {
  const clean = hex.replace('#', '').trim();
  const safe = /^[0-9a-fA-F]{6}$/.test(clean) ? clean : '3B82F6';
  return {
    r: (parseInt(safe.slice(0, 2), 16) / 255).toFixed(3),
    g: (parseInt(safe.slice(2, 4), 16) / 255).toFixed(3),
    b: (parseInt(safe.slice(4, 6), 16) / 255).toFixed(3),
  };
}

function colorXml(hex: string, alpha = 1): string {
  const { r, g, b } = hexToRgb(hex);
  return `<color><r>${r}</r><g>${g}</g><b>${b}</b><a>${alpha.toFixed(3)}</a></color>`;
}

function backgroundPalette(preset: BackgroundPreset): {
  skyTop: string;
  skyBottom: string;
  hill: string;
  ground: string;
  accent: string;
} {
  switch (preset) {
    case 'sunny_park':
      return { skyTop: '#3B82F6', skyBottom: '#93C5FD', hill: '#16A34A', ground: '#15803D', accent: '#FACC15' };
    case 'cozy_room':
      return { skyTop: '#3F2D20', skyBottom: '#6B4D36', hill: '#573D2B', ground: '#452E1E', accent: '#F59E0B' };
    case 'night_street':
      return { skyTop: '#0F172A', skyBottom: '#1E293B', hill: '#111827', ground: '#334155', accent: '#FDE68A' };
    case 'classroom':
      return { skyTop: '#CBD5E1', skyBottom: '#E2E8F0', hill: '#14532D', ground: '#78350F', accent: '#94A3B8' };
    case 'mountain_path':
      return { skyTop: '#1D4ED8', skyBottom: '#7DD3FC', hill: '#475569', ground: '#65A30D', accent: '#F1F5F9' };
    case 'studio_dusk':
    default:
      return { skyTop: '#121822', skyBottom: '#1E293B', hill: '#1F2937', ground: '#273244', accent: '#E2E8F0' };
  }
}

function browAngleForExpression(expression: CharacterExpression): { left: number; right: number; mouthTilt: number } {
  switch (expression) {
    case 'happy':
      return { left: -8, right: 8, mouthTilt: 0 };
    case 'sad':
      return { left: 16, right: -16, mouthTilt: 0 };
    case 'angry':
      return { left: -20, right: 20, mouthTilt: 4 };
    case 'surprised':
      return { left: -12, right: 12, mouthTilt: 0 };
    case 'thinking':
      return { left: 10, right: -6, mouthTilt: -6 };
    case 'neutral':
    default:
      return { left: 0, right: 0, mouthTilt: 0 };
  }
}

function compileCharacterRigLayer(
  placement: SceneCharacterPlacement,
  design: CharacterDesign,
  endFrame: number,
  fps: number,
  cues: LipSyncCue[],
): string {
  const dir = placement.facing === 'left' ? -1 : 1;
  const hScale = Math.max(0.7, Math.min(1.25, design.heightScale));
  const bScale = Math.max(0.8, Math.min(1.25, design.buildScale));
  const baseX = Math.max(-3.2, Math.min(3.2, placement.positionX));
  const startX =
    placement.action === 'walk_in_left'
      ? -4.6
      : placement.action === 'walk_in_right'
        ? 4.6
        : baseX;
  const endX =
    placement.action === 'exit_left'
      ? -4.8
      : placement.action === 'exit_right'
        ? 4.8
        : baseX;

  const isWalking =
    placement.action === 'walk_in_left' ||
    placement.action === 'walk_in_right' ||
    placement.action === 'exit_left' ||
    placement.action === 'exit_right';

  // Root movement & breathing sway waypoints
  const rootWaypoints: string[] = [];
  const stepFrames = Math.max(12, Math.round(fps * 0.75));
  for (let f = 0; f <= endFrame; f += stepFrames) {
    const t = endFrame > 0 ? f / endFrame : 0;
    const x = startX + (endX - startX) * (isWalking ? Math.min(1, t * 1.4) : t);
    const bounceY = isWalking
      ? -0.25 + Math.abs(Math.sin(t * Math.PI * 6)) * 0.14
      : placement.action === 'celebrate'
        ? -0.25 + Math.abs(Math.sin(t * Math.PI * 4)) * 0.26
        : -0.25 + ((Math.round(f / stepFrames) % 2) * 0.05);
    rootWaypoints.push(
      `<waypoint time="${f}f" before="clamped" after="clamped"><vector><x>${x.toFixed(3)}</x><y>${bounceY.toFixed(3)}</y></vector></waypoint>`,
    );
  }
  if (!rootWaypoints.some((w) => w.includes(`time="${endFrame}f"`))) {
    rootWaypoints.push(
      `<waypoint time="${endFrame}f" before="clamped" after="clamped"><vector><x>${endX.toFixed(3)}</x><y>-0.250</y></vector></waypoint>`,
    );
  }

  // Leg swing waypoints for walk cycles
  const legWaypointsL: string[] = [];
  const legWaypointsR: string[] = [];
  const cycleStep = Math.max(6, Math.round(fps * 0.3));
  for (let f = 0; f <= endFrame; f += cycleStep) {
    const phase = Math.sin((f / fps) * Math.PI * 3.0);
    const amp = isWalking ? 24 : placement.action === 'celebrate' ? 12 : 0;
    legWaypointsL.push(`<waypoint time="${f}f" before="clamped" after="clamped"><angle value="${(phase * amp).toFixed(1)}"/></waypoint>`);
    legWaypointsR.push(`<waypoint time="${f}f" before="clamped" after="clamped"><angle value="${(-phase * amp).toFixed(1)}"/></waypoint>`);
  }

  // Right arm pivot waypoints (wave / point / talk / celebrate / idle)
  const armWaypoints: string[] = [];
  for (let f = 0; f <= endFrame; f += Math.max(8, Math.round(fps * 0.4))) {
    let angle = 14;
    if (placement.action === 'wave') angle = 88 + Math.sin((f / fps) * Math.PI * 4) * 26;
    else if (placement.action === 'celebrate') angle = 128 + Math.sin((f / fps) * Math.PI * 5) * 18;
    else if (placement.action === 'point') angle = 82;
    else if (placement.action === 'talk') angle = 34 + Math.sin((f / fps) * Math.PI * 2.5) * 18;
    else if (isWalking) angle = Math.sin((f / fps) * Math.PI * 3) * 22;
    armWaypoints.push(`<waypoint time="${f}f" before="clamped" after="clamped"><angle value="${angle.toFixed(1)}"/></waypoint>`);
  }

  // Eye blink schedule every ~3.2s
  const eyeWaypoints: string[] = [
    `<waypoint time="0f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>`,
  ];
  const blinkInterval = Math.round(fps * 3.2);
  for (let f = Math.round(fps * 1.1); f + 4 < endFrame; f += blinkInterval) {
    eyeWaypoints.push(`<waypoint time="${f}f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>`);
    eyeWaypoints.push(`<waypoint time="${f + 2}f" before="clamped" after="clamped"><vector><x>1.0</x><y>0.12</y></vector></waypoint>`);
    eyeWaypoints.push(`<waypoint time="${f + 5}f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>`);
  }
  eyeWaypoints.push(`<waypoint time="${endFrame}f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>`);

  // Lip-sync mouth scale waypoints directly bound to DialogueLine + WAV envelope cues
  const charCues = cues
    .filter((c) => c.speakerId === design.id && c.startFrame <= endFrame)
    .sort((a, b) => a.startFrame - b.startFrame);
  const mouthScaleWaypoints: string[] = [
    `<waypoint time="0f" before="clamped" after="clamped"><vector><x>1.000</x><y>0.220</y></vector></waypoint>`,
  ];
  for (const cue of charCues) {
    const sy = Math.max(0.2, Math.min(2.1, 0.22 + cue.openness * 1.85));
    const sx = cue.viseme === 'oo' || cue.viseme === 'oh' ? 0.72 : cue.viseme === 'wide' || cue.viseme === 'ee' ? 1.25 : 1.0;
    const f = Math.min(endFrame, Math.max(0, cue.startFrame));
    mouthScaleWaypoints.push(
      `<waypoint time="${f}f" before="clamped" after="clamped"><vector><x>${sx.toFixed(3)}</x><y>${sy.toFixed(3)}</y></vector></waypoint>`,
    );
  }
  mouthScaleWaypoints.push(
    `<waypoint time="${endFrame}f" before="clamped" after="clamped"><vector><x>1.000</x><y>0.220</y></vector></waypoint>`,
  );

  const expr = browAngleForExpression(placement.expression);
  const desc = xmlEscape(`Char_${design.id}_${design.name}`);

  return `
  <layer type="group" active="true" version="0.1" desc="${desc}">
    <param name="transformation">
      <composite type="transformation">
        <offset>
          <animated type="vector">
            ${rootWaypoints.join('\n            ')}
          </animated>
        </offset>
        <angle><angle value="0.0"/></angle>
        <skew_angle><angle value="0.0"/></skew_angle>
        <scale><vector><x>${(dir * bScale).toFixed(3)}</x><y>${hScale.toFixed(3)}</y></vector></scale>
      </composite>
    </param>
    <param name="canvas">
      <canvas>
        <!-- Shadow -->
        <layer type="circle" active="true" version="0.2" desc="${desc}_Shadow">
          <param name="color">${colorXml('#0A0D12', 0.42)}</param>
          <param name="radius"><real value="0.48"/></param>
          <param name="origin"><vector><x>0.0</x><y>-0.98</y></vector></param>
        </layer>
        <!-- Left Leg Pivot -->
        <layer type="group" active="true" version="0.1" desc="${desc}_LeftLeg">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>-0.14</x><y>-0.35</y></vector></offset>
              <angle><animated type="angle">${legWaypointsL.join('')}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas"><canvas>
            <layer type="rectangle" active="true" version="0.2" desc="LegL">
              <param name="color">${colorXml(design.palette.pantsHex)}</param>
              <param name="point1"><vector><x>-0.09</x><y>0.04</y></vector></param>
              <param name="point2"><vector><x>0.09</x><y>-0.62</y></vector></param>
            </layer>
          </canvas></param>
        </layer>
        <!-- Right Leg Pivot -->
        <layer type="group" active="true" version="0.1" desc="${desc}_RightLeg">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>0.14</x><y>-0.35</y></vector></offset>
              <angle><animated type="angle">${legWaypointsR.join('')}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas"><canvas>
            <layer type="rectangle" active="true" version="0.2" desc="LegR">
              <param name="color">${colorXml(design.palette.pantsHex)}</param>
              <param name="point1"><vector><x>-0.09</x><y>0.04</y></vector></param>
              <param name="point2"><vector><x>0.09</x><y>-0.62</y></vector></param>
            </layer>
          </canvas></param>
        </layer>
        <!-- Torso -->
        <layer type="rectangle" active="true" version="0.2" desc="${desc}_Torso">
          <param name="color">${colorXml(design.palette.shirtHex)}</param>
          <param name="point1"><vector><x>-0.34</x><y>0.36</y></vector></param>
          <param name="point2"><vector><x>0.34</x><y>-0.38</y></vector></param>
        </layer>
        <!-- Accent Collar -->
        <layer type="rectangle" active="true" version="0.2" desc="${desc}_Accent">
          <param name="color">${colorXml(design.palette.accentHex)}</param>
          <param name="point1"><vector><x>-0.22</x><y>0.36</y></vector></param>
          <param name="point2"><vector><x>0.22</x><y>0.24</y></vector></param>
        </layer>
        <!-- Left Arm -->
        <layer type="rectangle" active="true" version="0.2" desc="${desc}_LeftArm">
          <param name="color">${colorXml(design.palette.shirtHex)}</param>
          <param name="point1"><vector><x>-0.50</x><y>0.26</y></vector></param>
          <param name="point2"><vector><x>-0.35</x><y>-0.26</y></vector></param>
        </layer>
        <!-- Right Animated Arm Pivot -->
        <layer type="group" active="true" version="0.1" desc="${desc}_RightArmPivot">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>0.34</x><y>0.24</y></vector></offset>
              <angle><animated type="angle">${armWaypoints.join('')}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas"><canvas>
            <layer type="rectangle" active="true" version="0.2" desc="Forearm">
              <param name="color">${colorXml(design.palette.shirtHex)}</param>
              <param name="point1"><vector><x>-0.06</x><y>0.07</y></vector></param>
              <param name="point2"><vector><x>0.56</x><y>-0.07</y></vector></param>
            </layer>
            <layer type="circle" active="true" version="0.2" desc="Hand">
              <param name="color">${colorXml(design.palette.skinHex)}</param>
              <param name="radius"><real value="0.11"/></param>
              <param name="origin"><vector><x>0.60</x><y>0.0</y></vector></param>
            </layer>
          </canvas></param>
        </layer>
        <!-- Head, Hair, Expressions & Lip-Sync Mouth -->
        <layer type="group" active="true" version="0.1" desc="${desc}_Head">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>0.0</x><y>0.74</y></vector></offset>
              <angle><angle value="${expr.mouthTilt.toFixed(1)}"/></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas"><canvas>
            <layer type="circle" active="true" version="0.2" desc="Face">
              <param name="color">${colorXml(design.palette.skinHex)}</param>
              <param name="radius"><real value="0.34"/></param>
              <param name="origin"><vector><x>0.0</x><y>0.0</y></vector></param>
            </layer>
            <layer type="circle" active="true" version="0.2" desc="Hair">
              <param name="color">${colorXml(design.palette.hairHex)}</param>
              <param name="radius"><real value="0.30"/></param>
              <param name="origin"><vector><x>-0.02</x><y>0.17</y></vector></param>
            </layer>
            <layer type="group" active="true" version="0.1" desc="Eyes">
              <param name="transformation">
                <composite type="transformation">
                  <offset><vector><x>0.04</x><y>0.02</y></vector></offset>
                  <angle><angle value="0.0"/></angle>
                  <skew_angle><angle value="0.0"/></skew_angle>
                  <scale><animated type="vector">${eyeWaypoints.join('')}</animated></scale>
                </composite>
              </param>
              <param name="canvas"><canvas>
                <layer type="circle" active="true" version="0.2" desc="EyeL">
                  <param name="color">${colorXml('#111827')}</param>
                  <param name="radius"><real value="0.045"/></param>
                  <param name="origin"><vector><x>-0.10</x><y>0.0</y></vector></param>
                </layer>
                <layer type="circle" active="true" version="0.2" desc="EyeR">
                  <param name="color">${colorXml('#111827')}</param>
                  <param name="radius"><real value="0.045"/></param>
                  <param name="origin"><vector><x>0.11</x><y>0.0</y></vector></param>
                </layer>
              </canvas></param>
            </layer>
            <!-- Expression Brows -->
            <layer type="group" active="true" version="0.1" desc="BrowL">
              <param name="transformation"><composite type="transformation">
                <offset><vector><x>-0.06</x><y>0.12</y></vector></offset>
                <angle><angle value="${expr.left.toFixed(1)}"/></angle>
                <skew_angle><angle value="0.0"/></skew_angle>
                <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
              </composite></param>
              <param name="canvas"><canvas>
                <layer type="rectangle" active="true" version="0.2" desc="BrowLShape">
                  <param name="color">${colorXml(design.palette.hairHex)}</param>
                  <param name="point1"><vector><x>-0.06</x><y>0.02</y></vector></param>
                  <param name="point2"><vector><x>0.06</x><y>-0.015</y></vector></param>
                </layer>
              </canvas></param>
            </layer>
            <layer type="group" active="true" version="0.1" desc="BrowR">
              <param name="transformation"><composite type="transformation">
                <offset><vector><x>0.15</x><y>0.12</y></vector></offset>
                <angle><angle value="${expr.right.toFixed(1)}"/></angle>
                <skew_angle><angle value="0.0"/></skew_angle>
                <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
              </composite></param>
              <param name="canvas"><canvas>
                <layer type="rectangle" active="true" version="0.2" desc="BrowRShape">
                  <param name="color">${colorXml(design.palette.hairHex)}</param>
                  <param name="point1"><vector><x>-0.06</x><y>0.02</y></vector></param>
                  <param name="point2"><vector><x>0.06</x><y>-0.015</y></vector></param>
                </layer>
              </canvas></param>
            </layer>
            <!-- Lip-Synced Animated Mouth -->
            <layer type="group" active="true" version="0.1" desc="MouthPivot">
              <param name="transformation"><composite type="transformation">
                <offset><vector><x>0.04</x><y>-0.14</y></vector></offset>
                <angle><angle value="0.0"/></angle>
                <skew_angle><angle value="0.0"/></skew_angle>
                <scale><animated type="vector">${mouthScaleWaypoints.join('')}</animated></scale>
              </composite></param>
              <param name="canvas"><canvas>
                <layer type="circle" active="true" version="0.2" desc="MouthShape">
                  <param name="color">${colorXml('#7F1D1D')}</param>
                  <param name="radius"><real value="0.085"/></param>
                  <param name="origin"><vector><x>0.0</x><y>0.0</y></vector></param>
                </layer>
              </canvas></param>
            </layer>
          </canvas></param>
        </layer>
      </canvas>
    </param>
  </layer>`;
}

/**
 * Compiles a structured Episode SceneSpec into a genuine articulated multi-character
 * Synfig Studio (.sif) XML vector animation with camera movement, parallax background,
 * expression rigs, limb cycles, eye blinks, and frame-accurate lip-sync mouth waypoints.
 */
export function compileSceneToSynfigXml(
  scene: SceneSpec,
  characters: CharacterDesign[],
  options: { width?: number; height?: number; fps?: number } = {},
): string {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const fps = options.fps ?? 24;
  const endFrame = Math.max(12, Math.round(scene.durationSeconds * fps) - 1);
  const bg = backgroundPalette(scene.backgroundPreset);
  const charById = new Map(characters.map((c) => [c.id, c]));

  // Camera transform waypoints wrapped around the entire scene canvas.
  let camStart = { x: 0, y: 0, scale: 1.0 };
  let camEnd = { x: 0, y: 0, scale: 1.0 };
  if (scene.cameraMove === 'pan_left') {
    camStart = { x: 0.45, y: 0, scale: 1.06 };
    camEnd = { x: -0.45, y: 0, scale: 1.06 };
  } else if (scene.cameraMove === 'pan_right') {
    camStart = { x: -0.45, y: 0, scale: 1.06 };
    camEnd = { x: 0.45, y: 0, scale: 1.06 };
  } else if (scene.cameraMove === 'zoom_in') {
    camStart = { x: 0, y: 0, scale: 1.0 };
    camEnd = { x: 0, y: -0.08, scale: 1.16 };
  } else if (scene.cameraMove === 'zoom_out') {
    camStart = { x: 0, y: -0.08, scale: 1.16 };
    camEnd = { x: 0, y: 0, scale: 1.0 };
  }

  const rigLayers = scene.characters
    .map((placement) => {
      const design = charById.get(placement.characterId);
      if (!design) return '';
      return compileCharacterRigLayer(placement, design, endFrame, fps, scene.lipSyncCues ?? []);
    })
    .filter(Boolean)
    .join('\n');

  const safeTitle = xmlEscape(scene.title || scene.id);
  const safeDesc = xmlEscape(scene.actionSummary || scene.backgroundDescription || scene.title);

  return `<?xml version="1.0" encoding="UTF-8"?>
<canvas version="1.0" width="${width}" height="${height}" xres="2834.645752" yres="2834.645752"
        view-box="-4.0 2.25 4.0 -2.25" antialias="1" fps="${fps.toFixed(6)}"
        begin-time="0f" end-time="${endFrame}f" bgcolor="0.070000 0.086000 0.110000 1.000000">
  <name>${safeTitle}</name>
  <desc>${safeDesc}</desc>
  <layer type="group" active="true" version="0.1" desc="CameraRig">
    <param name="transformation">
      <composite type="transformation">
        <offset><animated type="vector">
          <waypoint time="0f" before="linear" after="linear"><vector><x>${camStart.x.toFixed(3)}</x><y>${camStart.y.toFixed(3)}</y></vector></waypoint>
          <waypoint time="${endFrame}f" before="linear" after="linear"><vector><x>${camEnd.x.toFixed(3)}</x><y>${camEnd.y.toFixed(3)}</y></vector></waypoint>
        </animated></offset>
        <angle><angle value="0.0"/></angle>
        <skew_angle><angle value="0.0"/></skew_angle>
        <scale><animated type="vector">
          <waypoint time="0f" before="linear" after="linear"><vector><x>${camStart.scale.toFixed(3)}</x><y>${camStart.scale.toFixed(3)}</y></vector></waypoint>
          <waypoint time="${endFrame}f" before="linear" after="linear"><vector><x>${camEnd.scale.toFixed(3)}</x><y>${camEnd.scale.toFixed(3)}</y></vector></waypoint>
        </animated></scale>
      </composite>
    </param>
    <param name="canvas"><canvas>
      <!-- Parallax Backdrop -->
      <layer type="SolidColor" active="true" version="0.1" desc="SkyTop">
        <param name="color">${colorXml(bg.skyTop)}</param>
      </layer>
      <layer type="rectangle" active="true" version="0.2" desc="SkyHorizon">
        <param name="color">${colorXml(bg.skyBottom)}</param>
        <param name="point1"><vector><x>-4.8</x><y>0.4</y></vector></param>
        <param name="point2"><vector><x>4.8</x><y>-1.2</y></vector></param>
      </layer>
      <!-- Celestial / Lighting Accent -->
      <layer type="circle" active="true" version="0.2" desc="CelestialAccent">
        <param name="color">${colorXml(bg.accent, 0.85)}</param>
        <param name="radius"><real value="0.48"/></param>
        <param name="origin"><vector><x>2.4</x><y>1.35</y></vector></param>
      </layer>
      <!-- Drifting Cloud Layer -->
      <layer type="group" active="true" version="0.1" desc="CloudParallax">
        <param name="transformation"><composite type="transformation">
          <offset><animated type="vector">
            <waypoint time="0f" before="linear" after="linear"><vector><x>-3.4</x><y>1.25</y></vector></waypoint>
            <waypoint time="${endFrame}f" before="linear" after="linear"><vector><x>3.4</x><y>1.18</y></vector></waypoint>
          </animated></offset>
          <angle><angle value="0.0"/></angle>
          <skew_angle><angle value="0.0"/></skew_angle>
          <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
        </composite></param>
        <param name="canvas"><canvas>
          <layer type="circle" active="true" version="0.2" desc="CloudA">
            <param name="color">${colorXml('#E2E8F0', 0.45)}</param>
            <param name="radius"><real value="0.34"/></param>
            <param name="origin"><vector><x>-0.32</x><y>0.0</y></vector></param>
          </layer>
          <layer type="circle" active="true" version="0.2" desc="CloudB">
            <param name="color">${colorXml('#F8FAFC', 0.50)}</param>
            <param name="radius"><real value="0.44"/></param>
            <param name="origin"><vector><x>0.06</x><y>0.08</y></vector></param>
          </layer>
        </canvas></param>
      </layer>
      <!-- Midground Hill -->
      <layer type="circle" active="true" version="0.2" desc="MidgroundHill">
        <param name="color">${colorXml(bg.hill)}</param>
        <param name="radius"><real value="3.6"/></param>
        <param name="origin"><vector><x>-1.8</x><y>-3.5</y></vector></param>
      </layer>
      <!-- Ground Plane -->
      <layer type="rectangle" active="true" version="0.2" desc="GroundPlane">
        <param name="color">${colorXml(bg.ground)}</param>
        <param name="point1"><vector><x>-4.8</x><y>-1.15</y></vector></param>
        <param name="point2"><vector><x>4.8</x><y>-2.8</y></vector></param>
      </layer>
      ${rigLayers}
    </canvas></param>
  </layer>
</canvas>
`;
}
