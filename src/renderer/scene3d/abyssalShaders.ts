import * as THREE from 'three';

export type CausticFloorMaterial = THREE.ShaderMaterial & {
  uniforms: {
    uTime: THREE.IUniform<number>;
    uSectorMix: THREE.IUniform<number>;
    uFogColor: THREE.IUniform<THREE.Color>;
    uFogDensity: THREE.IUniform<number>;
    uSubPos: THREE.IUniform<THREE.Vector3>;
    uScanStrength: THREE.IUniform<number>;
  };
};
export type VolumetricBeamMaterial = THREE.ShaderMaterial & {
  uniforms: {
    uColor: THREE.IUniform<THREE.Color>;
    uOpacity: THREE.IUniform<number>;
    uTime: THREE.IUniform<number>;
  };
};
export type ListeningGateMaterial = THREE.ShaderMaterial & {
  uniforms: {
    uTime: THREE.IUniform<number>;
    uSync: THREE.IUniform<number>;
    uUnlocked: THREE.IUniform<number>;
  };
};

export function createCausticFloorMaterial(): CausticFloorMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSectorMix: { value: 0 }, // 0 = Sector 1 twilight, 1 = Sector 2 shipwreck, 2 = Sector 3 volcanic
      uFogColor: { value: new THREE.Color(0x041d27) },
      uFogDensity: { value: 0.0038 },
      uSubPos: { value: new THREE.Vector3(0, 0, 0) },
      uScanStrength: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vFogDepth;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uSectorMix;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uSubPos;
      uniform float uScanStrength;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vFogDepth;

      float causticPattern(vec2 p, float t) {
        vec2 a = p * 0.085 + vec2(t * 0.14, -t * 0.09);
        vec2 b = p * 0.115 + vec2(-t * 0.11, t * 0.13);
        float w1 = sin(a.x * 2.1 + sin(a.y * 1.9 + t * 0.6)) * cos(a.y * 2.3 - cos(a.x * 1.7));
        float w2 = sin(b.x * 2.6 - cos(b.y * 2.1 - t * 0.5)) * cos(b.y * 2.0 + sin(b.x * 2.4));
        float ridge = 1.0 - abs(w1 + w2) * 0.55;
        return pow(clamp(ridge, 0.0, 1.0), 4.0);
      }

      void main() {
        float c = causticPattern(vWorldPos.xz, uTime);
        float s1 = clamp(1.0 - uSectorMix, 0.0, 1.0);
        float s2 = 1.0 - abs(uSectorMix - 1.0);
        float s3 = clamp(uSectorMix - 1.0, 0.0, 1.0);

        // True linear RGB values for OutputPass ACESFilmicToneMapping + sRGB encoding
        vec3 base1 = vec3(0.008, 0.042, 0.052);
        vec3 base2 = vec3(0.022, 0.024, 0.019);
        vec3 base3 = vec3(0.036, 0.008, 0.010);
        vec3 baseCol = base1 * s1 + base2 * max(0.0, s2) + base3 * s3;

        vec3 light1 = vec3(0.05, 0.32, 0.38) * c * 0.55;
        vec3 light2 = vec3(0.32, 0.18, 0.05) * c * 0.45;
        vec3 light3 = vec3(0.72, 0.10, 0.03) * pow(c, 1.7) * 0.75;
        vec3 accent = light1 * s1 + light2 * max(0.0, s2) + light3 * s3;

        // Submarine downward spotlight on seabed (rich deep-ocean emerald, never washed out)
        float distSub = length(vWorldPos.xz - (uSubPos.xz + vec2(44.0, 0.0)));
        float spot = exp(-distSub * distSub / 5800.0) * 0.14;
        vec3 subLight = vec3(0.06, 0.30, 0.34) * spot;

        // Subtle sonar lidar pulse sweep across seabed
        float scanLine = uScanStrength * 0.08 * (0.5 + 0.5 * sin(vWorldPos.x * 0.22 - uTime * 8.0));
        vec3 col = baseCol + accent + subLight + vec3(0.08, 0.42, 0.32) * scanLine;

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
  }) as CausticFloorMaterial;
}

export function createVolumetricBeamMaterial(colorHex: number, opacity: number): VolumetricBeamMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: opacity },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      void main() {
        float fresnel = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.75);
        // Smooth longitudinal attenuation from source to tip
        float lengthFade = smoothstep(0.0, 0.14, vUv.y) * pow(1.0 - vUv.y, 1.35);
        float shimmer = 0.88 + 0.12 * sin(vUv.y * 14.0 - uTime * 2.2 + vUv.x * 6.2831);
        float alpha = uOpacity * fresnel * lengthFade * shimmer;
        gl_FragColor = vec4(uColor, clamp(alpha, 0.0, 0.85));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  }) as VolumetricBeamMaterial;
}

export function createListeningGateMaterial(): ListeningGateMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSync: { value: 0 },
      uUnlocked: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uSync;
      uniform float uUnlocked;
      varying vec2 vUv;

      void main() {
        vec3 red = vec3(1.0, 0.24, 0.30);
        vec3 amber = vec3(1.0, 0.72, 0.22);
        vec3 emerald = vec3(0.24, 1.0, 0.70);

        vec3 lockedCol = mix(red, amber, clamp(uSync * 1.35, 0.0, 1.0));
        vec3 col = mix(lockedCol, emerald, clamp(uUnlocked, 0.0, 1.0));

        float scan = 0.55 + 0.45 * sin(vUv.y * 38.0 - uTime * 6.5);
        float bars = smoothstep(0.18, 0.88, abs(sin(vUv.x * 24.0)));
        float edge = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);
        float vert = smoothstep(0.0, 0.12, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
        float baseAlpha = mix(0.42, 0.06, clamp(uUnlocked, 0.0, 1.0));
        float alpha = baseAlpha * (0.45 + 0.55 * scan * bars) * edge * vert;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  }) as ListeningGateMaterial;
}

export class BloomPerformanceGovernor {
  private rollingFrameMs = 16.6;
  private slowStreak = 0;
  private bloomDisabledForPerf = false;

  recordFrameMs(frameMs: number): void {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 250) return;
    this.rollingFrameMs = this.rollingFrameMs * 0.9 + frameMs * 0.1;
    if (this.rollingFrameMs > 22) {
      this.slowStreak += 1;
      if (this.slowStreak >= 12) this.bloomDisabledForPerf = true;
    } else if (this.rollingFrameMs < 21) {
      this.slowStreak = Math.max(0, this.slowStreak - 1);
    }
  }

  shouldUseBloom(reducedMotion: boolean): boolean {
    return !reducedMotion && !this.bloomDisabledForPerf;
  }
}
