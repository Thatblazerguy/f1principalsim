import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer, MeshReflectorMaterial, ContactShadows } from '@react-three/drei';
import { ProceduralCar, type CarLivery } from '../../screens/landing/Car';
import { useCanvasResizeNudge } from '../useCanvasResizeNudge';
import { zoomSafeEvents } from '../zoomSafeEvents';

/*
 * The season finale stage: a car on a turntable under moving spotlights, the
 * championship trophy, and a confetti burst for each champion reveal. One
 * canvas for the whole finale; each chapter moves the camera and swaps livery.
 */

export type FinaleShot = 'intro' | 'drivers' | 'constructors' | 'podium' | 'team' | 'moments' | 'next';

type V3 = [number, number, number];
const SHOTS: Record<FinaleShot, { cam: V3; look: V3; light: number }> = {
  intro:        { cam: [0.4, 0.9, 9.5],  look: [0, 1.7, 0],   light: 0.25 },
  drivers:      { cam: [4.4, 1.5, 4.9],  look: [-0.6, 0.7, 0], light: 1 },
  constructors: { cam: [-4.8, 1.9, 4.4], look: [0.4, 0.6, 0],  light: 1 },
  podium:       { cam: [0, 4.2, 9],      look: [0, 0.4, 0],   light: 0.55 },
  team:         { cam: [5.2, 1.1, -4.4], look: [0, 0.5, 0],   light: 0.9 },
  moments:      { cam: [-4.6, 2.6, -5.2], look: [0, 0.4, 0],  light: 0.6 },
  next:         { cam: [0, 1.4, 12],     look: [0, 1.9, 0],   light: 0.35 },
};

const GOLD = '#d8b25a';

function CameraRig({ shot, reduced }: { shot: FinaleShot; reduced: boolean }) {
  const { camera } = useThree();
  const look = useRef(new THREE.Vector3(...SHOTS.intro.look));
  const goalPos = useMemo(() => new THREE.Vector3(), []);
  const goalLook = useMemo(() => new THREE.Vector3(), []);
  useFrame((st, dt) => {
    const s = SHOTS[shot];
    // A slow drift around each shot keeps the frame alive.
    const t = st.clock.elapsedTime;
    const drift = reduced ? 0 : 0.18;
    goalLook.set(...s.look);
    // Shots are framed for a wide window: pull back on narrower ones so the car still fits.
    const aspect = st.size.width / Math.max(1, st.size.height);
    const pull = aspect < 1.7 ? Math.pow(1.7 / aspect, 0.85) : 1;
    goalPos.set(s.cam[0], s.cam[1], s.cam[2]).sub(goalLook).multiplyScalar(pull).add(goalLook);
    goalPos.x += Math.sin(t * 0.21) * drift; goalPos.y += Math.sin(t * 0.33) * drift * 0.4; goalPos.z += Math.cos(t * 0.17) * drift;
    const k = reduced ? 1 : 1 - Math.exp(-dt * 1.6);
    camera.position.lerp(goalPos, k);
    look.current.lerp(goalLook, k);
    camera.lookAt(look.current);
  });
  return null;
}

/** Turntable: the car turns slowly on a lit dais. */
function Turntable({ livery, accent, reduced, children }: { livery: CarLivery | null; accent: string; reduced: boolean; children?: React.ReactNode }) {
  const spin = useRef<THREE.Group>(null!);
  const ring = useRef<THREE.MeshBasicMaterial>(null!);
  const accentColor = useMemo(() => new THREE.Color(accent), [accent]);
  useFrame((st, dt) => {
    if (!reduced) spin.current.rotation.y += dt * 0.22;
    ring.current.color.lerp(accentColor, 1 - Math.exp(-dt * 3));
  });
  return (
    <group>
      <mesh position={[0, 0.03, 0]} receiveShadow>
        <cylinderGeometry args={[3.1, 3.2, 0.06, 96]} />
        <meshStandardMaterial color="#121215" roughness={0.35} metalness={0.7} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.062, 0]}>
        <ringGeometry args={[3.02, 3.1, 128]} />
        <meshBasicMaterial ref={ring} color={accent} toneMapped={false} />
      </mesh>
      <group ref={spin} position={[0, 0.06, 0]}>
        <ProceduralCar compound="soft" livery={livery as any} />
        {children}
      </group>
    </group>
  );
}

/** The championship trophy: a turned gold cup on a dark plinth. */
function Trophy({ visible, reduced }: { visible: boolean; reduced: boolean }) {
  const g = useRef<THREE.Group>(null!);
  const cup = useMemo(() => {
    const pts = [
      [0.0, 0.0], [0.34, 0.0], [0.34, 0.06], [0.22, 0.1], [0.1, 0.18], [0.07, 0.42], [0.06, 0.62],
      [0.1, 0.7], [0.3, 0.82], [0.42, 1.02], [0.46, 1.24], [0.44, 1.3], [0.4, 1.26], [0.38, 1.08], [0.0, 1.0],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    return new THREE.LatheGeometry(pts, 72);
  }, []);
  useFrame((st, dt) => {
    const target = visible ? 1 : 0.0001;
    const s = reduced ? target : THREE.MathUtils.lerp(g.current.scale.x, target, 1 - Math.exp(-dt * 4));
    g.current.scale.setScalar(s);
    if (!reduced) g.current.rotation.y += dt * 0.5;
    g.current.position.y = 0.42 + (reduced ? 0 : Math.sin(st.clock.elapsedTime * 1.4) * 0.03);
  });
  return (
    <group position={[-2.35, 0, 1.25]}>
      <pointLight position={[0.9, 2.2, 1.4]} intensity={visible ? 9 : 0} distance={5} color="#fff1d6" />
      <spotLight position={[0, 4.5, 0.5]} angle={0.3} penumbra={0.7} intensity={visible ? 40 : 0} distance={8} color="#ffe9bf" />
      <mesh position={[0, 0.21, 0]} castShadow>
        <boxGeometry args={[0.7, 0.42, 0.7]} />
        <meshStandardMaterial color="#0d0d10" roughness={0.25} metalness={0.4} />
      </mesh>
      <group ref={g} scale={0.0001}>
        <mesh geometry={cup} castShadow>
          <meshPhysicalMaterial color={GOLD} metalness={1} roughness={0.16} clearcoat={1} clearcoatRoughness={0.08} side={THREE.DoubleSide} />
        </mesh>
        {[-1, 1].map((s) => (
          <mesh key={s} position={[s * 0.44, 1.02, 0]} rotation={[0, 0, s * 0.2]}>
            <torusGeometry args={[0.13, 0.022, 12, 32, Math.PI]} />
            <meshPhysicalMaterial color={GOLD} metalness={1} roughness={0.18} clearcoat={1} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

/** Confetti: a burst from above each time `burst` changes. */
export function Confetti({ burst, colors, count = 420 }: { burst: number; colors: string[]; count?: number }) {
  const mesh = useRef<THREE.InstancedMesh>(null!);
  const parts = useMemo(() => Array.from({ length: count }, () => ({
    p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), alive: false,
  })), [count]);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useEffect(() => {
    if (!burst) return;
    const c = new THREE.Color();
    parts.forEach((pt, i) => {
      pt.p.set((Math.random() - 0.5) * 7, 5 + Math.random() * 4, (Math.random() - 0.5) * 6);
      pt.v.set((Math.random() - 0.5) * 1.2, -0.6 - Math.random() * 1.1, (Math.random() - 0.5) * 1.2);
      pt.r.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      pt.w.set((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9);
      pt.alive = true;
      mesh.current.setColorAt(i, c.set(colors[i % colors.length]));
    });
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true;
  }, [burst, colors, parts]);

  useFrame((st, dt) => {
    const d = Math.min(dt, 0.05);
    const t = st.clock.elapsedTime;
    parts.forEach((pt, i) => {
      if (pt.alive) {
        pt.p.addScaledVector(pt.v, d);
        pt.p.x += Math.sin(t * 2 + i) * d * 0.4;
        pt.r.x += pt.w.x * d; pt.r.y += pt.w.y * d; pt.r.z += pt.w.z * d;
        if (pt.p.y < 0.02) { pt.p.y = 0.02; pt.alive = false; pt.r.x = -Math.PI / 2; }
      }
      dummy.position.copy(pt.p);
      dummy.rotation.copy(pt.r);
      dummy.scale.setScalar(burst ? 1 : 0);
      dummy.updateMatrix();
      mesh.current.setMatrixAt(i, dummy.matrix);
    });
    mesh.current.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={mesh} args={[undefined as any, undefined as any, count]} frustumCulled={false}>
      <planeGeometry args={[0.07, 0.11]} />
      <meshStandardMaterial side={THREE.DoubleSide} metalness={0.5} roughness={0.35} />
    </instancedMesh>
  );
}

/** Two stadium spotlights sweeping across the stage; brightness follows the shot. */
function SweepLights({ shot, accent, reduced, mobile }: { shot: FinaleShot; accent: string; reduced: boolean; mobile: boolean }) {
  const key = useRef<THREE.SpotLight>(null!);
  const a = useRef<THREE.SpotLight>(null!);
  const b = useRef<THREE.SpotLight>(null!);
  const ta = useMemo(() => new THREE.Object3D(), []);
  const tb = useMemo(() => new THREE.Object3D(), []);
  useFrame((st, dt) => {
    const t = reduced ? 0 : st.clock.elapsedTime;
    const lvl = SHOTS[shot].light;
    const k = 1 - Math.exp(-dt * 2);
    key.current.intensity = THREE.MathUtils.lerp(key.current.intensity, 90 * lvl, k);
    a.current.intensity = THREE.MathUtils.lerp(a.current.intensity, 60 * Math.max(0.35, lvl), k);
    b.current.intensity = THREE.MathUtils.lerp(b.current.intensity, 60 * Math.max(0.35, lvl), k);
    ta.position.set(Math.sin(t * 0.6) * 2.6, 0, Math.cos(t * 0.45) * 1.8);
    tb.position.set(Math.cos(t * 0.5) * 2.6, 0, Math.sin(t * 0.7) * 1.8);
  });
  return (
    <>
      <primitive object={ta} />
      <primitive object={tb} />
      <spotLight ref={key} position={[1.5, 9, 3]} angle={0.42} penumbra={0.9} intensity={0} color="#fff6ee" castShadow={!mobile} shadow-mapSize={[1024, 1024]} shadow-bias={-0.0004} />
      <spotLight ref={a} position={[-7, 7, 4]} angle={0.2} penumbra={0.6} intensity={0} color={accent} target={ta} />
      <spotLight ref={b} position={[7, 7, -4]} angle={0.2} penumbra={0.6} intensity={0} color="#dfe6ff" target={tb} />
    </>
  );
}

export default function Finale3D({ shot, livery, accent, trophy, burst, reduced, mobile }: {
  shot: FinaleShot; livery: CarLivery | null; accent: string; trophy: boolean; burst: number; reduced: boolean; mobile: boolean;
}) {
  useCanvasResizeNudge();
  const confettiColors = useMemo(() => [GOLD, '#f4e3b0', '#ffffff', accent, accent], [accent]);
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
      <color attach="background" args={['#050506']} />
      <fog attach="fog" args={['#050506', 11, 30]} />
      <ambientLight intensity={0.12} />
      <CameraRig shot={shot} reduced={reduced} />
      <SweepLights shot={shot} accent={accent} reduced={reduced} mobile={mobile} />

      <Turntable livery={livery} accent={accent} reduced={reduced} />
      <Trophy visible={trophy} reduced={reduced} />
      {!reduced && <Confetti burst={burst} colors={confettiColors} count={mobile ? 220 : 420} />}

      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[60, 60]} />
        {mobile
          ? <meshStandardMaterial color="#0a0a0b" roughness={0.6} metalness={0.2} />
          : <MeshReflectorMaterial resolution={512} blur={[300, 80]} mixBlur={1} mixStrength={26} roughness={0.9} depthScale={1.1} minDepthThreshold={0.4} maxDepthThreshold={1.4} color="#0a0a0b" metalness={0.6} mirror={0.5} />}
      </mesh>
      {mobile && <ContactShadows position={[0, 0.005, 0]} opacity={0.6} scale={10} blur={2.4} far={2} />}

      <Environment resolution={256} frames={1}>
        <Lightformer form="rect" intensity={2.6} position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[10, 2, 1]} />
        <Lightformer form="rect" intensity={1.4} position={[-6, 2, 0]} rotation-y={Math.PI / 2} scale={[8, 1, 1]} />
        <Lightformer form="rect" intensity={1.4} position={[6, 2, 0]} rotation-y={-Math.PI / 2} scale={[8, 1, 1]} />
        <Lightformer form="rect" intensity={0.9} color={GOLD} position={[0, 1, -8]} scale={[6, 0.4, 1]} />
      </Environment>
    </Canvas>
  );
}
