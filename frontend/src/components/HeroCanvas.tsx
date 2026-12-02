/**
 * HeroCanvas.tsx — Cinematic 3D hero scene
 *
 * Uses zero-network procedural <Environment> with <Lightformer>s so 3D geometry
 * never suspends waiting on external HDRI CDNs and renders with rich lighting/depth.
 */
import { useRef, useMemo, useEffect, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import {
  Float,
  ContactShadows,
  RoundedBox,
  Environment,
  Lightformer,
  Sparkles,
} from '@react-three/drei'
import * as THREE from 'three'

// ─── Mouse-driven camera parallax ─────────────────────────────────────────
function CameraRig() {
  const { camera } = useThree()
  const mouse = useRef({ x: 0, y: 0 })
  const target = useRef(new THREE.Vector3(0, 0.25, 5.4))

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      mouse.current.x = (e.clientX / window.innerWidth - 0.5) * 2
      mouse.current.y = (e.clientY / window.innerHeight - 0.5) * 2
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [])

  useFrame(() => {
    target.current.x = mouse.current.x * 0.3
    target.current.y = 0.25 - mouse.current.y * 0.15
    camera.position.lerp(target.current, 0.04)
    camera.lookAt(0, 0, 0)
  })

  return null
}

// ─── Sculptural data ribbon ────────────────────────────────────────────────
function DataRibbon() {
  const mesh = useRef<THREE.Mesh>(null!)

  const geo = useMemo(() => {
    const pts = Array.from({ length: 14 }, (_, i) => {
      const t = i / 13
      const a = t * Math.PI * 2.6
      return new THREE.Vector3(
        Math.cos(a) * (1.1 + Math.sin(t * Math.PI) * 0.55),
        Math.sin(a * 0.65) * 0.9 + t * 0.5 - 0.25,
        Math.sin(a) * (0.75 + Math.cos(t * Math.PI * 1.4) * 0.45),
      )
    })
    const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.5)
    return new THREE.TubeGeometry(curve, 140, 0.065, 16, false)
  }, [])

  useFrame((s) => {
    mesh.current.rotation.y = s.clock.getElapsedTime() * 0.14
    mesh.current.rotation.x = Math.sin(s.clock.getElapsedTime() * 0.28) * 0.08
  })

  return (
    <mesh ref={mesh} geometry={geo} position={[0.1, 0, 0]} castShadow>
      <meshPhysicalMaterial
        color="#8b5cf6"
        emissive="#4c1d95"
        emissiveIntensity={0.14}
        roughness={0.14}
        metalness={0.18}
        clearcoat={1}
        clearcoatRoughness={0.08}
        iridescence={0.9}
        iridescenceIOR={1.3}
      />
    </mesh>
  )
}

// ─── Floating UI panel (3D card) ───────────────────────────────────────────
function UIPanel({
  position,
  rotation,
  size,
  color,
  borderColor,
  accentColor,
  phase,
  speed = 1,
}: {
  position: [number, number, number]
  rotation: [number, number, number]
  size: [number, number]
  color: string
  borderColor: string
  accentColor: string
  phase: number
  speed?: number
}) {
  const group = useRef<THREE.Group>(null!)
  const baseY = position[1]

  useFrame((s) => {
    const t = s.clock.getElapsedTime() * speed + phase
    group.current.position.y = baseY + Math.sin(t * 0.7) * 0.09
    group.current.rotation.z = rotation[2] + Math.sin(t * 0.45) * 0.018
    group.current.rotation.x = rotation[0] + Math.sin(t * 0.3) * 0.01
  })

  return (
    <group ref={group} position={position} rotation={rotation}>
      {/* Subtle backing bezel so cards pop softly from pearl background */}
      <RoundedBox args={[size[0] + 0.025, size[1] + 0.025, 0.018]} position={[0, 0, -0.005]} radius={0.06} smoothness={4}>
        <meshStandardMaterial color={borderColor} roughness={0.4} metalness={0.05} />
      </RoundedBox>

      {/* Main card surface */}
      <RoundedBox args={[size[0], size[1], 0.024]} radius={0.055} smoothness={4} castShadow receiveShadow>
        <meshStandardMaterial color={color} roughness={0.22} metalness={0.04} />
      </RoundedBox>

      {/* Top accent stripe */}
      <mesh position={[0, size[1] / 2 - 0.075, 0.015]}>
        <planeGeometry args={[size[0] - 0.14, 0.022]} />
        <meshStandardMaterial color={accentColor} roughness={0.3} />
      </mesh>

      {/* Simulated content lines */}
      {[0.42, 0.62, 0.34].map((w, i) => (
        <mesh
          key={i}
          position={[-(size[0] / 2 - 0.1) + (w * size[0]) / 2, size[1] / 2 - 0.18 - i * 0.075, 0.015]}
        >
          <planeGeometry args={[size[0] * w, 0.016]} />
          <meshStandardMaterial color={accentColor} transparent opacity={0.35 - i * 0.07} />
        </mesh>
      ))}
    </group>
  )
}

// ─── Miniature service node ────────────────────────────────────────────────
function MiniNode({ pos, color, size = 0.15 }: { pos: [number, number, number]; color: string; size?: number }) {
  const mesh = useRef<THREE.Mesh>(null!)
  useFrame((s) => {
    mesh.current.rotation.y = s.clock.getElapsedTime() * 0.6
    mesh.current.position.y = pos[1] + Math.sin(s.clock.getElapsedTime() * 1.1 + pos[0] * 3) * 0.06
  })
  return (
    <mesh ref={mesh} position={pos} castShadow>
      <octahedronGeometry args={[size, 0]} />
      <meshStandardMaterial color={color} roughness={0.18} metalness={0.25} />
    </mesh>
  )
}

// ─── Connecting line between nodes ────────────────────────────────────────
function NodeLine({ from, to, color }: { from: THREE.Vector3; to: THREE.Vector3; color: string }) {
  const lineObj = useMemo(() => {
    const geo = new THREE.BufferGeometry().setFromPoints([from, to])
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.4 })
    return new THREE.Line(geo, mat)
  }, [from, to, color])
  return <primitive object={lineObj} />
}

// ─── Ambient particles ─────────────────────────────────────────────────────
function AmbientParticles() {
  const count = 240
  const positions = useMemo(() => {
    const arr = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      // Deterministic spread avoiding Math.random lint warning
      const s1 = Math.sin(i * 12.9898) * 43758.5453
      const s2 = Math.sin(i * 78.233) * 43758.5453
      const s3 = Math.sin(i * 39.346) * 43758.5453
      arr[i * 3] = ((s1 - Math.floor(s1)) - 0.5) * 9
      arr[i * 3 + 1] = ((s2 - Math.floor(s2)) - 0.5) * 7
      arr[i * 3 + 2] = ((s3 - Math.floor(s3)) - 0.5) * 6
    }
    return arr
  }, [])

  const ref = useRef<THREE.Points>(null!)
  useFrame((s) => {
    ref.current.rotation.y = s.clock.getElapsedTime() * 0.015
    ref.current.rotation.x = s.clock.getElapsedTime() * 0.008
  })

  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      <pointsMaterial size={0.032} color="#8b5cf6" transparent opacity={0.45} sizeAttenuation />
    </points>
  )
}

// ─── Full scene ────────────────────────────────────────────────────────────
function Scene() {
  const nodes = [
    { pos: [-1.45, -0.35, -0.6] as [number, number, number], color: '#7c3aed' },
    { pos: [-2.0, -0.75, -0.15] as [number, number, number], color: '#2563eb' },
    { pos: [-0.85, -0.95, -0.35] as [number, number, number], color: '#059669' },
  ]

  return (
    <>
      <color attach="background" args={['#f4f2fa']} />
      <ambientLight intensity={0.9} color="#ffffff" />
      <directionalLight
        position={[5, 8, 6]}
        intensity={1.6}
        color="#ffffff"
        castShadow
        shadow-mapSize={[1024, 1024]}
      />
      <directionalLight position={[-5, 3, -4]} intensity={0.9} color="#a78bfa" />
      <pointLight position={[0, 3, 2]} intensity={0.8} color="#93c5fd" />
      <pointLight position={[2, -2, 1]} intensity={0.5} color="#f9a8d4" />

      {/* Local procedural Environment (zero external network fetches) */}
      <Environment resolution={128}>
        <Lightformer intensity={2} rotation-x={Math.PI / 2} position={[0, 4, -4]} scale={[10, 2, 1]} color="#ffffff" />
        <Lightformer intensity={1.5} rotation-y={Math.PI / 2} position={[-5, 1, 0]} scale={[8, 4, 1]} color="#c4b5fd" />
        <Lightformer intensity={1.5} rotation-y={-Math.PI / 2} position={[5, 1, 0]} scale={[8, 4, 1]} color="#93c5fd" />
      </Environment>

      <AmbientParticles />

      {/* Central ribbon sculpture */}
      <Float speed={0.7} floatIntensity={0.25} rotationIntensity={0.08}>
        <DataRibbon />
      </Float>

      {/* Floating UI panels */}
      <UIPanel
        position={[-1.35, 0.65, 0.55]}
        rotation={[0.08, 0.3, -0.07]}
        size={[1.45, 0.92]}
        color="#ffffff"
        borderColor="#d8d4ec"
        accentColor="#7c3aed"
        phase={0}
        speed={0.9}
      />
      <UIPanel
        position={[1.35, 0.35, -0.05]}
        rotation={[0.05, -0.24, 0.05]}
        size={[1.25, 0.76]}
        color="#f5f3ff"
        borderColor="#c4b5fd"
        accentColor="#8b5cf6"
        phase={1.5}
        speed={1.1}
      />
      <UIPanel
        position={[0.45, 1.25, -0.5]}
        rotation={[-0.08, 0.14, 0.03]}
        size={[1.15, 0.72]}
        color="#eff6ff"
        borderColor="#bfdbfe"
        accentColor="#2563eb"
        phase={0.8}
        speed={0.8}
      />
      <UIPanel
        position={[-0.6, -1.0, 0.25]}
        rotation={[0.11, -0.1, -0.06]}
        size={[1.22, 0.64]}
        color="#fff7ed"
        borderColor="#fed7aa"
        accentColor="#ea580c"
        phase={2.2}
        speed={1.0}
      />
      <UIPanel
        position={[1.55, -0.85, 0.45]}
        rotation={[0.06, -0.28, 0.04]}
        size={[0.92, 0.58]}
        color="#ecfdf5"
        borderColor="#a7f3d0"
        accentColor="#059669"
        phase={1.0}
        speed={1.3}
      />

      {/* Mini service node constellation */}
      {nodes.map((n, i) => (
        <MiniNode key={i} pos={n.pos} color={n.color} />
      ))}
      <NodeLine
        from={new THREE.Vector3(...nodes[0].pos)}
        to={new THREE.Vector3(...nodes[1].pos)}
        color="#7c3aed"
      />
      <NodeLine
        from={new THREE.Vector3(...nodes[1].pos)}
        to={new THREE.Vector3(...nodes[2].pos)}
        color="#2563eb"
      />

      <Sparkles count={45} scale={5.5} size={2.0} speed={0.25} color="#8b5cf6" opacity={0.45} />

      <ContactShadows
        position={[0, -1.65, 0]}
        opacity={0.16}
        scale={9}
        blur={2.4}
        far={3.5}
        color="#4c1d95"
      />

      <CameraRig />
    </>
  )
}

export default function HeroCanvas() {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [inViewport, setInViewport] = useState(true)

  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const obs = new IntersectionObserver(
      ([entry]) => setInViewport(entry.isIntersecting),
      { threshold: 0.01 }
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  return (
    <div ref={wrapRef} style={{ width: '100%', height: '100%' }}>
      <Canvas
        frameloop={inViewport ? 'always' : 'demand'}
        camera={{ position: [0, 0.25, 5.4], fov: 42 }}
        dpr={[1, 1.5]}
        gl={{
          antialias: true,
          alpha: false,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.0,
        }}
        shadows
        style={{ width: '100%', height: '100%' }}
      >
        <Scene />
      </Canvas>
    </div>
  )
}
