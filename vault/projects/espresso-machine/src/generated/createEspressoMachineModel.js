import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

                                      
                      
                       
                          
                       
                             
                                                      
  

                                      
                                        
                                     
                                          
                                     
                                                      
  

                                              

// bevelEnabled defaults to true on THREE.ExtrudeGeometry and rounds every
// corner — sharp/pointed profiles (blades, fork tines, spikes) need
// bevelEnabled: false plus lineTo()-only path segments near the tip, since a
// curve command cannot produce a true converging point.
function buildExtrudeShape(points                    , holes                       )              {
  const shape = new THREE.Shape();
  if (points.length > 0) {
    shape.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i += 1) {
      shape.lineTo(points[i][0], points[i][1]);
    }
  }
  // Cutouts (e.g. an oval wire-cutter hole) as THREE.Path added to shape.holes —
  // dep-free boolean subtraction via the tessellator, no CSG library needed.
  for (const loop of holes ?? []) {
    if (loop.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(loop[0][0], loop[0][1]);
    for (let i = 1; i < loop.length; i += 1) path.lineTo(loop[i][0], loop[i][1]);
    path.closePath();
    shape.holes.push(path);
  }
  return shape;
}

// Build an N-gon oval loop (for hole authoring from a compact {cx,cy,rx,ry} descriptor).
function ovalLoop(cx        , cy        , rx        , ry        , seg = 24)                     {
  const loop                     = [];
  for (let i = 0; i < seg; i += 1) {
    const a = (i / seg) * Math.PI * 2;
    loop.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return loop;
}

function buildExtrudeGeometry(profile                                                                                                                                               )                        {
  const holes = [...(profile.holes ?? []), ...((profile.ovalHoles ?? []).map((o) => ovalLoop(o.cx, o.cy, o.rx, o.ry)))];
  const shape = buildExtrudeShape(profile.points, holes);
  return new THREE.ExtrudeGeometry(shape, {
    depth: profile.depth,
    bevelEnabled: false,
    steps: 1,
  });
}

function buildLatheGeometry(profile                                                   )                      {
  const points = profile.points.map(([x, y]) => new THREE.Vector2(Math.max(0.0001, x), y));
  return new THREE.LatheGeometry(points, profile.segments ?? 24);
}

function buildTubeGeometry(
  path                                                                                                    ,
)                     {
  const vectors = path.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(vectors, path.closed ?? false);
  const tubularSegments = Math.max(8, path.points.length * 6);
  return new THREE.TubeGeometry(curve, tubularSegments, path.radius ?? 0.05, path.radialSegments ?? 8, path.closed ?? false);
}

// Plan 1.3 F.6 — sweep a thin 2D cross-section along a 3D spine so a curved
// form (hooked blade, handle) reads correctly from EVERY camera angle, not just
// the reference angle a flat extrude happens to match. Uses ExtrudeGeometry's
// native extrudePath; bevelEnabled: false keeps sharp tips (same rule as F.5).
function buildCurveSweepGeometry(
  sweep                                                                                                       ,
)                        {
  const shape = new THREE.Shape();
  const cs = sweep.crossSection.points;
  if (cs.length > 0) {
    shape.moveTo(cs[0][0], cs[0][1]);
    for (let i = 1; i < cs.length; i += 1) shape.lineTo(cs[i][0], cs[i][1]);
    shape.closePath();
  }
  const spine = sweep.spine.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const path = new THREE.CatmullRomCurve3(spine, sweep.closed ?? false);
  return new THREE.ExtrudeGeometry(shape, {
    extrudePath: path,
    steps: Math.max(24, spine.length * 8),
    bevelEnabled: false,
  });
}

function hashString(value        )         {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function readLayerNumber(value         , keys          , fallback        )         {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    const record = value                           ;
    for (const key of keys) {
      if (typeof record[key] === 'number') return record[key]          ;
    }
  }
  return fallback;
}

function hexToRgb(hex        )                           {
  const normalized = /^#[0-9a-f]{3}$/i.test(hex)
    ? '#' + hex.slice(1).split('').map((part) => part + part).join('')
    : hex;
  const value = /^#[0-9a-f]{6}$/i.test(normalized) ? Number.parseInt(normalized.slice(1), 16) : 0x8a7a5f;
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function materialPalette(spec                    )           {
  const palette = spec.colorVariation?.palette;
  if (Array.isArray(palette) && palette.length > 0) return palette.filter((value) => typeof value === 'string');
  const secondary = spec.albedo?.secondary;
  const colors = [spec.baseColor ?? spec.color ?? spec.albedo?.dominant, ...(Array.isArray(secondary) ? secondary : [])];
  return colors.filter((value)                  => typeof value === 'string' && value.startsWith('#'));
}

function clamp01(value        )         {
  return Math.max(0, Math.min(1, value));
}

function smoothCurve(value        )         {
  return value * value * (3 - 2 * value);
}

function periodicHash(x        , y        , seed        , periodX        , periodY        )         {
  const wrappedX = ((x % periodX) + periodX) % periodX;
  const wrappedY = ((y % periodY) + periodY) % periodY;
  let value = Math.imul(wrappedX + seed * 17, 374761393) ^ Math.imul(wrappedY + seed * 31, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise(u        , v        , seed        , periodX        , periodY        )         {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smoothCurve(x - x0);
  const ty = smoothCurve(y - y0);
  const a = periodicHash(x0, y0, seed, periodX, periodY);
  const b = periodicHash(x0 + 1, y0, seed, periodX, periodY);
  const c = periodicHash(x0, y0 + 1, seed, periodX, periodY);
  const d = periodicHash(x0 + 1, y0 + 1, seed, periodX, periodY);
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(a, b, tx), THREE.MathUtils.lerp(c, d, tx), ty);
}

                    
                    
                    
                   
                   
                 
  

function surfaceBands(spec                    )                {
  const source = Array.isArray(spec.surfaceFrequencyBands) ? spec.surfaceFrequencyBands : [];
  const parsed = source.flatMap((item         ) => {
    if (!item || typeof item !== 'object') return [];
    const band = item                           ;
    const frequency = typeof band.frequency === 'number' ? band.frequency : 0;
    const amplitude = typeof band.amplitude === 'number' ? band.amplitude : 0;
    if (frequency <= 0 || amplitude <= 0) return [];
    const stretch = Array.isArray(band.stretch) ? band.stretch : [1, 1];
    const description = `${String(band.pattern ?? '')} ${String(band.role ?? '')}`.toLowerCase();
    return [{
      frequency,
      amplitude,
      stretchX: typeof stretch[0] === 'number' ? Math.max(0.1, stretch[0]) : 1,
      stretchY: typeof stretch[1] === 'number' ? Math.max(0.1, stretch[1]) : 1,
      ridge: /(ridge|groove|grain|fiber|striated|crack)/.test(description),
    }];
  });
  return parsed.length > 0 ? parsed : [
    { frequency: 2, amplitude: 0.42, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 12, amplitude: 0.22, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 56, amplitude: 0.08, stretchX: 1, stretchY: 1, ridge: false },
  ];
}

function sampleSurface(u        , v        , bands               , seed        )         {
  let value = 0;
  let weight = 0;
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index];
    const periodX = Math.max(1, Math.round(band.frequency * band.stretchX));
    const periodY = Math.max(1, Math.round(band.frequency * band.stretchY));
    let sample = periodicValueNoise(u, v, seed + index * 1013, periodX, periodY);
    if (band.ridge) sample = 1 - Math.abs(sample * 2 - 1);
    value += sample * band.amplitude;
    weight += band.amplitude;
  }
  return weight > 0 ? clamp01(value / weight) : 0.5;
}

function mixPalette(colors                            , value        )                           {
  if (colors.length === 1) return colors[0];
  const scaled = clamp01(value) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(scaled));
  const mix = scaled - index;
  const a = colors[index];
  const b = colors[index + 1];
  return [
    Math.round(THREE.MathUtils.lerp(a[0], b[0], mix)),
    Math.round(THREE.MathUtils.lerp(a[1], b[1], mix)),
    Math.round(THREE.MathUtils.lerp(a[2], b[2], mix)),
  ];
}

                                                           
                          
                            
                         
                             
  

function parseRgba(value        )                           {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(value);
  if (!match) return [138, 122, 95];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

// Analytical per-pixel gradient sample. The extraction schema's colorGradient carries
// exact rgba(...) stop colors (see extract_part_color_recipe.py), so this samples the
// same trend directly in JS math rather than round-tripping through a Canvas 2D
// createLinearGradient/createRadialGradient object — same visual result, and it composes
// directly with the existing noise/height-correlated colorVariation blend below.
function sampleColorGradient(gradient                   , u        , v        )                           {
  const stops = gradient.stops.length >= 2 ? gradient.stops : [{ offset: 0, color: 'rgba(138,122,95,1)' }, { offset: 1, color: 'rgba(138,122,95,1)' }];
  let t        ;
  if (gradient.type === 'radial') {
    const [cx, cy] = gradient.axis;
    const dx = u - cx;
    const dy = v - cy;
    const maxRadius = Math.max(0.001, Math.hypot(Math.max(cx, 1 - cx), Math.max(cy, 1 - cy)));
    t = clamp01(Math.hypot(dx, dy) / maxRadius);
  } else {
    const [ax, ay] = gradient.axis;
    const projection = (u - 0.5) * ax + (v - 0.5) * ay;
    const maxProjection = 0.5 * (Math.abs(ax) + Math.abs(ay)) || 0.5;
    t = clamp01(projection / maxProjection + 0.5);
  }
  const scaled = t * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.max(0, Math.floor(scaled)));
  const mix = scaled - index;
  const a = parseRgba(stops[index].color);
  const b = parseRgba(stops[index + 1].color);
  return [
    THREE.MathUtils.lerp(a[0], b[0], mix),
    THREE.MathUtils.lerp(a[1], b[1], mix),
    THREE.MathUtils.lerp(a[2], b[2], mix),
  ];
}

function writePixel(data                   , offset        , red        , green        , blue        )       {
  data[offset] = Math.max(0, Math.min(255, Math.round(red)));
  data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
  data[offset + 2] = Math.max(0, Math.min(255, Math.round(blue)));
  data[offset + 3] = 255;
}

function makeCanvas(size        )                    {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function createMapTexture(
  canvas                   ,
  colorSpace                  ,
  spec                    ,
  options                        ,
)                      {
  const texture = new THREE.CanvasTexture(canvas);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [2, 2];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 2,
    typeof repeat[1] === 'number' ? repeat[1] : 2,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

                             
                        
                           
                        
                        
                    
                                                      
  

function referenceMapUrl(spec                    , channel        )                {
  const reference = spec.referencePbr;
  if (!reference || typeof reference !== 'object') return null;
  if (reference.usable === false) return null;
  const confidence = typeof reference.confidence === 'number'
    ? reference.confidence
    : (typeof reference.estimatedFidelity === 'number' ? reference.estimatedFidelity : 0);
  const threshold = typeof reference.targetThreshold === 'number' ? reference.targetThreshold : 0.7;
  if (confidence < threshold) return null;
  const maps = reference.maps;
  if (!maps || typeof maps !== 'object') return null;
  const map = (maps                           )[channel];
  if (!map || typeof map !== 'object') return null;
  const record = map                           ;
  const url = typeof record.url === 'string' && record.url.trim() ? record.url : record.path;
  return typeof url === 'string' && url.trim() ? url : null;
}

function createLoadedMapTexture(
  url        ,
  colorSpace                  ,
  spec                    ,
  options                        ,
)                {
  const texture = new THREE.TextureLoader().load(url);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [1, 1];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 1,
    typeof repeat[1] === 'number' ? repeat[1] : 1,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

function makeReferenceTextureSet(spec                    , options                        )                              {
  const albedo = referenceMapUrl(spec, 'albedo');
  const roughness = referenceMapUrl(spec, 'roughness');
  const height = referenceMapUrl(spec, 'height');
  const normal = referenceMapUrl(spec, 'normal');
  const ao = referenceMapUrl(spec, 'ao');
  if (!albedo || !roughness || !height || !normal || !ao) return null;
  return {
    albedo: createLoadedMapTexture(albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createLoadedMapTexture(roughness, THREE.NoColorSpace, spec, options),
    height: createLoadedMapTexture(height, THREE.NoColorSpace, spec, options),
    normal: createLoadedMapTexture(normal, THREE.NoColorSpace, spec, options),
    ao: createLoadedMapTexture(ao, THREE.NoColorSpace, spec, options),
    source: 'reference-pixel-extraction',
  };
}

function makeProceduralTextureSet(
  id        ,
  spec                    ,
  options                        ,
)                              {
  if (typeof document === 'undefined') return null;
  const qualityFirst = (options.qualityPriority ?? 'reference-fidelity') === 'reference-fidelity';
  const requested = options.textureSize ?? spec.textureResolution;
  const requestedSize = typeof requested === 'number' && Number.isFinite(requested)
    ? requested
    : (qualityFirst ? 1024 : 512);
  const size = Math.max(256, Math.min(2048, 2 ** Math.round(Math.log2(requestedSize))));
  const canvases = {
    albedo: makeCanvas(size),
    roughness: makeCanvas(size),
    height: makeCanvas(size),
    normal: makeCanvas(size),
    ao: makeCanvas(size),
  };
  const contexts = {
    albedo: canvases.albedo.getContext('2d'),
    roughness: canvases.roughness.getContext('2d'),
    height: canvases.height.getContext('2d'),
    normal: canvases.normal.getContext('2d'),
    ao: canvases.ao.getContext('2d'),
  };
  if (!contexts.albedo || !contexts.roughness || !contexts.height || !contexts.normal || !contexts.ao) return null;
  const images = {
    albedo: contexts.albedo.createImageData(size, size),
    roughness: contexts.roughness.createImageData(size, size),
    height: contexts.height.createImageData(size, size),
    normal: contexts.normal.createImageData(size, size),
    ao: contexts.ao.createImageData(size, size),
  };
  const seed = hashString(id);
  const bands = surfaceBands(spec);
  const heightField = new Float32Array(size * size);
  const roughnessField = new Float32Array(size * size);
  const palette = materialPalette(spec);
  const fallback = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  const colors = (palette.length >= 2 ? palette : [fallback, '#6E614B', '#A08F70']).map(hexToRgb);
  const baseRoughness = clamp01(readLayerNumber(spec.roughness, ['base'], 0.76));
  const roughnessVariation = clamp01(readLayerNumber(spec.roughness, ['variation'], 0.18));
  const colorAmplitude = clamp01(readLayerNumber(spec.colorVariation, ['amplitude', 'variation'], 0.18));
  const heightCorrelation = clamp01(readLayerNumber(spec.colorVariation, ['heightCorrelation'], 0.3));
  const colorGradient                                = spec.colorGradient;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const index = y * size + x;
      const height = sampleSurface(u, v, bands, seed + 101);
      const roughNoise = sampleSurface(u, v, bands, seed + 7001);
      const colorNoise = sampleSurface(u, v, bands, seed + 15013);
      heightField[index] = height;
      roughnessField[index] = clamp01(baseRoughness + (roughNoise - 0.5) * roughnessVariation * 2);
      let color                          ;
      if (colorGradient) {
        // Evidence-derived spatial gradient (Plan 1.3 Workstream C) takes priority
        // over the noise-based palette blend below — it is a measured trend, not a guess.
        color = sampleColorGradient(colorGradient, u, v);
      } else {
        const paletteValue = clamp01(
          0.5 + (colorNoise - 0.5) * colorAmplitude * 2 + (height - 0.5) * heightCorrelation
        );
        color = mixPalette(colors, paletteValue);
      }
      writePixel(images.albedo.data, index * 4, color[0], color[1], color[2]);
    }
  }
  const normalStrength = Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35));
  const aoStrength = clamp01(readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35));
  for (let y = 0; y < size; y += 1) {
    const up = ((y - 1 + size) % size) * size;
    const down = ((y + 1) % size) * size;
    for (let x = 0; x < size; x += 1) {
      const left = (x - 1 + size) % size;
      const right = (x + 1) % size;
      const index = y * size + x;
      const center = heightField[index];
      const dx = (heightField[y * size + right] - heightField[y * size + left]) * normalStrength * 6;
      const dy = (heightField[down + x] - heightField[up + x]) * normalStrength * 6;
      const inverseLength = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const normalX = -dx * inverseLength;
      const normalY = -dy * inverseLength;
      const normalZ = inverseLength;
      const neighborAverage = (
        heightField[y * size + left] + heightField[y * size + right]
        + heightField[up + x] + heightField[down + x]
      ) * 0.25;
      const cavity = Math.max(0, neighborAverage - center);
      const ao = clamp01(1 - aoStrength * (cavity * 12 + (1 - center) * 0.16));
      const offset = index * 4;
      const heightByte = center * 255;
      const roughnessByte = roughnessField[index] * 255;
      writePixel(images.height.data, offset, heightByte, heightByte, heightByte);
      writePixel(images.roughness.data, offset, roughnessByte, roughnessByte, roughnessByte);
      writePixel(
        images.normal.data, offset,
        (normalX * 0.5 + 0.5) * 255,
        (normalY * 0.5 + 0.5) * 255,
        (normalZ * 0.5 + 0.5) * 255,
      );
      writePixel(images.ao.data, offset, ao * 255, ao * 255, ao * 255);
    }
  }
  contexts.albedo.putImageData(images.albedo, 0, 0);
  contexts.roughness.putImageData(images.roughness, 0, 0);
  contexts.height.putImageData(images.height, 0, 0);
  contexts.normal.putImageData(images.normal, 0, 0);
  contexts.ao.putImageData(images.ao, 0, 0);
  return {
    albedo: createMapTexture(canvases.albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createMapTexture(canvases.roughness, THREE.NoColorSpace, spec, options),
    height: createMapTexture(canvases.height, THREE.NoColorSpace, spec, options),
    normal: createMapTexture(canvases.normal, THREE.NoColorSpace, spec, options),
    ao: createMapTexture(canvases.ao, THREE.NoColorSpace, spec, options),
    source: 'procedural',
  };
}

function createSculptMaterial(id        , spec                    , options                        )                             {
  const textures = makeReferenceTextureSet(spec, options) ?? makeProceduralTextureSet(id, spec, options);
  const material = new THREE.MeshPhysicalMaterial({
    color: textures ? 0xffffff : new THREE.Color(typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F'),
    roughness: textures ? 1 : clamp01(readLayerNumber(spec.roughness, ['base'], 0.76)),
    metalness: clamp01(readLayerNumber(spec.metalness, ['base'], 0.0)),
    clearcoat: clamp01(readLayerNumber(spec.clearcoat, ['base', 'amount'], 0)),
    clearcoatRoughness: clamp01(readLayerNumber(spec.clearcoatRoughness, ['base'], 0.25)),
    transmission: clamp01(readLayerNumber(spec.transmission, ['base', 'amount'], 0)),
    ior: Math.max(1, readLayerNumber(spec.ior, ['base', 'value'], 1.5)),
    thickness: Math.max(0, readLayerNumber(spec.thickness, ['base', 'amount'], 0)),
    attenuationDistance: Math.max(0.001, readLayerNumber(spec.attenuationDistance, ['base', 'value'], Infinity)),
    attenuationColor: new THREE.Color(typeof spec.attenuationColor === 'string' ? spec.attenuationColor : '#ffffff'),
    sheen: clamp01(readLayerNumber(spec.sheen, ['base', 'amount'], 0)),
    sheenColor: new THREE.Color(typeof spec.sheenColor === 'string' ? spec.sheenColor : '#ffffff'),
    sheenRoughness: clamp01(readLayerNumber(spec.sheenRoughness, ['base'], 1.0)),
    iridescence: clamp01(readLayerNumber(spec.iridescence, ['base', 'amount'], 0)),
    iridescenceIOR: Math.max(1, readLayerNumber(spec.iridescenceIOR, ['base', 'value'], 1.3)),
    anisotropy: clamp01(readLayerNumber(spec.anisotropy, ['base', 'amount'], 0)),
    anisotropyRotation: readLayerNumber(spec.anisotropy, ['rotation'], 0),
    specularIntensity: clamp01(readLayerNumber(spec.specularIntensity, ['base'], 1.0)),
    specularColor: new THREE.Color(typeof spec.specularColor === 'string' ? spec.specularColor : '#ffffff'),
    emissive: new THREE.Color(typeof spec.emissive === 'string' ? spec.emissive : '#000000'),
    emissiveIntensity: Math.max(0, readLayerNumber(spec.emissiveIntensity, ['base'], 1.0)),
    opacity: clamp01(readLayerNumber(spec.opacity, ['base'], 1)),
    transparent: readLayerNumber(spec.transmission, ['base', 'amount'], 0) > 0 || readLayerNumber(spec.opacity, ['base'], 1) < 1,
    alphaTest: Math.max(0, readLayerNumber(spec.alpha, ['cutoff', 'alphaTest'], 0)),
    wireframe: options.wireframe ?? false,
    side: spec.doubleSided === true ? THREE.DoubleSide : THREE.FrontSide,
  });
  if (textures) {
    material.map = textures.albedo;
    material.roughnessMap = textures.roughness;
    material.normalMap = textures.normal;
    material.normalScale.setScalar(Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35)));
    material.aoMap = textures.ao;
    material.aoMap.channel = 0;
    material.aoMapIntensity = readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35);
    const bumpScale = Math.max(0, readLayerNumber(spec.bump, ['amplitude', 'strength'], 0));
    if (bumpScale > 0) {
      material.bumpMap = textures.height;
      material.bumpScale = bumpScale;
    }
    const displacementScale = Math.max(0, readLayerNumber(spec.displacement, ['amplitude', 'strength'], 0));
    if (displacementScale > 0) {
      material.displacementMap = textures.height;
      material.displacementScale = displacementScale;
      material.displacementBias = -displacementScale * 0.5;
    }
  }
  material.envMapIntensity = readLayerNumber(spec, ['envMapIntensity'], 0.8);
  material.userData.sculptMaterial = spec;
  material.userData.proceduralMapsIndependent = true;
  material.userData.pbrTextureSource = textures?.source ?? 'flat-fallback';
  material.userData.referencePbr = spec.referencePbr ?? null;
  material.needsUpdate = true;
  return material;
}

                           
                       
                          
                               
                 
                     
                    
  

function readVector3(value         , fallback                          )                {
  if (Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')) {
    return new THREE.Vector3(value[0], value[1], value[2]);
  }
  return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
}

function readNumber(value         , fallback        )         {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function makeAttachmentEndpoint(attachment         )                            {
  if (!attachment || typeof attachment !== 'object') return null;
  const record = attachment                           ;
  const start = readVector3(record.localStart, [0, 0, 0]);
  const end = readVector3(record.localEnd, [0, 1, 0]);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (length <= 0.0001) return null;
  const direction = delta.clone().normalize();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  const baseRadius = Math.max(0.005, readNumber(record.baseRadius, 0.06));
  const endRadius = Math.max(0.003, readNumber(record.endRadius, baseRadius * 0.55));
  return {
    start,
    midpoint: delta.multiplyScalar(0.5),
    quaternion,
    length,
    baseRadius,
    endRadius,
  };
}

// Generated from ObjectSculptSpec target: Espresso Machine
// Sculpt build pass: blockout
// This factory is intentionally pass-gated. Finish browser screenshot review before unlocking deeper passes.
export function createEspressoMachineModel(options                         = {})              {
  const root = new THREE.Group();
  root.name = "Espresso Machine";
  root.userData.reconstructionEvidence = {"itemFamily": null, "subtype": null, "componentAdapter": null, "route": null, "exactnessTier": null, "referenceCamera": {"solved": false, "fovDegrees": 40, "aspect": 1, "orientation": {"yaw": 0, "pitch": 0, "roll": 0}, "positionHint": [0, 0, 3], "note": "For likeness work, solve the reference camera (forge/stage1_intake/solve_camera_pose.py) so the review render aligns with the photo and the reference can be projected. Confirm by overlay review."}, "approximationNotes": []};

  const materialMap                                 = {};
  materialMap["brushedSteel"] = createSculptMaterial(
    "brushedSteel",
    {"id": "brushedSteel", "name": "Brushed 304 stainless", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "o-grain-flank", "target": "bodyShell.flanks", "channel": "anisotropyRotation", "value": 0, "note": "grain runs horizontally on the flanks"}, {"id": "o-grain-deck", "target": "topDeck", "channel": "anisotropyRotation", "value": 1.5708, "note": "grain runs front-to-back on the deck; the change of direction between adjacent panels is a real process tell"}, {"id": "o-grain-fascia", "target": "fascia", "channel": "anisotropyRotation", "value": 0, "note": "grain runs across the fascia"}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#9EA1A4", "color": "#9EA1A4", "albedo": {"dominant": "#8F847E", "secondary": ["#786F6D", "#817C7B", "#55595D"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_albedo.png", "url": "brushedsteel_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "pbr": {"metalness": 1, "roughness": 0.34, "anisotropy": 0.65, "anisotropyRotation": 0, "envMapIntensity": 1.05}, "evidenceRef": "core.pbr-anisotropy", "roughness": {"base": 0.68, "variation": 0.05, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_roughness.png", "url": "brushedsteel_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 1, "anisotropy": 0.65, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\brushedSteel.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.866, "estimatedFidelity": 0.866, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_albedo.png", "url": "brushedsteel_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_roughness.png", "url": "brushedsteel_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_height.png", "url": "brushedsteel_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_normal.png", "url": "brushedsteel_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_ao.png", "url": "brushedsteel_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 200, "sourceHeight": 190, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 200, "height": 190}, "mask": {"backgroundColor": "#DADADA", "backgroundNoise": 58.017, "transparentPixelFraction": 0, "foregroundCoverage": 0.1659}, "mapStats": {"valueRange": 0.3069, "heightP90Gradient": 0.03197, "roughnessBase": 0.68, "roughnessVariation": 0.05, "normalStrength": 0.194, "blurRadius": 21}, "palette": ["#8F847E", "#786F6D", "#817C7B", "#55595D", "#35373A"]}, "warnings": []}, "colorVariation": {"palette": ["#8F847E", "#786F6D", "#817C7B", "#55595D", "#35373A"], "pattern": "reference-derived pixel palette", "amplitude": 0.129, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.194, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_normal.png", "url": "brushedsteel_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_height.png", "url": "brushedsteel_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.014, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_height.png", "url": "brushedsteel_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\brushedSteel\\brushedsteel_ao.png", "url": "brushedsteel_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.387, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.284, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.132, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["polishedSteel"] = createSculptMaterial(
    "polishedSteel",
    {"id": "polishedSteel", "name": "Polished / turned stainless", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "o-cap-crown", "target": "rotaryCaps.crown", "channel": "roughness", "value": 0.1, "note": "turned crown is smoother than the knurl band"}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#BEC1C5", "color": "#BEC1C5", "pbr": {"metalness": 1, "roughness": 0.13, "anisotropy": 0.25, "envMapIntensity": 1.3}, "roughness": {"base": 0.689, "variation": 0.101, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_roughness.png", "url": "polishedsteel_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 1, "anisotropy": 0.25, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\polishedSteel.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.909, "estimatedFidelity": 0.909, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_albedo.png", "url": "polishedsteel_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_roughness.png", "url": "polishedsteel_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_height.png", "url": "polishedsteel_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_normal.png", "url": "polishedsteel_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_ao.png", "url": "polishedsteel_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 130, "sourceHeight": 110, "mapSize": 1024, "cropBBoxPixels": {"x": 5, "y": 0, "width": 125, "height": 100}, "mask": {"backgroundColor": "#C8C9C9", "backgroundNoise": 8.775, "transparentPixelFraction": 0, "foregroundCoverage": 0.4105}, "mapStats": {"valueRange": 0.6303, "heightP90Gradient": 0.05209, "roughnessBase": 0.689, "roughnessVariation": 0.101, "normalStrength": 0.217, "blurRadius": 21}, "palette": ["#909196", "#F3F3F3", "#7B7C7F", "#ACACAE", "#5C5C5E"]}, "warnings": []}, "albedo": {"dominant": "#909196", "secondary": ["#F3F3F3", "#7B7C7F", "#ACACAE"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_albedo.png", "url": "polishedsteel_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#909196", "#F3F3F3", "#7B7C7F", "#ACACAE", "#5C5C5E"], "pattern": "reference-derived pixel palette", "amplitude": 0.265, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.217, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_normal.png", "url": "polishedsteel_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_height.png", "url": "polishedsteel_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.023, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_height.png", "url": "polishedsteel_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\polishedSteel\\polishedsteel_ao.png", "url": "polishedsteel_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.501, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["chrome"] = createSculptMaterial(
    "chrome",
    {"id": "chrome", "name": "Mirror chrome", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#E9EBEE", "color": "#E9EBEE", "pbr": {"metalness": 1, "roughness": 0.055, "envMapIntensity": 1.45}, "roughness": {"base": 0.691, "variation": 0.079, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_roughness.png", "url": "chrome_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 1, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\chrome.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.794, "estimatedFidelity": 0.794, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_albedo.png", "url": "chrome_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_roughness.png", "url": "chrome_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_height.png", "url": "chrome_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_normal.png", "url": "chrome_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_ao.png", "url": "chrome_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 150, "sourceHeight": 110, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 150, "height": 110}, "mask": {"backgroundColor": "#73767B", "backgroundNoise": 99.348, "transparentPixelFraction": 0, "foregroundCoverage": 1}, "mapStats": {"valueRange": 0.8129, "heightP90Gradient": 0.0412, "roughnessBase": 0.691, "roughnessVariation": 0.079, "normalStrength": 0.205, "blurRadius": 21}, "palette": ["#C9C9CA", "#2E2D2E", "#9C9D9E", "#E8E8E8", "#656363"]}, "warnings": ["foreground mask is tiny; material extraction is likely unreliable", "image is not clearly isolated from background; using most pixels as material evidence", "object/background separation is weak"]}, "albedo": {"dominant": "#C9C9CA", "secondary": ["#2E2D2E", "#9C9D9E", "#E8E8E8"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_albedo.png", "url": "chrome_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#C9C9CA", "#2E2D2E", "#9C9D9E", "#E8E8E8", "#656363"], "pattern": "reference-derived pixel palette", "amplitude": 0.341, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.205, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_normal.png", "url": "chrome_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_height.png", "url": "chrome_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.019, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_height.png", "url": "chrome_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\chrome\\chrome_ao.png", "url": "chrome_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.52, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.323, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["glossBlack"] = createSculptMaterial(
    "glossBlack",
    {"id": "glossBlack", "name": "Gloss ABS", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "o-soffit", "target": "brow.soffit", "channel": "roughness", "value": 0.42, "note": "the soffit is a B-side moulding, textured and never polished"}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#111214", "color": "#111214", "pbr": {"metalness": 0, "roughness": 0.28, "clearcoat": 0.8, "clearcoatRoughness": 0.12, "specularIntensity": 1, "envMapIntensity": 1}, "roughness": {"base": 0.686, "variation": 0.063, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_roughness.png", "url": "glossblack_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 0, "clearcoat": 0.8, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\glossBlack.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.794, "estimatedFidelity": 0.794, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_albedo.png", "url": "glossblack_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_roughness.png", "url": "glossblack_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_height.png", "url": "glossblack_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_normal.png", "url": "glossblack_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_ao.png", "url": "glossblack_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 200, "sourceHeight": 120, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 200, "height": 120}, "mask": {"backgroundColor": "#D1D2D3", "backgroundNoise": 153.078, "transparentPixelFraction": 0, "foregroundCoverage": 1}, "mapStats": {"valueRange": 0.8445, "heightP90Gradient": 0.03877, "roughnessBase": 0.686, "roughnessVariation": 0.063, "normalStrength": 0.202, "blurRadius": 21}, "palette": ["#1F2022", "#EAEAEA", "#C2C3C3", "#383B3D", "#6F7377"]}, "warnings": ["foreground mask is tiny; material extraction is likely unreliable", "image is not clearly isolated from background; using most pixels as material evidence", "object/background separation is weak"]}, "albedo": {"dominant": "#1F2022", "secondary": ["#EAEAEA", "#C2C3C3", "#383B3D"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_albedo.png", "url": "glossblack_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#1F2022", "#EAEAEA", "#C2C3C3", "#383B3D", "#6F7377"], "pattern": "reference-derived pixel palette", "amplitude": 0.35, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.202, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_normal.png", "url": "glossblack_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_height.png", "url": "glossblack_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.017, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_height.png", "url": "glossblack_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glossBlack\\glossblack_ao.png", "url": "glossblack_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.52, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.313, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["matteGrey"] = createSculptMaterial(
    "matteGrey",
    {"id": "matteGrey", "name": "Matte grey ABS", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#3A3B3E", "color": "#3A3B3E", "pbr": {"metalness": 0, "roughness": 0.62, "clearcoat": 0.1, "envMapIntensity": 0.7}, "roughness": {"base": 0.689, "variation": 0.05, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_roughness.png", "url": "mattegrey_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 0, "clearcoat": 0.1, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\matteGrey.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.829, "estimatedFidelity": 0.829, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_albedo.png", "url": "mattegrey_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_roughness.png", "url": "mattegrey_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_height.png", "url": "mattegrey_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_normal.png", "url": "mattegrey_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_ao.png", "url": "mattegrey_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 400, "sourceHeight": 50, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 397, "height": 50}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0, "transparentPixelFraction": 0, "foregroundCoverage": 0.9314}, "mapStats": {"valueRange": 0.5132, "heightP90Gradient": 0.02353, "roughnessBase": 0.689, "roughnessVariation": 0.05, "normalStrength": 0.184, "blurRadius": 21}, "palette": ["#737578", "#3C3C40", "#545659", "#201F21", "#A1A1A1"]}, "warnings": ["image is not clearly isolated from background; using most pixels as material evidence", "object/background separation is weak"]}, "albedo": {"dominant": "#737578", "secondary": ["#3C3C40", "#545659", "#201F21"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_albedo.png", "url": "mattegrey_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#737578", "#3C3C40", "#545659", "#201F21", "#A1A1A1"], "pattern": "reference-derived pixel palette", "amplitude": 0.216, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.184, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_normal.png", "url": "mattegrey_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_height.png", "url": "mattegrey_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.011, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_height.png", "url": "mattegrey_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\matteGrey\\mattegrey_ao.png", "url": "mattegrey_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.46, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.249, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.111, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["smokedPoly"] = createSculptMaterial(
    "smokedPoly",
    {"id": "smokedPoly", "name": "Smoked polycarbonate", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "o-tank-thick", "target": "waterTank", "channel": "thickness", "value": 9, "note": "a 5 mm hopper wall and a 100 mm tank cannot share a thickness; absorption must match geometry thickness (studio lesson, Kilbride)"}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#1B1C1F", "color": "#1B1C1F", "pbr": {"metalness": 0, "roughness": 0.14, "transmission": 0.72, "ior": 1.585, "thickness": 3, "envMapIntensity": 1.1}, "roughness": {"base": 0.687, "variation": 0.122, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_roughness.png", "url": "smokedpoly_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 0, "transmission": 0.72, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\smokedPoly.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.831, "estimatedFidelity": 0.831, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_albedo.png", "url": "smokedpoly_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_roughness.png", "url": "smokedpoly_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_height.png", "url": "smokedpoly_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_normal.png", "url": "smokedpoly_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_ao.png", "url": "smokedpoly_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 340, "sourceHeight": 130, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 4, "width": 340, "height": 126}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 240.204, "transparentPixelFraction": 0, "foregroundCoverage": 0.2226}, "mapStats": {"valueRange": 0.1562, "heightP90Gradient": 0.06095, "roughnessBase": 0.687, "roughnessVariation": 0.122, "normalStrength": 0.228, "blurRadius": 21}, "palette": ["#3B302E", "#1C1617", "#302626", "#271E1E", "#493B36"]}, "warnings": ["low value range weakens height/roughness inference"]}, "albedo": {"dominant": "#3B302E", "secondary": ["#1C1617", "#302626", "#271E1E"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_albedo.png", "url": "smokedpoly_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#3B302E", "#1C1617", "#302626", "#271E1E", "#493B36"], "pattern": "reference-derived pixel palette", "amplitude": 0.08, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.228, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_normal.png", "url": "smokedpoly_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_height.png", "url": "smokedpoly_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.027, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_height.png", "url": "smokedpoly_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\smokedPoly\\smokedpoly_ao.png", "url": "smokedpoly_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.335, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["dialFace"] = createSculptMaterial(
    "dialFace",
    {"id": "dialFace", "name": "Printed dial", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "o-red-arc", "target": "pressureGauge.dial.arc", "channel": "baseColor", "value": "#C0392B", "note": "overpressure arc"}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#E8E6E0", "color": "#E8E6E0", "pbr": {"metalness": 0, "roughness": 0.68, "envMapIntensity": 0.4}, "roughness": {"base": 0.68, "variation": 0.05, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_roughness.png", "url": "dialface_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 0, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\dialFace.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.893, "estimatedFidelity": 0.893, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_albedo.png", "url": "dialface_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_roughness.png", "url": "dialface_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_height.png", "url": "dialface_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_normal.png", "url": "dialface_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_ao.png", "url": "dialface_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 105, "sourceHeight": 100, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 105, "height": 100}, "mask": {"backgroundColor": "#C5C5C6", "backgroundNoise": 41.049, "transparentPixelFraction": 0, "foregroundCoverage": 0.1863}, "mapStats": {"valueRange": 0.8938, "heightP90Gradient": 0.01725, "roughnessBase": 0.68, "roughnessVariation": 0.05, "normalStrength": 0.176, "blurRadius": 21}, "palette": ["#908084", "#232223", "#707173", "#4C4C4D", "#FFFFFF"]}, "warnings": []}, "albedo": {"dominant": "#908084", "secondary": ["#232223", "#707173", "#4C4C4D"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_albedo.png", "url": "dialface_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#908084", "#232223", "#707173", "#4C4C4D", "#FFFFFF"], "pattern": "reference-derived pixel palette", "amplitude": 0.35, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.176, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_normal.png", "url": "dialface_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_height.png", "url": "dialface_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.01, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_height.png", "url": "dialface_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\dialFace\\dialface_ao.png", "url": "dialface_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.52, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.222, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.096, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["bean"] = createSculptMaterial(
    "bean",
    {"id": "bean", "name": "Roasted coffee bean", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#2A1508", "color": "#2A1508", "pbr": {"metalness": 0, "roughness": 0.46, "sheen": 0.35, "envMapIntensity": 0.5}, "roughness": {"base": 0.702, "variation": 0.133, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_roughness.png", "url": "bean_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 0, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\bean.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.831, "estimatedFidelity": 0.831, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_albedo.png", "url": "bean_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_roughness.png", "url": "bean_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_height.png", "url": "bean_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_normal.png", "url": "bean_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_ao.png", "url": "bean_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 220, "sourceHeight": 90, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 220, "height": 90}, "mask": {"backgroundColor": "#787779", "backgroundNoise": 150.775, "transparentPixelFraction": 0, "foregroundCoverage": 0.3216}, "mapStats": {"valueRange": 0.1442, "heightP90Gradient": 0.06471, "roughnessBase": 0.702, "roughnessVariation": 0.133, "normalStrength": 0.232, "blurRadius": 21}, "palette": ["#2E2424", "#3A2E2D", "#251D1D", "#1B1516", "#473733"]}, "warnings": ["low value range weakens height/roughness inference"]}, "albedo": {"dominant": "#2E2424", "secondary": ["#3A2E2D", "#251D1D", "#1B1516"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_albedo.png", "url": "bean_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#2E2424", "#3A2E2D", "#251D1D", "#1B1516", "#473733"], "pattern": "reference-derived pixel palette", "amplitude": 0.08, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.232, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_normal.png", "url": "bean_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_height.png", "url": "bean_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.029, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_height.png", "url": "bean_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\bean\\bean_ao.png", "url": "bean_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.33, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["espresso"] = createSculptMaterial(
    "espresso",
    {"id": "espresso", "name": "Espresso liquid", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "o-crema", "target": "cup.crema", "channel": "baseColor", "value": "#A8642B", "note": "crema is far lighter than the liquid under it and is the tell that the shot is real"}, {"id": "o-stream", "target": "pourStream", "channel": "thickness", "value": 1.6, "note": "a 3 mm stream and a 40 mm cup cannot share an absorption thickness"}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#2A1206", "color": "#2A1206", "pbr": {"metalness": 0, "roughness": 0.22, "transmission": 0.3, "ior": 1.34, "thickness": 12}, "roughness": {"base": 0.694, "variation": 0.069, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_roughness.png", "url": "espresso_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 0, "transmission": 0.3, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\espresso.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.909, "estimatedFidelity": 0.909, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_albedo.png", "url": "espresso_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_roughness.png", "url": "espresso_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_height.png", "url": "espresso_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_normal.png", "url": "espresso_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_ao.png", "url": "espresso_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 130, "sourceHeight": 90, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 130, "height": 90}, "mask": {"backgroundColor": "#C3C3C5", "backgroundNoise": 69.296, "transparentPixelFraction": 0, "foregroundCoverage": 0.7701}, "mapStats": {"valueRange": 0.5487, "heightP90Gradient": 0.03546, "roughnessBase": 0.694, "roughnessVariation": 0.069, "normalStrength": 0.198, "blurRadius": 21}, "palette": ["#3A1916", "#754C3D", "#552F24", "#B99B8C", "#9A7160"]}, "warnings": []}, "albedo": {"dominant": "#3A1916", "secondary": ["#754C3D", "#552F24", "#B99B8C"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_albedo.png", "url": "espresso_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#3A1916", "#754C3D", "#552F24", "#B99B8C", "#9A7160"], "pattern": "reference-derived pixel palette", "amplitude": 0.23, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.198, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_normal.png", "url": "espresso_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_height.png", "url": "espresso_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_height.png", "url": "espresso_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\espresso\\espresso_ao.png", "url": "espresso_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.472, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.299, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );
  materialMap["glassCup"] = createSculptMaterial(
    "glassCup",
    {"id": "glassCup", "name": "Double-wall glass", "type": "physical", "shaderModel": "MeshPhysicalMaterial", "localOverrides": [{"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2, 2], "anisotropy": 8, "texelDensityIntent": "stable across panels of very different size"}, "baseColor": "#EDF1F4", "color": "#EDF1F4", "pbr": {"metalness": 0, "roughness": 0.03, "transmission": 0.95, "ior": 1.52, "thickness": 2.4, "envMapIntensity": 1.2}, "roughness": {"base": 0.688, "variation": 0.076, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_roughness.png", "url": "glasscup_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": 0, "transmission": 0.95, "referencePbr": {"version": "1.0", "sourceImage": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\crops\\glassCup.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.903, "estimatedFidelity": 0.903, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_albedo.png", "url": "glasscup_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_roughness.png", "url": "glasscup_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_height.png", "url": "glasscup_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_normal.png", "url": "glasscup_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_ao.png", "url": "glasscup_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 140, "sourceHeight": 110, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 140, "height": 110}, "mask": {"backgroundColor": "#E3E3E2", "backgroundNoise": 19.698, "transparentPixelFraction": 0, "foregroundCoverage": 0.4182}, "mapStats": {"valueRange": 0.4562, "heightP90Gradient": 0.04135, "roughnessBase": 0.688, "roughnessVariation": 0.076, "normalStrength": 0.205, "blurRadius": 21}, "palette": ["#B8B9BA", "#C2C3C4", "#8C7A72", "#704E40", "#ADA9A8"]}, "warnings": []}, "albedo": {"dominant": "#B8B9BA", "secondary": ["#C2C3C4", "#8C7A72", "#704E40"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_albedo.png", "url": "glasscup_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#B8B9BA", "#C2C3C4", "#8C7A72", "#704E40", "#ADA9A8"], "pattern": "reference-derived pixel palette", "amplitude": 0.192, "heightCorrelation": 0.42}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.205, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_normal.png", "url": "glasscup_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_height.png", "url": "glasscup_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.019, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_height.png", "url": "glasscup_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "C:\\Users\\thoma\\OneDrive\\Desktop\\Vivid Vault Studios\\3D-Games\\Threejs\\Espresso Machine\\.img2threejs\\pbr\\glassCup\\glasscup_ao.png", "url": "glasscup_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2, "amplitude": 0.44, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14, "amplitude": 0.324, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "shaderNotes": ["Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."]},
    options
  );

  const nodes                                 = { root };
  const meshes                             = {};
  const sockets                                 = {};
  const colliders                          = {};
  const destructionGroups                                   = {};

  const attachment_root_0 = null;
  const endpoint_root_0 = makeAttachmentEndpoint(attachment_root_0);
  const node_root_0 = new THREE.Group();
  node_root_0.name = "Espresso machine__pivot";
  if (endpoint_root_0) {
    node_root_0.position.copy(endpoint_root_0.start);
    node_root_0.rotation.set(0, 0, 0);
    node_root_0.scale.set(1, 1, 1);
  } else {
    node_root_0.position.set(0.0, 0.0, 0.0);
    node_root_0.rotation.set(0.0, 0.0, 0.0);
    node_root_0.scale.set(1.0, 1.0, 1.0);
  }
  node_root_0.userData.sculptComponent = {"level": "macro", "role": "root", "importance": 1, "confidence": 0.95, "primitive": "box", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": null, "localFeatures": [], "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.95}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "root", "name": "Espresso machine", "topologyRationale": "Nine separable assemblies, not one continuous surface. Assembled-solid is the observed structure.", "parent": null, "dimensions": {"width": 310, "height": 400, "depth": 330, "units": "mm", "confidence": 0.9}, "primitiveDetail": "group", "topologyClassObserved": "assembled-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(158, 161, 164, 1.0)", "secondaryAlbedo": "rgba(183, 186, 189, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.9, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_root_0.userData.actionProfile = {"animationRole": "root", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.95}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}};
  (nodes["root"] ?? root).add(node_root_0);
  nodes["root"] = node_root_0;
  const mesh_root_0Geometry = endpoint_root_0
    ? new THREE.CylinderGeometry(endpoint_root_0.endRadius, endpoint_root_0.baseRadius, endpoint_root_0.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  const mesh_root_0 = new THREE.Mesh(
    mesh_root_0Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_root_0.name = "Espresso machine";
  if (endpoint_root_0) {
    mesh_root_0.position.copy(endpoint_root_0.midpoint);
    mesh_root_0.quaternion.copy(endpoint_root_0.quaternion);
  }
  mesh_root_0.castShadow = options.castShadow ?? true;
  mesh_root_0.receiveShadow = options.receiveShadow ?? true;
  mesh_root_0.userData.sculptComponent = {"level": "macro", "role": "root", "importance": 1, "confidence": 0.95, "primitive": "box", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": null, "localFeatures": [], "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.95}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "root", "name": "Espresso machine", "topologyRationale": "Nine separable assemblies, not one continuous surface. Assembled-solid is the observed structure.", "parent": null, "dimensions": {"width": 310, "height": 400, "depth": 330, "units": "mm", "confidence": 0.9}, "primitiveDetail": "group", "topologyClassObserved": "assembled-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(158, 161, 164, 1.0)", "secondaryAlbedo": "rgba(183, 186, 189, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.9, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_root_0.add(mesh_root_0);
  meshes["root"] = mesh_root_0;
  colliders["root"] = {};

  const attachment_bodyShell_1 = {"parentSocket": "ground", "contactType": "butt", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_bodyShell_1 = makeAttachmentEndpoint(attachment_bodyShell_1);
  const node_bodyShell_1 = new THREE.Group();
  node_bodyShell_1.name = "Body shell__pivot";
  if (endpoint_bodyShell_1) {
    node_bodyShell_1.position.copy(endpoint_bodyShell_1.start);
    node_bodyShell_1.rotation.set(0, 0, 0);
    node_bodyShell_1.scale.set(1, 1, 1);
  } else {
    node_bodyShell_1.position.set(0.0, 0.0, 0.0);
    node_bodyShell_1.rotation.set(0.0, 0.0, 0.0);
    node_bodyShell_1.scale.set(1.0, 1.0, 1.0);
  }
  node_bodyShell_1.userData.sculptComponent = {"level": "macro", "role": "primary-mass", "importance": 1, "confidence": 0.9, "primitive": "extrude", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "ground", "contactType": "butt", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-chamfer-plan", "name": "Chamfered plan", "desc": "Front corners cut at 45 deg over 34 mm. This is what makes the fascia read as faceted rather than curved.", "evidence": "front-elevation"}, {"id": "f-front-recess", "name": "Front recess", "desc": "Scoop from y 64 to y 192, back wall at z +26. Full width between the flanks. The cup stands in it.", "evidence": "near-side-elevation"}, {"id": "f-brow", "name": "Cantilevered brow", "desc": "Front face y 210 to 246 at z +112, soffit rolling back under from z +88 to +30.", "evidence": "three-quarter-pour"}, {"id": "f-flank-grain", "name": "Flank brush grain", "desc": "Horizontal linear brush on the flanks, front-to-back on the deck.", "evidence": "near-side-elevation"}], "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "bodyShell", "name": "Body shell", "topologyRationale": "The identity of this object is a STEPPED C in side elevation: a full-depth rear mass, a top deck that cantilevers forward as a brow, and a deep recess scooped out of the front. Authored as one closed side-profile polyline swept along a chamfered plan, so the C is a real outline and not a box with parts stuck on it. Picking a box here is the single biggest reconstruction risk for this object.", "parent": "root", "dimensions": {"width": 310, "height": 330, "depth": 330, "units": "mm", "confidence": 0.85}, "primitiveDetail": "lofted-profile", "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(158, 161, 164, 1.0)", "secondaryAlbedo": "rgba(124, 127, 131, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.92, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_bodyShell_1.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}};
  (nodes["root"] ?? root).add(node_bodyShell_1);
  nodes["bodyShell"] = node_bodyShell_1;
  const mesh_bodyShell_1Geometry = endpoint_bodyShell_1
    ? new THREE.CylinderGeometry(endpoint_bodyShell_1.endRadius, endpoint_bodyShell_1.baseRadius, endpoint_bodyShell_1.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  const mesh_bodyShell_1 = new THREE.Mesh(
    mesh_bodyShell_1Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_bodyShell_1.name = "Body shell";
  if (endpoint_bodyShell_1) {
    mesh_bodyShell_1.position.copy(endpoint_bodyShell_1.midpoint);
    mesh_bodyShell_1.quaternion.copy(endpoint_bodyShell_1.quaternion);
  }
  mesh_bodyShell_1.castShadow = options.castShadow ?? true;
  mesh_bodyShell_1.receiveShadow = options.receiveShadow ?? true;
  mesh_bodyShell_1.userData.sculptComponent = {"level": "macro", "role": "primary-mass", "importance": 1, "confidence": 0.9, "primitive": "extrude", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "ground", "contactType": "butt", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-chamfer-plan", "name": "Chamfered plan", "desc": "Front corners cut at 45 deg over 34 mm. This is what makes the fascia read as faceted rather than curved.", "evidence": "front-elevation"}, {"id": "f-front-recess", "name": "Front recess", "desc": "Scoop from y 64 to y 192, back wall at z +26. Full width between the flanks. The cup stands in it.", "evidence": "near-side-elevation"}, {"id": "f-brow", "name": "Cantilevered brow", "desc": "Front face y 210 to 246 at z +112, soffit rolling back under from z +88 to +30.", "evidence": "three-quarter-pour"}, {"id": "f-flank-grain", "name": "Flank brush grain", "desc": "Horizontal linear brush on the flanks, front-to-back on the deck.", "evidence": "near-side-elevation"}], "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "bodyShell", "name": "Body shell", "topologyRationale": "The identity of this object is a STEPPED C in side elevation: a full-depth rear mass, a top deck that cantilevers forward as a brow, and a deep recess scooped out of the front. Authored as one closed side-profile polyline swept along a chamfered plan, so the C is a real outline and not a box with parts stuck on it. Picking a box here is the single biggest reconstruction risk for this object.", "parent": "root", "dimensions": {"width": 310, "height": 330, "depth": 330, "units": "mm", "confidence": 0.85}, "primitiveDetail": "lofted-profile", "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(158, 161, 164, 1.0)", "secondaryAlbedo": "rgba(124, 127, 131, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.92, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_bodyShell_1.add(mesh_bodyShell_1);
  meshes["bodyShell"] = mesh_bodyShell_1;
  colliders["bodyShell"] = {};

  const attachment_basePlinth_2 = {"parentSocket": "underside", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_basePlinth_2 = makeAttachmentEndpoint(attachment_basePlinth_2);
  const node_basePlinth_2 = new THREE.Group();
  node_basePlinth_2.name = "Base plinth__pivot";
  if (endpoint_basePlinth_2) {
    node_basePlinth_2.position.copy(endpoint_basePlinth_2.start);
    node_basePlinth_2.rotation.set(0, 0, 0);
    node_basePlinth_2.scale.set(1, 1, 1);
  } else {
    node_basePlinth_2.position.set(0.0, 31.0, 0.0);
    node_basePlinth_2.rotation.set(0.0, 0.0, 0.0);
    node_basePlinth_2.scale.set(1.0, 1.0, 1.0);
  }
  node_basePlinth_2.userData.sculptComponent = {"level": "meso", "role": "base", "importance": 0.6, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "underside", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-tray-pocket", "name": "Tray pocket", "desc": "Pocket in the plinth top from z +34 forward, 44 mm deep, that the drip tray drops into.", "evidence": "front-elevation"}], "transform": {"position": [0, 31, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "basePlinth", "name": "Base plinth", "topologyRationale": "Flat-faced stepped block with a chamfered plan; a prism is the observed form.", "parent": "bodyShell", "dimensions": {"width": 310, "height": 62, "depth": 330, "units": "mm", "confidence": 0.8}, "primitiveDetail": "chamfered-prism", "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(150, 153, 156, 1.0)", "secondaryAlbedo": "rgba(118, 121, 125, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.85, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_basePlinth_2.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}};
  (nodes["bodyShell"] ?? root).add(node_basePlinth_2);
  nodes["basePlinth"] = node_basePlinth_2;
  const mesh_basePlinth_2Geometry = endpoint_basePlinth_2
    ? new THREE.CylinderGeometry(endpoint_basePlinth_2.endRadius, endpoint_basePlinth_2.baseRadius, endpoint_basePlinth_2.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  const mesh_basePlinth_2 = new THREE.Mesh(
    mesh_basePlinth_2Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_basePlinth_2.name = "Base plinth";
  if (endpoint_basePlinth_2) {
    mesh_basePlinth_2.position.copy(endpoint_basePlinth_2.midpoint);
    mesh_basePlinth_2.quaternion.copy(endpoint_basePlinth_2.quaternion);
  }
  mesh_basePlinth_2.castShadow = options.castShadow ?? true;
  mesh_basePlinth_2.receiveShadow = options.receiveShadow ?? true;
  mesh_basePlinth_2.userData.sculptComponent = {"level": "meso", "role": "base", "importance": 0.6, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "underside", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-tray-pocket", "name": "Tray pocket", "desc": "Pocket in the plinth top from z +34 forward, 44 mm deep, that the drip tray drops into.", "evidence": "front-elevation"}], "transform": {"position": [0, 31, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "basePlinth", "name": "Base plinth", "topologyRationale": "Flat-faced stepped block with a chamfered plan; a prism is the observed form.", "parent": "bodyShell", "dimensions": {"width": 310, "height": 62, "depth": 330, "units": "mm", "confidence": 0.8}, "primitiveDetail": "chamfered-prism", "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(150, 153, 156, 1.0)", "secondaryAlbedo": "rgba(118, 121, 125, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.85, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_basePlinth_2.add(mesh_basePlinth_2);
  meshes["basePlinth"] = mesh_basePlinth_2;
  colliders["basePlinth"] = {};

  const attachment_topDeck_3 = {"parentSocket": "top", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_topDeck_3 = makeAttachmentEndpoint(attachment_topDeck_3);
  const node_topDeck_3 = new THREE.Group();
  node_topDeck_3.name = "Cup-warming deck__pivot";
  if (endpoint_topDeck_3) {
    node_topDeck_3.position.copy(endpoint_topDeck_3.start);
    node_topDeck_3.rotation.set(0, 0, 0);
    node_topDeck_3.scale.set(1, 1, 1);
  } else {
    node_topDeck_3.position.set(0.0, 324.0, -52.0);
    node_topDeck_3.rotation.set(0.0, 0.0, 0.0);
    node_topDeck_3.scale.set(1.0, 1.0, 1.0);
  }
  node_topDeck_3.userData.sculptComponent = {"level": "meso", "role": "deck", "importance": 0.8, "confidence": 0.9, "primitive": "extrude", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "top", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-rib-field", "name": "Rib field", "desc": "22 half-round longitudinal ribs, 2.6 mm proud, running front to back.", "evidence": "near-side-elevation", "repetitionRef": "r-deck-ribs"}], "transform": {"position": [0, 324, -52], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "topDeck", "name": "Cup-warming deck", "topologyRationale": "Planar deck carrying a linear rib field. Flat plate plus repetition system, not a curved surface.", "parent": "bodyShell", "dimensions": {"width": 292, "height": 12, "depth": 196, "units": "mm", "confidence": 0.8}, "primitiveDetail": "ribbed-plate", "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(163, 166, 169, 1.0)", "secondaryAlbedo": "rgba(128, 131, 135, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.9, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_topDeck_3.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}};
  (nodes["bodyShell"] ?? root).add(node_topDeck_3);
  nodes["topDeck"] = node_topDeck_3;
  const mesh_topDeck_3Geometry = endpoint_topDeck_3
    ? new THREE.CylinderGeometry(endpoint_topDeck_3.endRadius, endpoint_topDeck_3.baseRadius, endpoint_topDeck_3.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  const mesh_topDeck_3 = new THREE.Mesh(
    mesh_topDeck_3Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_topDeck_3.name = "Cup-warming deck";
  if (endpoint_topDeck_3) {
    mesh_topDeck_3.position.copy(endpoint_topDeck_3.midpoint);
    mesh_topDeck_3.quaternion.copy(endpoint_topDeck_3.quaternion);
  }
  mesh_topDeck_3.castShadow = options.castShadow ?? true;
  mesh_topDeck_3.receiveShadow = options.receiveShadow ?? true;
  mesh_topDeck_3.userData.sculptComponent = {"level": "meso", "role": "deck", "importance": 0.8, "confidence": 0.9, "primitive": "extrude", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "top", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-rib-field", "name": "Rib field", "desc": "22 half-round longitudinal ribs, 2.6 mm proud, running front to back.", "evidence": "near-side-elevation", "repetitionRef": "r-deck-ribs"}], "transform": {"position": [0, 324, -52], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "topDeck", "name": "Cup-warming deck", "topologyRationale": "Planar deck carrying a linear rib field. Flat plate plus repetition system, not a curved surface.", "parent": "bodyShell", "dimensions": {"width": 292, "height": 12, "depth": 196, "units": "mm", "confidence": 0.8}, "primitiveDetail": "ribbed-plate", "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(163, 166, 169, 1.0)", "secondaryAlbedo": "rgba(128, 131, 135, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.9, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_topDeck_3.add(mesh_topDeck_3);
  meshes["topDeck"] = mesh_topDeck_3;
  colliders["topDeck"] = {};

  const attachment_fascia_4 = {"parentSocket": "front-upper", "contactType": "embed", "embedDepth": 6, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_fascia_4 = makeAttachmentEndpoint(attachment_fascia_4);
  const node_fascia_4 = new THREE.Group();
  node_fascia_4.name = "Control fascia__pivot";
  if (endpoint_fascia_4) {
    node_fascia_4.position.copy(endpoint_fascia_4.start);
    node_fascia_4.rotation.set(0, 0, 0);
    node_fascia_4.scale.set(1, 1, 1);
  } else {
    node_fascia_4.position.set(0.0, 288.0, 88.0);
    node_fascia_4.rotation.set(0.0, 0.0, 0.0);
    node_fascia_4.scale.set(1.0, 1.0, 1.0);
  }
  node_fascia_4.userData.sculptComponent = {"level": "macro", "role": "control-surface", "importance": 1, "confidence": 0.85, "primitive": "curve-sweep", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "front-upper", "contactType": "embed", "embedDepth": 6, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-double-curve", "name": "Double curvature", "desc": "Back-tilt 18 deg; centre bow +9 mm forward of the chord across 300 mm; both ends roll off into the chamfer returns.", "evidence": "three-quarter-pour", "confidence": 0.75}, {"id": "f-scallop", "name": "Scalloped lower edge", "desc": "Lower edge dips 11 mm at the centre and lifts over each chamfer. A real edge curve.", "evidence": "front-elevation"}, {"id": "f-indicators", "name": "Indicator lenses", "desc": "Four 5 mm lenses at x -72, -46, +42, +68, y 262.", "evidence": "front-elevation"}], "transform": {"position": [0, 288, 88], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "fascia", "name": "Control fascia", "topologyRationale": "DOUBLY CURVED, and this must not be flattened. It tilts back ~18 deg about x AND bows forward at the centre across its width, rolling off at both chamfer returns. A flat plate with a rim treatment is the known failure mode for this class of surface (studio lesson 2026-08-04) and would read as wrong even when every control on it is correctly placed.", "parent": "bodyShell", "dimensions": {"width": 300, "height": 74, "depth": 46, "units": "mm", "confidence": 0.75}, "primitiveDetail": "doubly-curved-panel", "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(166, 169, 172, 1.0)", "secondaryAlbedo": "rgba(131, 134, 138, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.9, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_fascia_4.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}};
  (nodes["bodyShell"] ?? root).add(node_fascia_4);
  nodes["fascia"] = node_fascia_4;
  const mesh_fascia_4Geometry = endpoint_fascia_4
    ? new THREE.CylinderGeometry(endpoint_fascia_4.endRadius, endpoint_fascia_4.baseRadius, endpoint_fascia_4.length, 32, 12)
    : buildCurveSweepGeometry({"spine": [[-0.5, -0.4, 0.0], [-0.1, 0.1, 0.0], [0.3, 0.2, 0.0], [0.6, -0.1, 0.0]], "crossSection": {"points": [[-0.04, -0.02], [0.04, -0.02], [0.04, 0.02], [-0.04, 0.02]]}, "closed": false});
  const mesh_fascia_4 = new THREE.Mesh(
    mesh_fascia_4Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_fascia_4.name = "Control fascia";
  if (endpoint_fascia_4) {
    mesh_fascia_4.position.copy(endpoint_fascia_4.midpoint);
    mesh_fascia_4.quaternion.copy(endpoint_fascia_4.quaternion);
  }
  mesh_fascia_4.castShadow = options.castShadow ?? true;
  mesh_fascia_4.receiveShadow = options.receiveShadow ?? true;
  mesh_fascia_4.userData.sculptComponent = {"level": "macro", "role": "control-surface", "importance": 1, "confidence": 0.85, "primitive": "curve-sweep", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "front-upper", "contactType": "embed", "embedDepth": 6, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-double-curve", "name": "Double curvature", "desc": "Back-tilt 18 deg; centre bow +9 mm forward of the chord across 300 mm; both ends roll off into the chamfer returns.", "evidence": "three-quarter-pour", "confidence": 0.75}, {"id": "f-scallop", "name": "Scalloped lower edge", "desc": "Lower edge dips 11 mm at the centre and lifts over each chamfer. A real edge curve.", "evidence": "front-elevation"}, {"id": "f-indicators", "name": "Indicator lenses", "desc": "Four 5 mm lenses at x -72, -46, +42, +68, y 262.", "evidence": "front-elevation"}], "transform": {"position": [0, 288, 88], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "fascia", "name": "Control fascia", "topologyRationale": "DOUBLY CURVED, and this must not be flattened. It tilts back ~18 deg about x AND bows forward at the centre across its width, rolling off at both chamfer returns. A flat plate with a rim treatment is the known failure mode for this class of surface (studio lesson 2026-08-04) and would read as wrong even when every control on it is correctly placed.", "parent": "bodyShell", "dimensions": {"width": 300, "height": 74, "depth": 46, "units": "mm", "confidence": 0.75}, "primitiveDetail": "doubly-curved-panel", "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(166, 169, 172, 1.0)", "secondaryAlbedo": "rgba(131, 134, 138, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.9, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_fascia_4.add(mesh_fascia_4);
  meshes["fascia"] = mesh_fascia_4;
  colliders["fascia"] = {};

  const attachment_brow_5 = {"parentSocket": "front-upper", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_brow_5 = makeAttachmentEndpoint(attachment_brow_5);
  const node_brow_5 = new THREE.Group();
  node_brow_5.name = "Brow and soffit__pivot";
  if (endpoint_brow_5) {
    node_brow_5.position.copy(endpoint_brow_5.start);
    node_brow_5.rotation.set(0, 0, 0);
    node_brow_5.scale.set(1, 1, 1);
  } else {
    node_brow_5.position.set(0.0, 228.0, 74.0);
    node_brow_5.rotation.set(0.0, 0.0, 0.0);
    node_brow_5.scale.set(1.0, 1.0, 1.0);
  }
  node_brow_5.userData.sculptComponent = {"level": "meso", "role": "structure", "importance": 0.8, "confidence": 0.85, "primitive": "extrude", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "front-upper", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-soffit-black", "name": "Black soffit", "desc": "Gloss-black moulded soffit inset under the steel brow, carrying the cradle and the group head boss.", "evidence": "three-quarter-pour"}], "transform": {"position": [0, 228, 74], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "brow", "name": "Brow and soffit", "topologyRationale": "Continuous with the body shell surface; authored as part of the same swept profile so the roll-under is one surface, not a lid dropped on.", "parent": "bodyShell", "dimensions": {"width": 300, "height": 50, "depth": 86, "units": "mm", "confidence": 0.8}, "primitiveDetail": "lofted-profile", "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(154, 157, 160, 1.0)", "secondaryAlbedo": "rgba(17, 18, 20, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.85, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_brow_5.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}};
  (nodes["bodyShell"] ?? root).add(node_brow_5);
  nodes["brow"] = node_brow_5;
  const mesh_brow_5Geometry = endpoint_brow_5
    ? new THREE.CylinderGeometry(endpoint_brow_5.endRadius, endpoint_brow_5.baseRadius, endpoint_brow_5.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  const mesh_brow_5 = new THREE.Mesh(
    mesh_brow_5Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_brow_5.name = "Brow and soffit";
  if (endpoint_brow_5) {
    mesh_brow_5.position.copy(endpoint_brow_5.midpoint);
    mesh_brow_5.quaternion.copy(endpoint_brow_5.quaternion);
  }
  mesh_brow_5.castShadow = options.castShadow ?? true;
  mesh_brow_5.receiveShadow = options.receiveShadow ?? true;
  mesh_brow_5.userData.sculptComponent = {"level": "meso", "role": "structure", "importance": 0.8, "confidence": 0.85, "primitive": "extrude", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "front-upper", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-soffit-black", "name": "Black soffit", "desc": "Gloss-black moulded soffit inset under the steel brow, carrying the cradle and the group head boss.", "evidence": "three-quarter-pour"}], "transform": {"position": [0, 228, 74], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "brow", "name": "Brow and soffit", "topologyRationale": "Continuous with the body shell surface; authored as part of the same swept profile so the roll-under is one surface, not a lid dropped on.", "parent": "bodyShell", "dimensions": {"width": 300, "height": 50, "depth": 86, "units": "mm", "confidence": 0.8}, "primitiveDetail": "lofted-profile", "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(154, 157, 160, 1.0)", "secondaryAlbedo": "rgba(17, 18, 20, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.85, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_brow_5.add(mesh_brow_5);
  meshes["brow"] = mesh_brow_5;
  colliders["brow"] = {};

  const attachment_groupHead_6 = {"parentSocket": "soffit", "contactType": "socket", "embedDepth": 12, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_groupHead_6 = makeAttachmentEndpoint(attachment_groupHead_6);
  const node_groupHead_6 = new THREE.Group();
  node_groupHead_6.name = "Group head__pivot";
  if (endpoint_groupHead_6) {
    node_groupHead_6.position.copy(endpoint_groupHead_6.start);
    node_groupHead_6.rotation.set(0, 0, 0);
    node_groupHead_6.scale.set(1, 1, 1);
  } else {
    node_groupHead_6.position.set(38.0, -26.0, -16.0);
    node_groupHead_6.rotation.set(0.0, 0.0, 0.0);
    node_groupHead_6.scale.set(1.0, 1.0, 1.0);
  }
  node_groupHead_6.userData.sculptComponent = {"level": "macro", "role": "mechanism", "importance": 1, "confidence": 0.9, "primitive": "lathe", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "soffit", "contactType": "socket", "embedDepth": 12, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-collar-ramps", "name": "Bayonet ramps", "desc": "Two ramps 180 deg apart inside the collar, rising 3.2 mm over 33 deg of rotation. The portafilter draws UP as it locks.", "evidence": "side-front-alt"}, {"id": "f-shower", "name": "Shower screen", "desc": "Perforated disc recessed 9 mm inside the collar, 54 mm across.", "evidence": "side-front-alt", "confidence": 0.6}, {"id": "f-gasket", "name": "Group gasket", "desc": "Black elastomer ring the portafilter rim seals against.", "evidence": "inference", "confidence": 0.5}], "transform": {"position": [38, -26, -16], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "groupHead", "name": "Group head", "topologyRationale": "Revolved boss and collar. The collar carries the bayonet ramps the portafilter lugs ride under.", "parent": "brow", "dimensions": {"width": 78, "height": 54, "depth": 78, "units": "mm", "confidence": 0.85}, "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(233, 235, 238, 1.0)", "secondaryAlbedo": "rgba(17, 18, 20, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.88, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_groupHead_6.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}};
  (nodes["brow"] ?? root).add(node_groupHead_6);
  nodes["groupHead"] = node_groupHead_6;
  const mesh_groupHead_6Geometry = endpoint_groupHead_6
    ? new THREE.CylinderGeometry(endpoint_groupHead_6.endRadius, endpoint_groupHead_6.baseRadius, endpoint_groupHead_6.length, 32, 12)
    : buildLatheGeometry({"points": [[0.3, -0.5], [0.15, 0.0], [0.3, 0.5]], "segments": 24});
  const mesh_groupHead_6 = new THREE.Mesh(
    mesh_groupHead_6Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_groupHead_6.name = "Group head";
  if (endpoint_groupHead_6) {
    mesh_groupHead_6.position.copy(endpoint_groupHead_6.midpoint);
    mesh_groupHead_6.quaternion.copy(endpoint_groupHead_6.quaternion);
  }
  mesh_groupHead_6.castShadow = options.castShadow ?? true;
  mesh_groupHead_6.receiveShadow = options.receiveShadow ?? true;
  mesh_groupHead_6.userData.sculptComponent = {"level": "macro", "role": "mechanism", "importance": 1, "confidence": 0.9, "primitive": "lathe", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "soffit", "contactType": "socket", "embedDepth": 12, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-collar-ramps", "name": "Bayonet ramps", "desc": "Two ramps 180 deg apart inside the collar, rising 3.2 mm over 33 deg of rotation. The portafilter draws UP as it locks.", "evidence": "side-front-alt"}, {"id": "f-shower", "name": "Shower screen", "desc": "Perforated disc recessed 9 mm inside the collar, 54 mm across.", "evidence": "side-front-alt", "confidence": 0.6}, {"id": "f-gasket", "name": "Group gasket", "desc": "Black elastomer ring the portafilter rim seals against.", "evidence": "inference", "confidence": 0.5}], "transform": {"position": [38, -26, -16], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "groupHead", "name": "Group head", "topologyRationale": "Revolved boss and collar. The collar carries the bayonet ramps the portafilter lugs ride under.", "parent": "brow", "dimensions": {"width": 78, "height": 54, "depth": 78, "units": "mm", "confidence": 0.85}, "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(233, 235, 238, 1.0)", "secondaryAlbedo": "rgba(17, 18, 20, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.88, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_groupHead_6.add(mesh_groupHead_6);
  meshes["groupHead"] = mesh_groupHead_6;
  colliders["groupHead"] = {};

  const attachment_grinderTower_7 = {"parentSocket": "deck-face", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_grinderTower_7 = makeAttachmentEndpoint(attachment_grinderTower_7);
  const node_grinderTower_7 = new THREE.Group();
  node_grinderTower_7.name = "Grinder tower__pivot";
  if (endpoint_grinderTower_7) {
    node_grinderTower_7.position.copy(endpoint_grinderTower_7.start);
    node_grinderTower_7.rotation.set(0, 0, 0);
    node_grinderTower_7.scale.set(1, 1, 1);
  } else {
    node_grinderTower_7.position.set(-62.0, 6.0, 26.0);
    node_grinderTower_7.rotation.set(0.0, 0.0, 0.0);
    node_grinderTower_7.scale.set(1.0, 1.0, 1.0);
  }
  node_grinderTower_7.userData.sculptComponent = {"level": "macro", "role": "assembly", "importance": 0.85, "confidence": 0.85, "primitive": "lathe", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "deck-face", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [], "transform": {"position": [-62, 6, 26], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "grinderTower", "name": "Grinder tower", "topologyRationale": "Revolved burr housing and collar standing on the deck, offset forward-left rather than centred.", "parent": "topDeck", "dimensions": {"width": 96, "height": 30, "depth": 96, "units": "mm", "confidence": 0.8}, "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(170, 173, 176, 1.0)", "secondaryAlbedo": "rgba(134, 137, 141, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.85, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_grinderTower_7.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}};
  (nodes["topDeck"] ?? root).add(node_grinderTower_7);
  nodes["grinderTower"] = node_grinderTower_7;
  const mesh_grinderTower_7Geometry = endpoint_grinderTower_7
    ? new THREE.CylinderGeometry(endpoint_grinderTower_7.endRadius, endpoint_grinderTower_7.baseRadius, endpoint_grinderTower_7.length, 32, 12)
    : buildLatheGeometry({"points": [[0.3, -0.5], [0.15, 0.0], [0.3, 0.5]], "segments": 24});
  const mesh_grinderTower_7 = new THREE.Mesh(
    mesh_grinderTower_7Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_grinderTower_7.name = "Grinder tower";
  if (endpoint_grinderTower_7) {
    mesh_grinderTower_7.position.copy(endpoint_grinderTower_7.midpoint);
    mesh_grinderTower_7.quaternion.copy(endpoint_grinderTower_7.quaternion);
  }
  mesh_grinderTower_7.castShadow = options.castShadow ?? true;
  mesh_grinderTower_7.receiveShadow = options.receiveShadow ?? true;
  mesh_grinderTower_7.userData.sculptComponent = {"level": "macro", "role": "assembly", "importance": 0.85, "confidence": 0.85, "primitive": "lathe", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "deck-face", "contactType": "flush-with", "embedDepth": 0, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [], "transform": {"position": [-62, 6, 26], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "static", "distance": 0, "axis": [0, 1, 0]}}, "id": "grinderTower", "name": "Grinder tower", "topologyRationale": "Revolved burr housing and collar standing on the deck, offset forward-left rather than centred.", "parent": "topDeck", "dimensions": {"width": 96, "height": 30, "depth": 96, "units": "mm", "confidence": 0.8}, "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(170, 173, 176, 1.0)", "secondaryAlbedo": "rgba(134, 137, 141, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.85, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_grinderTower_7.add(mesh_grinderTower_7);
  meshes["grinderTower"] = mesh_grinderTower_7;
  colliders["grinderTower"] = {};

  const attachment_beanHopper_8 = {"parentSocket": "collar", "contactType": "socket", "embedDepth": 8, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "bayonet seat, lifts straight up once twisted free"};
  const endpoint_beanHopper_8 = makeAttachmentEndpoint(attachment_beanHopper_8);
  const node_beanHopper_8 = new THREE.Group();
  node_beanHopper_8.name = "Bean hopper__pivot";
  if (endpoint_beanHopper_8) {
    node_beanHopper_8.position.copy(endpoint_beanHopper_8.start);
    node_beanHopper_8.rotation.set(0, 0, 0);
    node_beanHopper_8.scale.set(1, 1, 1);
  } else {
    node_beanHopper_8.position.set(0.0, 46.0, 0.0);
    node_beanHopper_8.rotation.set(0.0, 0.0, 0.0);
    node_beanHopper_8.scale.set(1.0, 1.0, 1.0);
  }
  node_beanHopper_8.userData.sculptComponent = {"level": "macro", "role": "removable", "importance": 0.9, "confidence": 0.85, "primitive": "lathe", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "collar", "contactType": "socket", "embedDepth": 8, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "bayonet seat, lifts straight up once twisted free"}, "localFeatures": [{"id": "f-bean-mass", "name": "Bean mass", "desc": "Instanced beans filling the lower two thirds, seen through the smoked wall.", "evidence": "three-quarter-pour", "repetitionRef": "r-beans"}], "transform": {"position": [0, 46, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, -31, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transport": {"kind": "lift-off", "distance": 120, "axis": [0, 1, 0]}}, "id": "beanHopper", "name": "Bean hopper", "topologyRationale": "Revolved smoked-polycarbonate bell: a bulged cone, not a straight frustum. Its profile is what makes the bean mass read through it.", "parent": "grinderTower", "dimensions": {"width": 112, "height": 62, "depth": 112, "units": "mm", "confidence": 0.8}, "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(27, 28, 31, 1.0)", "secondaryAlbedo": "rgba(42, 21, 8, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.8, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_beanHopper_8.userData.actionProfile = {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, -31, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transport": {"kind": "lift-off", "distance": 120, "axis": [0, 1, 0]}};
  (nodes["grinderTower"] ?? root).add(node_beanHopper_8);
  nodes["beanHopper"] = node_beanHopper_8;
  const mesh_beanHopper_8Geometry = endpoint_beanHopper_8
    ? new THREE.CylinderGeometry(endpoint_beanHopper_8.endRadius, endpoint_beanHopper_8.baseRadius, endpoint_beanHopper_8.length, 32, 12)
    : buildLatheGeometry({"points": [[0.3, -0.5], [0.15, 0.0], [0.3, 0.5]], "segments": 24});
  const mesh_beanHopper_8 = new THREE.Mesh(
    mesh_beanHopper_8Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_beanHopper_8.name = "Bean hopper";
  if (endpoint_beanHopper_8) {
    mesh_beanHopper_8.position.copy(endpoint_beanHopper_8.midpoint);
    mesh_beanHopper_8.quaternion.copy(endpoint_beanHopper_8.quaternion);
  }
  mesh_beanHopper_8.castShadow = options.castShadow ?? true;
  mesh_beanHopper_8.receiveShadow = options.receiveShadow ?? true;
  mesh_beanHopper_8.userData.sculptComponent = {"level": "macro", "role": "removable", "importance": 0.9, "confidence": 0.85, "primitive": "lathe", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "collar", "contactType": "socket", "embedDepth": 8, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "bayonet seat, lifts straight up once twisted free"}, "localFeatures": [{"id": "f-bean-mass", "name": "Bean mass", "desc": "Instanced beans filling the lower two thirds, seen through the smoked wall.", "evidence": "three-quarter-pour", "repetitionRef": "r-beans"}], "transform": {"position": [0, 46, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, -31, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transport": {"kind": "lift-off", "distance": 120, "axis": [0, 1, 0]}}, "id": "beanHopper", "name": "Bean hopper", "topologyRationale": "Revolved smoked-polycarbonate bell: a bulged cone, not a straight frustum. Its profile is what makes the bean mass read through it.", "parent": "grinderTower", "dimensions": {"width": 112, "height": 62, "depth": 112, "units": "mm", "confidence": 0.8}, "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(27, 28, 31, 1.0)", "secondaryAlbedo": "rgba(42, 21, 8, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.8, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_beanHopper_8.add(mesh_beanHopper_8);
  meshes["beanHopper"] = mesh_beanHopper_8;
  colliders["beanHopper"] = {};

  const attachment_portafilter_9 = {"parentSocket": "collar", "contactType": "socket", "embedDepth": 14, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "TWO-PHASE: enters axially, then rotates 33 deg so the lugs ride under the collar ramps and draw it up 3.2 mm. A snap state would be wrong."};
  const endpoint_portafilter_9 = makeAttachmentEndpoint(attachment_portafilter_9);
  const node_portafilter_9 = new THREE.Group();
  node_portafilter_9.name = "Portafilter__pivot";
  if (endpoint_portafilter_9) {
    node_portafilter_9.position.copy(endpoint_portafilter_9.start);
    node_portafilter_9.rotation.set(0, 0, 0);
    node_portafilter_9.scale.set(1, 1, 1);
  } else {
    node_portafilter_9.position.set(38.0, 176.0, 22.0);
    node_portafilter_9.rotation.set(0.0, 0.0, 0.0);
    node_portafilter_9.scale.set(1.0, 1.0, 1.0);
  }
  node_portafilter_9.userData.sculptComponent = {"level": "macro", "role": "removable-mechanism", "importance": 1, "confidence": 0.95, "primitive": "lathe", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "collar", "contactType": "socket", "embedDepth": 14, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "TWO-PHASE: enters axially, then rotates 33 deg so the lugs ride under the collar ramps and draw it up 3.2 mm. A snap state would be wrong."}, "localFeatures": [{"id": "f-lugs", "name": "Locking lugs", "desc": "Two lugs on the rim 180 deg apart, 26 mm wide, 6 mm tall.", "evidence": "portafilter-flatlay"}, {"id": "f-spouts", "name": "Twin spouts", "desc": "Two tapered spouts under the basket at x +-11, splayed 7 deg apart, outlets at y -46 relative to the rim.", "evidence": "portafilter-flatlay"}, {"id": "f-basket", "name": "Filter basket", "desc": "Perforated basket dropped into the bowl, with a ground-coffee puck surface.", "evidence": "side-front-alt"}, {"id": "f-handle", "name": "Handle", "desc": "Gloss black, waisted, 128 mm long on a polished ferrule.", "evidence": "portafilter-flatlay"}], "transform": {"position": [38, 176, 22], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "bayonet", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.9}, "transport": {"kind": "insert-then-twist", "distance": 14, "axis": [0, 1, 0], "rotationDeg": 33}}, "id": "portafilter", "name": "Portafilter", "topologyRationale": "Revolved chrome bowl plus two lugs, twin spouts and a moulded handle. The lugs break radial symmetry, so it is assembled rather than a single revolve.", "parent": "root", "dimensions": {"width": 178, "height": 96, "depth": 148, "units": "mm", "confidence": 0.9}, "topologyClassObserved": "assembled-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(233, 235, 238, 1.0)", "secondaryAlbedo": "rgba(17, 18, 20, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.93, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_portafilter_9.userData.actionProfile = {"animationRole": "bayonet", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.9}, "transport": {"kind": "insert-then-twist", "distance": 14, "axis": [0, 1, 0], "rotationDeg": 33}};
  (nodes["root"] ?? root).add(node_portafilter_9);
  nodes["portafilter"] = node_portafilter_9;
  const mesh_portafilter_9Geometry = endpoint_portafilter_9
    ? new THREE.CylinderGeometry(endpoint_portafilter_9.endRadius, endpoint_portafilter_9.baseRadius, endpoint_portafilter_9.length, 32, 12)
    : buildLatheGeometry({"points": [[0.3, -0.5], [0.15, 0.0], [0.3, 0.5]], "segments": 24});
  const mesh_portafilter_9 = new THREE.Mesh(
    mesh_portafilter_9Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_portafilter_9.name = "Portafilter";
  if (endpoint_portafilter_9) {
    mesh_portafilter_9.position.copy(endpoint_portafilter_9.midpoint);
    mesh_portafilter_9.quaternion.copy(endpoint_portafilter_9.quaternion);
  }
  mesh_portafilter_9.castShadow = options.castShadow ?? true;
  mesh_portafilter_9.receiveShadow = options.receiveShadow ?? true;
  mesh_portafilter_9.userData.sculptComponent = {"level": "macro", "role": "removable-mechanism", "importance": 1, "confidence": 0.95, "primitive": "lathe", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "collar", "contactType": "socket", "embedDepth": 14, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "TWO-PHASE: enters axially, then rotates 33 deg so the lugs ride under the collar ramps and draw it up 3.2 mm. A snap state would be wrong."}, "localFeatures": [{"id": "f-lugs", "name": "Locking lugs", "desc": "Two lugs on the rim 180 deg apart, 26 mm wide, 6 mm tall.", "evidence": "portafilter-flatlay"}, {"id": "f-spouts", "name": "Twin spouts", "desc": "Two tapered spouts under the basket at x +-11, splayed 7 deg apart, outlets at y -46 relative to the rim.", "evidence": "portafilter-flatlay"}, {"id": "f-basket", "name": "Filter basket", "desc": "Perforated basket dropped into the bowl, with a ground-coffee puck surface.", "evidence": "side-front-alt"}, {"id": "f-handle", "name": "Handle", "desc": "Gloss black, waisted, 128 mm long on a polished ferrule.", "evidence": "portafilter-flatlay"}], "transform": {"position": [38, 176, 22], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "bayonet", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.9}, "transport": {"kind": "insert-then-twist", "distance": 14, "axis": [0, 1, 0], "rotationDeg": 33}}, "id": "portafilter", "name": "Portafilter", "topologyRationale": "Revolved chrome bowl plus two lugs, twin spouts and a moulded handle. The lugs break radial symmetry, so it is assembled rather than a single revolve.", "parent": "root", "dimensions": {"width": 178, "height": 96, "depth": 148, "units": "mm", "confidence": 0.9}, "topologyClassObserved": "assembled-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(233, 235, 238, 1.0)", "secondaryAlbedo": "rgba(17, 18, 20, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.93, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_portafilter_9.add(mesh_portafilter_9);
  meshes["portafilter"] = mesh_portafilter_9;
  colliders["portafilter"] = {};

  const attachment_steamWand_10 = {"parentSocket": "right-flank", "contactType": "socket", "embedDepth": 10, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "ball-in-socket, swivel about y and tilt about x"};
  const endpoint_steamWand_10 = makeAttachmentEndpoint(attachment_steamWand_10);
  const node_steamWand_10 = new THREE.Group();
  node_steamWand_10.name = "Steam wand__pivot";
  if (endpoint_steamWand_10) {
    node_steamWand_10.position.copy(endpoint_steamWand_10.start);
    node_steamWand_10.rotation.set(0, 0, 0);
    node_steamWand_10.scale.set(1, 1, 1);
  } else {
    node_steamWand_10.position.set(112.0, 214.0, 46.0);
    node_steamWand_10.rotation.set(0.0, 0.0, 0.0);
    node_steamWand_10.scale.set(1.0, 1.0, 1.0);
  }
  node_steamWand_10.userData.sculptComponent = {"level": "macro", "role": "articulated", "importance": 0.9, "confidence": 0.9, "primitive": "tube", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "right-flank", "contactType": "socket", "embedDepth": 10, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "ball-in-socket, swivel about y and tilt about x"}, "localFeatures": [{"id": "f-knuckle", "name": "Ball knuckle", "desc": "Gloss black 34 mm ball in a steel socket.", "evidence": "three-quarter-pour"}, {"id": "f-loop-grip", "name": "Loop grip", "desc": "Closed gloss-black ring 30 mm across on the upper arm, for a finger.", "evidence": "three-quarter-pour"}, {"id": "f-tip", "name": "Steam tip", "desc": "Tapered chrome tip with the steam holes at its end.", "evidence": "near-side-elevation"}], "transform": {"position": [112, 214, 46], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "swivel-2dof", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "rotate", "rotationDeg": 96, "axis": [0, 1, 0]}}, "id": "steamWand", "name": "Steam wand", "topologyRationale": "Curve-and-tube arm on a ball knuckle. Two degrees of freedom about the knuckle centre.", "parent": "bodyShell", "dimensions": {"width": 56, "height": 168, "depth": 78, "units": "mm", "confidence": 0.85}, "primitiveDetail": "swept-tube", "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(233, 235, 238, 1.0)", "secondaryAlbedo": "rgba(17, 18, 20, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.88, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_steamWand_10.userData.actionProfile = {"animationRole": "swivel-2dof", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "rotate", "rotationDeg": 96, "axis": [0, 1, 0]}};
  (nodes["bodyShell"] ?? root).add(node_steamWand_10);
  nodes["steamWand"] = node_steamWand_10;
  const mesh_steamWand_10Geometry = endpoint_steamWand_10
    ? new THREE.CylinderGeometry(endpoint_steamWand_10.endRadius, endpoint_steamWand_10.baseRadius, endpoint_steamWand_10.length, 32, 12)
    : buildTubeGeometry({"points": [[0.0, -0.5, 0.0], [0.0, 0.5, 0.0]], "radius": 0.05, "closed": false});
  const mesh_steamWand_10 = new THREE.Mesh(
    mesh_steamWand_10Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_steamWand_10.name = "Steam wand";
  if (endpoint_steamWand_10) {
    mesh_steamWand_10.position.copy(endpoint_steamWand_10.midpoint);
    mesh_steamWand_10.quaternion.copy(endpoint_steamWand_10.quaternion);
  }
  mesh_steamWand_10.castShadow = options.castShadow ?? true;
  mesh_steamWand_10.receiveShadow = options.receiveShadow ?? true;
  mesh_steamWand_10.userData.sculptComponent = {"level": "macro", "role": "articulated", "importance": 0.9, "confidence": 0.9, "primitive": "tube", "topologyClass": "continuous-sculpt", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "right-flank", "contactType": "socket", "embedDepth": 10, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactNote": "ball-in-socket, swivel about y and tilt about x"}, "localFeatures": [{"id": "f-knuckle", "name": "Ball knuckle", "desc": "Gloss black 34 mm ball in a steel socket.", "evidence": "three-quarter-pour"}, {"id": "f-loop-grip", "name": "Loop grip", "desc": "Closed gloss-black ring 30 mm across on the upper arm, for a finger.", "evidence": "three-quarter-pour"}, {"id": "f-tip", "name": "Steam tip", "desc": "Tapered chrome tip with the steam holes at its end.", "evidence": "near-side-elevation"}], "transform": {"position": [112, 214, 46], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "swivel-2dof", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transport": {"kind": "rotate", "rotationDeg": 96, "axis": [0, 1, 0]}}, "id": "steamWand", "name": "Steam wand", "topologyRationale": "Curve-and-tube arm on a ball knuckle. Two degrees of freedom about the knuckle centre.", "parent": "bodyShell", "dimensions": {"width": 56, "height": 168, "depth": 78, "units": "mm", "confidence": 0.85}, "primitiveDetail": "swept-tube", "topologyClassObserved": "continuous-surface", "colorMaterialRecipe": {"dominantAlbedo": "rgba(233, 235, 238, 1.0)", "secondaryAlbedo": "rgba(17, 18, 20, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.88, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_steamWand_10.add(mesh_steamWand_10);
  meshes["steamWand"] = mesh_steamWand_10;
  colliders["steamWand"] = {};

  const attachment_waterTank_11 = {"parentSocket": "rear-right", "contactType": "socket", "embedDepth": 20, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_waterTank_11 = makeAttachmentEndpoint(attachment_waterTank_11);
  const node_waterTank_11 = new THREE.Group();
  node_waterTank_11.name = "Water tank__pivot";
  if (endpoint_waterTank_11) {
    node_waterTank_11.position.copy(endpoint_waterTank_11.start);
    node_waterTank_11.rotation.set(0, 0, 0);
    node_waterTank_11.scale.set(1, 1, 1);
  } else {
    node_waterTank_11.position.set(96.0, 190.0, -108.0);
    node_waterTank_11.rotation.set(0.0, 0.0, 0.0);
    node_waterTank_11.scale.set(1.0, 1.0, 1.0);
  }
  node_waterTank_11.userData.sculptComponent = {"level": "macro", "role": "removable", "importance": 0.7, "confidence": 0.7, "primitive": "extrude", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "rear-right", "contactType": "socket", "embedDepth": 20, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-tank-handle", "name": "Tank handle", "desc": "Recessed grip in the top face.", "evidence": "near-side-elevation"}, {"id": "f-tank-level", "name": "Level marks", "desc": "MIN and MAX moulded ribs. No printed legend: excluded by the brief.", "evidence": "near-side-elevation"}], "transform": {"position": [96, 190, -108], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 0, -1], "confidence": 0.65}, "transport": {"kind": "slide-out", "distance": 150, "axis": [0, 0, -1]}}, "id": "waterTank", "name": "Water tank", "topologyRationale": "Smoked transmissive box with a chamfered plan matching the body. Its rear face is inference: no admitted reference shows the back of this machine.", "parent": "bodyShell", "dimensions": {"width": 112, "height": 216, "depth": 148, "units": "mm", "confidence": 0.65}, "primitiveDetail": "chamfered-prism", "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(27, 28, 31, 1.0)", "secondaryAlbedo": "rgba(96, 99, 104, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.65, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_waterTank_11.userData.actionProfile = {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 0, -1], "confidence": 0.65}, "transport": {"kind": "slide-out", "distance": 150, "axis": [0, 0, -1]}};
  (nodes["bodyShell"] ?? root).add(node_waterTank_11);
  nodes["waterTank"] = node_waterTank_11;
  const mesh_waterTank_11Geometry = endpoint_waterTank_11
    ? new THREE.CylinderGeometry(endpoint_waterTank_11.endRadius, endpoint_waterTank_11.baseRadius, endpoint_waterTank_11.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  const mesh_waterTank_11 = new THREE.Mesh(
    mesh_waterTank_11Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_waterTank_11.name = "Water tank";
  if (endpoint_waterTank_11) {
    mesh_waterTank_11.position.copy(endpoint_waterTank_11.midpoint);
    mesh_waterTank_11.quaternion.copy(endpoint_waterTank_11.quaternion);
  }
  mesh_waterTank_11.castShadow = options.castShadow ?? true;
  mesh_waterTank_11.receiveShadow = options.receiveShadow ?? true;
  mesh_waterTank_11.userData.sculptComponent = {"level": "macro", "role": "removable", "importance": 0.7, "confidence": 0.7, "primitive": "extrude", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "rear-right", "contactType": "socket", "embedDepth": 20, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-tank-handle", "name": "Tank handle", "desc": "Recessed grip in the top face.", "evidence": "near-side-elevation"}, {"id": "f-tank-level", "name": "Level marks", "desc": "MIN and MAX moulded ribs. No printed legend: excluded by the brief.", "evidence": "near-side-elevation"}], "transform": {"position": [96, 190, -108], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 0, -1], "confidence": 0.65}, "transport": {"kind": "slide-out", "distance": 150, "axis": [0, 0, -1]}}, "id": "waterTank", "name": "Water tank", "topologyRationale": "Smoked transmissive box with a chamfered plan matching the body. Its rear face is inference: no admitted reference shows the back of this machine.", "parent": "bodyShell", "dimensions": {"width": 112, "height": 216, "depth": 148, "units": "mm", "confidence": 0.65}, "primitiveDetail": "chamfered-prism", "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(27, 28, 31, 1.0)", "secondaryAlbedo": "rgba(96, 99, 104, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.65, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_waterTank_11.add(mesh_waterTank_11);
  meshes["waterTank"] = mesh_waterTank_11;
  colliders["waterTank"] = {};

  const attachment_dripTray_12 = {"parentSocket": "tray-pocket", "contactType": "socket", "embedDepth": 34, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]};
  const endpoint_dripTray_12 = makeAttachmentEndpoint(attachment_dripTray_12);
  const node_dripTray_12 = new THREE.Group();
  node_dripTray_12.name = "Drip tray__pivot";
  if (endpoint_dripTray_12) {
    node_dripTray_12.position.copy(endpoint_dripTray_12.start);
    node_dripTray_12.rotation.set(0, 0, 0);
    node_dripTray_12.scale.set(1, 1, 1);
  } else {
    node_dripTray_12.position.set(0.0, 40.0, 104.0);
    node_dripTray_12.rotation.set(0.0, 0.0, 0.0);
    node_dripTray_12.scale.set(1.0, 1.0, 1.0);
  }
  node_dripTray_12.userData.sculptComponent = {"level": "macro", "role": "removable", "importance": 0.8, "confidence": 0.85, "primitive": "extrude", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "tray-pocket", "contactType": "socket", "embedDepth": 34, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-tray-handle", "name": "Front lip", "desc": "Rolled front lip you hook to draw the tray.", "evidence": "front-elevation"}], "transform": {"position": [0, 40, 104], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 0, 1], "confidence": 0.75}, "transport": {"kind": "slide-out", "distance": 160, "axis": [0, 0, 1]}}, "id": "dripTray", "name": "Drip tray", "topologyRationale": "Shallow pan; its rear extent is occluded in every view and is taken from the plinth pocket it slides into.", "parent": "basePlinth", "dimensions": {"width": 286, "height": 44, "depth": 176, "units": "mm", "confidence": 0.75}, "primitiveDetail": "chamfered-prism", "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(150, 153, 156, 1.0)", "secondaryAlbedo": "rgba(118, 121, 125, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.85, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_dripTray_12.userData.actionProfile = {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 0, 1], "confidence": 0.75}, "transport": {"kind": "slide-out", "distance": 160, "axis": [0, 0, 1]}};
  (nodes["basePlinth"] ?? root).add(node_dripTray_12);
  nodes["dripTray"] = node_dripTray_12;
  const mesh_dripTray_12Geometry = endpoint_dripTray_12
    ? new THREE.CylinderGeometry(endpoint_dripTray_12.endRadius, endpoint_dripTray_12.baseRadius, endpoint_dripTray_12.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  const mesh_dripTray_12 = new THREE.Mesh(
    mesh_dripTray_12Geometry,
    materialMap["brushedSteel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_dripTray_12.name = "Drip tray";
  if (endpoint_dripTray_12) {
    mesh_dripTray_12.position.copy(endpoint_dripTray_12.midpoint);
    mesh_dripTray_12.quaternion.copy(endpoint_dripTray_12.quaternion);
  }
  mesh_dripTray_12.castShadow = options.castShadow ?? true;
  mesh_dripTray_12.receiveShadow = options.receiveShadow ?? true;
  mesh_dripTray_12.userData.sculptComponent = {"level": "macro", "role": "removable", "importance": 0.8, "confidence": 0.85, "primitive": "extrude", "topologyClass": "assembled-solid", "geometryDescriptor": {"topologyIntent": "procedural surface, no imported mesh", "edgeTreatment": {"type": "fillet", "bevelRadius": 1.2, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "attachment": {"parentSocket": "tray-pocket", "contactType": "socket", "embedDepth": 34, "overlap": 0, "gapTolerance": 0.4, "localStart": [0, 0, 0], "localEnd": [0, 0, 0]}, "localFeatures": [{"id": "f-tray-handle", "name": "Front lip", "desc": "Rolled front lip you hook to draw the tray.", "evidence": "front-elevation"}], "transform": {"position": [0, 40, 104], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "removable", "pivot": {"mode": "custom", "localPosition": [0, 0, 0], "axis": [0, 0, 1], "confidence": 0.75}, "transport": {"kind": "slide-out", "distance": 160, "axis": [0, 0, 1]}}, "id": "dripTray", "name": "Drip tray", "topologyRationale": "Shallow pan; its rear extent is occluded in every view and is taken from the plinth pocket it slides into.", "parent": "basePlinth", "dimensions": {"width": 286, "height": 44, "depth": 176, "units": "mm", "confidence": 0.75}, "primitiveDetail": "chamfered-prism", "topologyClassObserved": "hard-surface-solid", "colorMaterialRecipe": {"dominantAlbedo": "rgba(150, 153, 156, 1.0)", "secondaryAlbedo": "rgba(118, 121, 125, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.85, "evidenceRefs": ["front-three-quarter", "near-side-elevation"], "note": "Sampled off the admitted references with baked highlights discounted; panel value swings are carried by the gradient, not by the base albedo."}};
  node_dripTray_12.add(mesh_dripTray_12);
  meshes["dripTray"] = mesh_dripTray_12;
  colliders["dripTray"] = {};

  root.userData.sculptRuntime = { nodes, meshes, sockets, colliders, destructionGroups }                                 ;
  root.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."], "keyFillRatio": 3.6, "contactShadow": "REQUIRED and tight. Geometric contact is not perceptual contact: an object exactly on the floor still reads as hovering under a soft key with a wide penumbra and no occlusion term at the touch point. This is the open complaint carried from Vault 40 #08 and it is a lighting fix, not a placement fix.", "toneMapping": "ACESFilmic"};
  root.userData.actionReadiness = {
    note: 'Use root.userData.sculptRuntime.nodes for transforms, sockets for attachments, colliders for physics proxies, and destructionGroups for breakable sets.',
  };
  return root;
}

export function createEspressoMachineLookDevLights(
  mode                                      = 'neutral',
)              {
  const lights = new THREE.Group();
  lights.name = "Espresso Machine look-dev lights";
  const hemi = new THREE.HemisphereLight(
    mode === 'reference' ? 0xfff0d6 : 0xf2f4ff,
    0x363b42,
    mode === 'grazing' ? 0.28 : mode === 'reference' ? 0.72 : 0.85,
  );
  lights.add(hemi);
  const key = new THREE.DirectionalLight(
    mode === 'reference' ? 0xffcf8a : 0xfff4e8,
    mode === 'grazing' ? 4.2 : mode === 'reference' ? 2.6 : 2.15,
  );
  if (mode === 'grazing') key.position.set(7.5, 1.1, 4.0);
  else if (mode === 'reference') key.position.set(-4.5, 7.5, 5.0);
  else key.position.set(-4.0, 6.0, 5.5);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  key.shadow.bias = -0.00025;
  key.shadow.normalBias = 0.018;
  key.shadow.radius = 7;
  key.shadow.blurSamples = 24;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 30;
  key.shadow.camera.left = -2.6;
  key.shadow.camera.right = 2.6;
  key.shadow.camera.top = 2.6;
  key.shadow.camera.bottom = -2.6;
  key.shadow.camera.updateProjectionMatrix();
  lights.add(key);
  const fill = new THREE.DirectionalLight(0xa8c4ff, mode === 'grazing' ? 0.12 : 0.42);
  fill.position.set(4.0, 3.0, 3.5);
  lights.add(fill);
  const rim = new THREE.DirectionalLight(0xfff1c4, mode === 'grazing' ? 0.28 : 0.85);
  rim.position.set(0.5, 4.5, -6.0);
  lights.add(rim);
  lights.userData.reviewMode = mode;
  lights.userData.lightingFromPhoto = [{"id": "key", "role": "key", "kind": "area", "position": [-720, 960, 660], "target": [0, 160, 0], "colorK": 5400, "intensityRel": 1, "softness": 0.6, "evidence": "highlight runs down the left of every vertical panel and the caps catch a single broad specular on their upper-left"}, {"id": "fill", "role": "fill", "kind": "area", "position": [700, 460, 520], "target": [0, 160, 0], "colorK": 6500, "intensityRel": 0.28, "softness": 0.8, "evidence": "shadow side of the body never goes below value 90"}, {"id": "rimL", "role": "rim", "kind": "strip", "position": [-620, 470, -840], "target": [0, 200, 0], "colorK": 7000, "intensityRel": 0.55, "softness": 0.15, "evidence": "hard bright line down the left silhouette edge separating the body from the sweep"}, {"id": "rimR", "role": "rim", "kind": "strip", "position": [700, 460, -840], "target": [0, 200, 0], "colorK": 7000, "intensityRel": 0.45, "softness": 0.15, "evidence": "matching line down the right edge and along the wand tube"}, {"id": "floorPool", "role": "bounce", "kind": "spot", "position": [-140, 580, 540], "target": [0, 0, -80], "colorK": 6200, "intensityRel": 0.35, "softness": 0.9, "evidence": "the sweep under the machine is lighter than the sweep behind it"}, {"id": "env", "role": "environment", "kind": "ibl", "source": "procedural studio built from emissive panels and prefiltered through PMREM", "intensityRel": 1, "evidence": "polished caps and chrome reflect structured bright rectangles with dark gaps, not a gradient"}, {"id": "grade", "role": "grade", "kind": "render-settings", "toneMapping": "ACESFilmic", "exposure": 1.05, "outputColorSpace": "sRGB", "note": "ACES filmic tone mapping at exposure 1.05. Nothing in this build writes gl_FragColor: a custom ShaderMaterial silently bypasses tone mapping and would clip to white beside PBR parts that tone-map normally.", "evidence": "reference highlights on the polished caps roll off rather than clipping flat"}, {"id": "contact", "role": "contact-shadow", "kind": "shadow-behaviour", "penumbraNear": 0.4, "penumbraFar": 3, "groundShadow": true, "ambientOcclusion": "contact AO gradient over the first 18 mm above the floor", "note": "A tight contact shadow is REQUIRED, not optional. Geometric contact is not perceptual contact: the previous project sat both products on the floor by measurement, verified min.y = 0, and the client still read them as floating. The fix is a hard, dark, narrow shadow where the feet meet the sweep plus a small AO term, not a change of placement.", "evidence": "reference shows a dense dark contact line under the feet that opens into a soft pool within about 40 mm"}];
  lights.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."], "keyFillRatio": 3.6, "contactShadow": "REQUIRED and tight. Geometric contact is not perceptual contact: an object exactly on the floor still reads as hovering under a soft key with a wide penumbra and no occlusion term at the touch point. This is the open complaint carried from Vault 40 #08 and it is a lighting fix, not a placement fix.", "toneMapping": "ACESFilmic"};
  return lights;
}

// PBR materials (clearcoat/iridescence/transmission/anisotropy) need an environment
// map to visually behave as intended — call this once per renderer and assign the
// result to scene.environment before rendering. No external HDR asset required.
export function createEspressoMachineEnvironment(renderer                     )                {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  return texture;
}

// Plan 1.3 §3.2 — auto-framing by bounding box. The Divine Eye can only compare a
// render to the reference if the object is FRAMED consistently (an object framed
// differently scores as wrong even when its shape is right). This positions the camera
// deterministically from the object's bounding box so it fills the frame at a stable
// margin, and sets near/far to the object scale. Call after adding the model to the
// scene, and again on resize (after updating camera.aspect).
export function frameEspressoMachineCamera(
  camera                         ,
  object                ,
  options                                                                  = {},
)       {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const margin = options.margin ?? 1.15;
  const maxDim = Math.max(size.x, size.y, size.z) * margin;
  const fov = (camera.fov * Math.PI) / 180;
  // distance so the largest object dimension fits vertically in the frame
  const distance = (maxDim / 2) / Math.tan(fov / 2);
  const az = ((options.azimuthDeg ?? 0) * Math.PI) / 180;
  const el = ((options.elevationDeg ?? 0) * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el),
  );
  camera.position.copy(center).addScaledVector(dir, distance);
  camera.near = Math.max(0.01, distance - maxDim);
  camera.far = distance + maxDim * 2;
  camera.lookAt(center);
  camera.updateProjectionMatrix();
}

// Plan 1.3 §3.2c — PRESENTATION composer (DOF + bloom). CRITICAL (R-POSTFX): this is
// for the showcase/hero render ONLY. The Divine Eye's EVALUATION render MUST use a
// plain renderer with NO composer — bloom blows highlights and DOF blurs edges, which
// would corrupt the deterministic IoU/DCD/edge/blowout signals. Enable dof/bloom ONLY
// when the reference photo actually exhibits them (detect_reference_effects.py authorizes).
export function createEspressoMachinePresentationComposer(
  renderer                     ,
  scene             ,
  camera              ,
  options                                                                                                      = {},
)                 {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  if (options.dof) {
    composer.addPass(new BokehPass(scene, camera, {
      focus: options.dofFocus ?? 10.0,
      aperture: options.dofAperture ?? 0.0002,
      maxblur: 0.01,
    }));
  }
  if (options.bloom) {
    const size = new THREE.Vector2();
    renderer.getSize(size);
    composer.addPass(new UnrealBloomPass(size, options.bloomStrength ?? 0.4, 0.4, 0.85));
  }
  return composer;
}

export function configureEspressoMachineRenderer(renderer                     )       {
  // Load-bearing for view-dependent finishes (anodized / Doppler): without ACES + sRGB
  // the environment reflection reads flat/washed instead of a believable metal response.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}

export function createEspressoMachineInspectControls(
  camera              ,
  domElement             ,
)                {
  // View-dependent finishes only read correctly once the user orbits — their color
  // comes from the environment reflection, not albedo, so free rotation matters here.
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.minDistance = 1.0;
  controls.maxDistance = 8.0;
  controls.autoRotate = false;
  return controls;
}
