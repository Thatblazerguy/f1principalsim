import React, { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer, MeshReflectorMaterial } from '@react-three/drei';
import { useCanvasResizeNudge } from '../useCanvasResizeNudge';
import { zoomSafeEvents } from '../zoomSafeEvents';
import { Confetti } from '../season/Finale3D.tsx';

/*
 * Awards night stage: a round stage under haze beams, a back wall of light
 * strips in the award's colour, and one trophy per award (Future Star, Driver
 * of the Year, World Champion). One award is on stage at a time; the closing
 * shot lines all of them up.
 */

export type StagePhase = 'intro' | 'nominees' | 'reveal' | 'summary';
export type TrophyKind = 'futurestar' | 'doty' | 'wdc';

type V3 = [number, number, number];
const SHOTS: Record<StagePhase, { cam: V3; look: V3; light: number }> = {
  intro:    { cam: [0, 1.6, 10.5], look: [0, 1.6, 0],  light: 0.35 },
  nominees: { cam: [0, 2.6, 12.5], look: [0, 2.2, 0],  light: 0.18 },
  reveal:   { cam: [-2.9, 2.1, 7.4], look: [-1.4, 1.65, 0], light: 1 },
  summary:  { cam: [0, 2.4, 10.5], look: [0, 1.5, 0],  light: 0.85 },
};

const METAL: Record<TrophyKind, { color: string; rough: number }> = {
  futurestar: { color: '#f2a3c8', rough: 0.2 },
  doty:       { color: '#a9c6ff', rough: 0.05 },
  wdc:        { color: '#d8b25a', rough: 0.15 },
};

function CameraRig({ phase, reduced }: { phase: StagePhase; reduced: boolean }) {
  const { camera } = useThree();
  const look = useRef(new THREE.Vector3(...SHOTS.intro.look));
  const goalPos = useMemo(() => new THREE.Vector3(), []);
  const goalLook = useMemo(() => new THREE.Vector3(), []);
  useFrame((st, dt) => {
    const s = SHOTS[phase];
    const t = st.clock.elapsedTime;
    const drift = reduced ? 0 : 0.14;
    goalLook.set(...s.look);
    // Framed for a wide window: pull back on narrower ones
    const aspect = st.size.width / Math.max(1, st.size.height);
    const pull = aspect < 1.7 ? Math.pow(1.7 / aspect, 0.85) : 1;
    goalPos.set(...s.cam).sub(goalLook).multiplyScalar(pull).add(goalLook);
    goalPos.x += Math.sin(t * 0.19) * drift; goalPos.y += Math.sin(t * 0.31) * drift * 0.4;
    const k = reduced ? 1 : 1 - Math.exp(-dt * 1.5);
    camera.position.lerp(goalPos, k);
    look.current.lerp(goalLook, k);
    camera.lookAt(look.current);
  });
  return null;
}

// ─── Trophies ───────────────────────────────────────────────────────────────

function useCupGeometry() {
  return useMemo(() => {
    const pts = [
      [0.0, 0.0], [0.34, 0.0], [0.34, 0.06], [0.22, 0.1], [0.1, 0.18], [0.07, 0.42], [0.06, 0.62],
      [0.1, 0.7], [0.3, 0.82], [0.42, 1.02], [0.46, 1.24], [0.44, 1.3], [0.4, 1.26], [0.38, 1.08], [0.0, 1.0],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    return new THREE.LatheGeometry(pts, 72);
  }, []);
}

function useStarGeometry() {
  return useMemo(() => {
    const shape = new THREE.Shape();
    const spikes = 5, outer = 0.5, inner = 0.22;
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 ? inner : outer;
      const a = (i / (spikes * 2)) * Math.PI * 2 + Math.PI / 2;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    }
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelSegments: 4 });
    g.center();
    return g;
  }, []);
}

function TrophyModel({ kind }: { kind: TrophyKind }) {
  const cup = useCupGeometry();
  const star = useStarGeometry();
  const m = METAL[kind];
  const metal = <meshPhysicalMaterial color={m.color} metalness={1} roughness={m.rough} clearcoat={1} clearcoatRoughness={0.06} side={THREE.DoubleSide} />;
  if (kind === 'wdc') {
    return (
      <group>
        <mesh geometry={cup} castShadow>{metal}</mesh>
        {[-1, 1].map((s) => (
          <mesh key={s} position={[s * 0.44, 1.02, 0]} rotation={[0, 0, s * 0.2]}>
            <torusGeometry args={[0.13, 0.022, 12, 32, Math.PI]} />{metal}
          </mesh>
        ))}
      </group>
    );
  }
  if (kind === 'doty') {
    return (
      <group>
        <mesh position={[0, 0.08, 0]} castShadow><cylinderGeometry args={[0.26, 0.32, 0.16, 48]} />{metal}</mesh>
        <mesh position={[0, 0.82, 0]} scale={[0.36, 0.7, 0.36]} castShadow>
          <octahedronGeometry args={[1, 0]} />
          <meshPhysicalMaterial color="#cfe0ff" emissive="#5d86d6" emissiveIntensity={0.35} metalness={0.3} roughness={0.04} transmission={0.55} thickness={0.6} ior={1.6} clearcoat={1} iridescence={0.8} flatShading />
        </mesh>
      </group>
    );
  }
  return (
    <group>
      <mesh position={[0, 0.06, 0]} castShadow><cylinderGeometry args={[0.24, 0.3, 0.12, 48]} />{metal}</mesh>
      <mesh position={[0, 0.42, 0]}><cylinderGeometry args={[0.035, 0.05, 0.62, 16]} />{metal}</mesh>
      <mesh geometry={star} position={[0, 1.08, 0]} castShadow>{metal}</mesh>
    </group>
  );
}

/** A trophy on its plinth that rises, glows and turns when it's on stage. */
function TrophyOnStage({ kind, slot, onStage, lit, reduced }: { kind: TrophyKind; slot: number; onStage: boolean; lit: boolean; reduced: boolean }) {
  const g = useRef<THREE.Group>(null!);
  const spin = useRef<THREE.Group>(null!);
  const glow = useRef<THREE.PointLight>(null!);
  const goal = useMemo(() => new THREE.Vector3(), []);
  useFrame((st, dt) => {
    const k = reduced ? 1 : 1 - Math.exp(-dt * 3);
    goal.set(slot * 2.6, onStage ? 0 : -3.2, 0);
    g.current.position.lerp(goal, k);
    if (!reduced) spin.current.rotation.y += dt * (lit ? 0.6 : 0.25);
    spin.current.position.y = 1.0 + (reduced ? 0 : Math.sin(st.clock.elapsedTime * 1.3 + slot) * 0.04);
    glow.current.intensity = THREE.MathUtils.lerp(glow.current.intensity, lit ? 14 : 0, k);
  });
  return (
    <group ref={g} position={[slot * 2.6, -3.2, 0]}>
      <mesh position={[0, 0.5, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.8, 1, 0.8]} />
        <meshStandardMaterial color="#0e0e11" roughness={0.3} metalness={0.5} />
      </mesh>
      <mesh position={[0, 1.003, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.3, 0.34, 48]} />
        <meshBasicMaterial color={METAL[kind].color} toneMapped={false} />
      </mesh>
      <group ref={spin} position={[0, 1, 0]} scale={1.15}>
        <TrophyModel kind={kind} />
      </group>
      <pointLight ref={glow} position={[0.8, 2.4, 1.4]} intensity={0} distance={6} color="#fff1d6" />
    </group>
  );
}

// ─── Stage ──────────────────────────────────────────────────────────────────

/** Soft beams of light through haze: additive open cones. */
function Beam({ x, color, phase, i, reduced }: { x: number; color: string; phase: StagePhase; i: number; reduced: boolean }) {
  const ref = useRef<THREE.Group>(null!);
  const mat = useRef<THREE.MeshBasicMaterial>(null!);
  const c = useMemo(() => new THREE.Color(color), [color]);
  useFrame((st, dt) => {
    const t = reduced ? 0 : st.clock.elapsedTime;
    ref.current.rotation.z = Math.sin(t * 0.4 + i * 1.7) * 0.28;
    mat.current.color.lerp(c, 1 - Math.exp(-dt * 2));
    const target = (phase === 'nominees' ? 0.05 : phase === 'reveal' ? 0.11 : 0.08);
    mat.current.opacity = THREE.MathUtils.lerp(mat.current.opacity, target, 1 - Math.exp(-dt * 2));
  });
  return (
    <group position={[x, 9, -2.5]}>
      {/* pivots at the lamp: the cone's tip is at the top, its wide end on the floor */}
      <group ref={ref}>
        <mesh position={[0, -5, 0]}>
          <coneGeometry args={[1.4, 10, 32, 1, true]} />
          <meshBasicMaterial ref={mat} color={color} transparent opacity={0} blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      </group>
    </group>
  );
}

function BackWall({ color }: { color: string }) {
  const mats = useRef<THREE.MeshBasicMaterial[]>([]);
  const c = useMemo(() => new THREE.Color(color), [color]);
  useFrame((st, dt) => {
    mats.current.forEach((m, i) => {
      if (!m) return;
      m.color.lerp(c, 1 - Math.exp(-dt * 2));
      m.opacity = 0.35 + 0.35 * (0.5 + 0.5 * Math.sin(st.clock.elapsedTime * 1.2 - i * 0.45));
    });
  });
  return (
    <group position={[0, 0, -6]}>
      <mesh position={[0, 4, -0.05]}>
        <planeGeometry args={[30, 10]} />
        <meshStandardMaterial color="#070709" roughness={0.9} />
      </mesh>
      {Array.from({ length: 15 }, (_, i) => (
        <mesh key={i} position={[(i - 7) * 1.3, 3.6, 0]}>
          <planeGeometry args={[0.06, 6.5]} />
          <meshBasicMaterial ref={(m) => { if (m) mats.current[i] = m; }} color={color} transparent opacity={0.5} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function StageLights({ phase, accent, mobile }: { phase: StagePhase; accent: string; mobile: boolean }) {
  const key = useRef<THREE.SpotLight>(null!);
  const rim = useRef<THREE.SpotLight>(null!);
  const target = useMemo(() => { const o = new THREE.Object3D(); o.position.set(0, 1.4, 0); return o; }, []);
  useFrame((_, dt) => {
    const lvl = SHOTS[phase].light;
    const k = 1 - Math.exp(-dt * 2.2);
    key.current.intensity = THREE.MathUtils.lerp(key.current.intensity, 160 * lvl, k);
    rim.current.intensity = THREE.MathUtils.lerp(rim.current.intensity, 60 * Math.max(0.3, lvl), k);
  });
  return (
    <>
      <primitive object={target} />
      <spotLight ref={key} position={[0, 10, 4]} angle={phase === 'summary' ? 0.6 : 0.28} penumbra={0.8} intensity={0} color="#fff6ea" target={target} castShadow={!mobile} shadow-mapSize={[1024, 1024]} shadow-bias={-0.0004} />
      <spotLight ref={rim} position={[0, 6, -6]} angle={0.6} penumbra={1} intensity={0} color={accent} target={target} />
    </>
  );
}

function StageFloor({ accent, mobile }: { accent: string; mobile: boolean }) {
  const ring = useRef<THREE.MeshBasicMaterial>(null!);
  const c = useMemo(() => new THREE.Color(accent), [accent]);
  useFrame((_, dt) => ring.current.color.lerp(c, 1 - Math.exp(-dt * 2)));
  return (
    <>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[60, 60]} />
        {mobile
          ? <meshStandardMaterial color="#09090a" roughness={0.6} metalness={0.2} />
          : <MeshReflectorMaterial resolution={512} blur={[300, 80]} mixBlur={1} mixStrength={22} roughness={0.85} depthScale={1.1} minDepthThreshold={0.4} maxDepthThreshold={1.4} color="#09090a" metalness={0.6} mirror={0.5} />}
      </mesh>
      <mesh position={[0, 0.06, 0]} receiveShadow>
        <cylinderGeometry args={[4.6, 4.7, 0.12, 96]} />
        <meshStandardMaterial color="#111114" roughness={0.35} metalness={0.6} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.122, 0]}>
        <ringGeometry args={[4.5, 4.6, 128]} />
        <meshBasicMaterial ref={ring} color={accent} toneMapped={false} />
      </mesh>
    </>
  );
}

export default function AwardsStage3D({ kinds, focus, phase, accent, burst, reduced, mobile }: {
  kinds: TrophyKind[]; focus: number | 'all'; phase: StagePhase; accent: string; burst: number; reduced: boolean; mobile: boolean;
}) {
  useCanvasResizeNudge();
  const n = kinds.length;
  const confetti = useMemo(() => ['#ffffff', '#f4e3b0', accent, accent, '#d8b25a'], [accent]);
  return (
    <Canvas
      events={zoomSafeEvents}
      resize={{ offsetSize: true }}
      shadows={!mobile}
      dpr={mobile ? 1.25 : [1, 1.75]}
      camera={{ position: SHOTS.intro.cam, fov: 32, near: 0.1, far: 120 }}
      gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
      style={{ position: 'absolute', inset: 0 }}
    >
      <color attach="background" args={['#040405']} />
      <fog attach="fog" args={['#040405', 12, 30]} />
      <ambientLight intensity={0.1} />
      <CameraRig phase={phase} reduced={reduced} />
      <StageLights phase={phase} accent={accent} mobile={mobile} />

      {kinds.map((k, i) => {
        // Alone on stage it stands centre; in the line-up each takes its own slot
        const slot = focus === 'all' ? i - (n - 1) / 2 : 0;
        const onStage = focus === 'all' || focus === i;
        const lit = focus === 'all' || (focus === i && phase === 'reveal');
        return <TrophyOnStage key={k} kind={k} slot={slot} onStage={onStage && phase !== 'nominees'} lit={lit} reduced={reduced} />;
      })}

      <StageFloor accent={accent} mobile={mobile} />
      <BackWall color={accent} />
      {!mobile && [-5.5, -2, 2, 5.5].map((x, i) => <Beam key={i} x={x} i={i} color={i % 2 ? '#fff4e0' : accent} phase={phase} reduced={reduced} />)}
      {!reduced && <Confetti burst={burst} colors={confetti} count={mobile ? 220 : 480} />}

      <Environment resolution={256} frames={1}>
        <Lightformer form="rect" intensity={2.4} position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[10, 2, 1]} />
        <Lightformer form="rect" intensity={1.4} position={[-6, 2, 0]} rotation-y={Math.PI / 2} scale={[8, 1, 1]} />
        <Lightformer form="rect" intensity={1.4} position={[6, 2, 0]} rotation-y={-Math.PI / 2} scale={[8, 1, 1]} />
        <Lightformer form="rect" intensity={1} color="#d8b25a" position={[0, 1, -8]} scale={[6, 0.4, 1]} />
      </Environment>
    </Canvas>
  );
}
